"""Spike: OWLv2 detections per photo, merged per room by label (max score), plus simple photo-check metrics.

tools/model-export/.venv/Scripts/python.exe -I -X utf8 tools/reconstruction-spike/detect.py OUT_JSON ROOM=glob [ROOM=glob ...]
"""

import glob
import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
import spike  # noqa: E402

LABELS = json.loads((spike.MODELS / "owlv2-queries.json").read_text())
QUERIES = np.load(spike.MODELS / "owlv2-queries.npy")
MEAN = np.array([0.48145466, 0.4578275, 0.40821073])
STD = np.array([0.26862954, 0.26130258, 0.27577711])


def detect(im: Image.Image, threshold=0.3):
    w, h = im.size
    sc = 960 / max(w, h)
    canvas = Image.new("RGB", (960, 960), (128, 128, 128))
    canvas.paste(im.resize((round(w * sc), round(h * sc)), Image.BICUBIC), (0, 0))
    x = ((np.asarray(canvas, np.float32) / 255 - MEAN) / STD).transpose(2, 0, 1)[None].astype(np.float32)
    logits, _, boxes = spike.session("owlv2.onnx").run(None, {"pixel_values": x, "query_embeds": QUERIES})
    scores = 1 / (1 + np.exp(-logits[0]))
    out = []
    for q, label in enumerate(LABELS):
        s = scores[:, q]
        idx = np.where(s > threshold)[0]
        if not len(idx):
            continue
        b = boxes[0, idx]  # cx, cy, w, h normalised to the padded square
        xyxy = np.c_[b[:, 0] - b[:, 2] / 2, b[:, 1] - b[:, 3] / 2, b[:, 0] + b[:, 2] / 2, b[:, 1] + b[:, 3] / 2] * 960 / sc
        keep = cv2.dnn.NMSBoxes(
            [[float(a), float(c), float(e - a), float(f - c)] for a, c, e, f in xyxy], s[idx].tolist(), threshold, 0.4
        )
        for k in np.array(keep).reshape(-1):
            out.append({"label": label, "score": round(float(s[idx[k]]), 2), "box": [round(float(v)) for v in xyxy[k]]})
    return out


def quality(im: Image.Image):
    g = np.asarray(im.convert("L"))
    sc = 1024 / max(g.shape)
    g = cv2.resize(g, None, fx=sc, fy=sc, interpolation=cv2.INTER_AREA)
    sharp = float(cv2.Laplacian(g, cv2.CV_64F).var())
    mean = float(g.mean())
    dark = float((g < 20).mean())
    bright = float((g > 245).mean())
    segs = spike.segments(g)
    return {
        "longEdge": max(im.size),
        "sharpness": round(sharp, 1),
        "meanBrightness": round(mean, 1),
        "clippedDark": round(dark, 3),
        "clippedBright": round(bright, 3),
        "lines": int(len(segs)),
    }


def main(out_json, groups):
    report = {}
    for g in groups:
        room, pattern = g.split("=", 1)
        files = sorted(glob.glob(pattern))
        merged, photos = {}, []
        for f in files:
            t = time.time()
            im, focal35 = spike.load(f)
            dets = detect(im)
            q = quality(im)
            photos.append({"photo": Path(f).name, "focal35": focal35, "quality": q, "detections": dets,
                           "seconds": round(time.time() - t, 1)})
            for d in dets:
                merged[d["label"]] = max(merged.get(d["label"], 0), d["score"])
            print(Path(f).name, q, sorted({d["label"] for d in dets}), flush=True)
        report[room] = {"labels": dict(sorted(merged.items(), key=lambda kv: -kv[1])), "photos": photos}
        print("ROOM", room, report[room]["labels"], flush=True)
    Path(out_json).write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])
