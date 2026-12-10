"""Export the Phase 9 vision models to ONNX from pinned upstream commits (ADR-109, ADR-113).

Run from the repo root with the tool's virtual environment:
    $env:HF_HOME = "$PWD/.data/model-cache"
    tools/model-export/.venv/Scripts/python.exe -I tools/model-export/export.py .data/models

Writes depth-portrait.onnx, depth-landscape.onnx, owlv2.onnx, owlv2-queries.npy, owlv2-queries.json and manifest.json (SHA-256 of each file).
"""

import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import torch
from transformers import AutoModelForDepthEstimation, Owlv2ForObjectDetection, Owlv2Processor

DEPTH_REPO = "depth-anything/Depth-Anything-V2-Small-hf"
DEPTH_REV = "5426e4f0f36572d16453bbda7a8389317b1bef99"
OWL_REPO = "google/owlv2-base-patch16-ensemble"
OWL_REV = "cfd3195ba4ea9592eec887ded089f4c08eff231d"
OWL_SIZE = 960

# Text queries: catalogue categories plus the room's structure. Label -> prompts (embeddings are averaged).
QUERIES = {
    "bed": ["a bed", "a photo of a bed"],
    "sofa": ["a sofa", "a couch"],
    "armchair": ["an armchair"],
    "chair": ["a chair", "an office chair"],
    "desk": ["a desk", "a computer desk"],
    "table": ["a table", "a dining table"],
    "coffee table": ["a coffee table"],
    "wardrobe": ["a wardrobe", "a built-in cupboard with wooden doors"],
    "cabinet": ["a cabinet", "a kitchen cupboard"],
    "bookcase": ["a bookcase", "a shelf with books"],
    "television": ["a television"],
    "monitor": ["a computer monitor"],
    "laptop": ["a laptop"],
    "refrigerator": ["a refrigerator", "a fridge"],
    "stove": ["a stove", "a cooker with an oven", "a small oven"],
    "microwave": ["a microwave"],
    "kitchen counter": ["a kitchen counter"],
    "sink": ["a kitchen sink"],
    "toilet": ["a toilet"],
    "bathtub": ["a bathtub"],
    "shower": ["a shower cubicle", "a shower"],
    "washbasin": ["a bathroom sink", "a washbasin"],
    "mirror": ["a mirror", "a mirror cabinet"],
    "lamp": ["a floor lamp", "a lamp"],
    "fan": ["an electric fan"],
    "rug": ["a rug", "a doormat"],
    "plant": ["a potted plant"],
    "clothes rack": ["a clothes drying rack", "a clothes rack"],
    "bin": ["a rubbish bin", "a laundry basket"],
    "washing machine": ["a washing machine"],
    "door": ["a door"],
    "window": ["a window"],
}


class OwlImageHead(torch.nn.Module):
    """Image side of OWLv2 with precomputed text embeddings as an input, so the server needs no tokenizer."""

    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, pixel_values, query_embeds):
        feature_map, _ = self.model.image_embedder(pixel_values=pixel_values)[:2]
        b, h, w, d = feature_map.shape
        image_feats = feature_map.reshape(b, h * w, d)
        logits, _ = self.model.class_predictor(image_feats, query_embeds, None)
        objectness = self.model.objectness_predictor(image_feats)
        boxes = self.model.box_predictor(image_feats, feature_map)
        return logits, objectness, boxes


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main(out_dir: str) -> None:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    torch.set_grad_enabled(False)

    depth = AutoModelForDepthEstimation.from_pretrained(DEPTH_REPO, revision=DEPTH_REV).eval()
    # The upsampling head bakes the traced size into the graph, so export one fixed size per orientation (3:4 photos;
    # other aspect ratios are padded). Both are multiples of the 14 px patch size.
    for name, (h, w) in {"depth-portrait.onnx": (686, 518), "depth-landscape.onnx": (518, 686)}.items():
        torch.onnx.export(
            depth,
            (torch.zeros(1, 3, h, w),),
            str(out / name),
            input_names=["pixel_values"],
            output_names=["predicted_depth"],
            opset_version=18,
            dynamo=False,
        )

    owl = Owlv2ForObjectDetection.from_pretrained(OWL_REPO, revision=OWL_REV).eval()
    processor = Owlv2Processor.from_pretrained(OWL_REPO, revision=OWL_REV)
    labels, embeds = [], []
    for label, prompts in QUERIES.items():
        tok = processor.tokenizer(prompts, padding="max_length", max_length=16, return_tensors="pt")
        e = owl.owlv2.get_text_features(input_ids=tok["input_ids"], attention_mask=tok["attention_mask"])
        if not isinstance(e, torch.Tensor):
            e = e.pooler_output if hasattr(e, "pooler_output") else e[0]
        e = e / e.norm(dim=-1, keepdim=True)
        m = e.mean(0)
        labels.append(label)
        embeds.append((m / m.norm()).numpy())
    q = np.stack(embeds).astype(np.float32)[None]
    np.save(out / "owlv2-queries.npy", q)
    (out / "owlv2-queries.json").write_text(json.dumps(labels, indent=1))

    head = OwlImageHead(owl).eval()
    torch.onnx.export(
        head,
        (torch.zeros(1, 3, OWL_SIZE, OWL_SIZE), torch.from_numpy(q)),
        str(out / "owlv2.onnx"),
        input_names=["pixel_values", "query_embeds"],
        output_names=["logits", "objectness", "boxes"],
        dynamic_axes={"query_embeds": {1: "q"}, "logits": {2: "q"}},
        opset_version=18,
        dynamo=False,
    )

    files = sorted(p for p in out.iterdir() if p.name != "manifest.json")
    manifest = {
        "sources": {
            "depth-portrait.onnx": {"repo": DEPTH_REPO, "revision": DEPTH_REV, "licence": "Apache-2.0"},
            "depth-landscape.onnx": {"repo": DEPTH_REPO, "revision": DEPTH_REV, "licence": "Apache-2.0"},
            "owlv2.onnx": {"repo": OWL_REPO, "revision": OWL_REV, "licence": "Apache-2.0"},
        },
        "files": {p.name: {"sha256": sha256(p), "bytes": p.stat().st_size} for p in files},
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1))
    print(json.dumps(manifest["files"], indent=1))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else ".data/models")
