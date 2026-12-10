"""Spike: score the per-photo pipeline on synthetic rooms with known camera poses."""
import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import spike  # noqa: E402


def rot(yaw, pitch, roll):
    y, p, r = (math.radians(a) for a in (yaw, pitch, roll))
    Ry = np.array([[math.cos(y), 0, math.sin(y)], [0, 1, 0], [-math.sin(y), 0, math.cos(y)]])
    Rx = np.array([[1, 0, 0], [0, math.cos(p), -math.sin(p)], [0, math.sin(p), math.cos(p)]])
    Rz = np.array([[math.cos(r), -math.sin(r), 0], [math.sin(r), math.cos(r), 0], [0, 0, 1]])
    return Ry @ Rx @ Rz


def main(folder, use_focal):
    rows = []
    for tf in sorted(Path(folder).glob("*.truth.json")):
        t = json.loads(tf.read_text())
        for shot in t["shots"]:
            cam = shot["cam"]
            res, aux = spike.analyse_photo(str(Path(folder) / shot["file"]), t["H"], None, shot["focalPx"] if use_focal else None)
            row = {"shot": shot["file"], "f_true": round(shot["focalPx"], 1), "f_est": res.get("focalPx"),
                   "h_true": round(cam["y"], 2), "h_est": res.get("cameraHeightM"), "walls": []}
            if aux is None:
                row["error"] = res.get("error")
                rows.append(row)
                continue
            R = rot(cam["yaw"], cam["pitch"], cam.get("roll", 0))
            to3 = np.diag([1, -1, -1])  # OpenCV camera -> three.js camera
            ex_w = R @ to3 @ aux["A"][:, 0]
            ez_w = R @ to3 @ aux["A"][:, 2]
            truth = []
            for axis_w, lo, hi, cpos in ((0, 0.0, t["W"], cam["x"]), (2, 0.0, t["L"], cam["z"])):
                for c in (lo, hi):
                    for name, e in (("x", ex_w), ("z", ez_w)):
                        if abs(e[axis_w]) > 0.9:
                            truth.append((name, float(np.sign(e[axis_w]) * (c - cpos))))
            for w in res["walls"]:
                same = [tv for (n, tv) in truth if n == w["axis"]]
                if not same:
                    continue
                tv = min(same, key=lambda v: abs(v - w["at"]))
                rel = abs(w["at"] - tv) / max(abs(tv), 0.3)
                row["walls"].append((w["axis"], w["at"], round(tv, 2), round(rel, 3), w["points"]))
            rows.append(row)
            print(json.dumps(row), flush=True)
    he = [abs(r["h_est"] - r["h_true"]) for r in rows if r.get("h_est")]
    big = [w[3] for r in rows for w in r["walls"] if w[4] >= 60]
    fe = [abs(r["f_est"] - r["f_true"]) / r["f_true"] for r in rows if r.get("f_est")]
    print("SUMMARY", json.dumps({
        "shots": len(rows), "failed": sum(1 for r in rows if "error" in r),
        "focalErrMedianPct": round(100 * float(np.median(fe)), 1) if fe else None,
        "cameraHeightErrMedianM": round(float(np.median(he)), 3) if he else None,
        "cameraHeightErrMaxM": round(float(np.max(he)), 3) if he else None,
        "wallDistErrMedianPct": round(100 * float(np.median(big)), 1) if big else None,
        "wallDistErrP80Pct": round(100 * float(np.percentile(big, 80)), 1) if big else None,
        "wallsScored": len(big)}))


if __name__ == "__main__":
    main(sys.argv[1], len(sys.argv) > 2 and sys.argv[2] == "given")
