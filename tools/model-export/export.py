"""Export the Phase 9 detection model to ONNX from a pinned upstream commit (ADR-109, ADR-113).

Run through scripts/export-models.ps1, which creates the virtual environment from requirements.lock.txt, runs this
from the repo root and compares the result with the committed models/manifest.json:
    tools/model-export/.venv/Scripts/python.exe -I tools/model-export/export.py .data/models [--queries-only]

Writes owlv2.onnx, owlv2-queries.npy (text-query embeddings, float32 [1, labels, 512]) and manifest.json (labels and
the SHA-256 of each file). The 9a spike also exported Depth Anything V2 Small; assisted mode doesn't use depth, so
that export was removed (see git history and docs/PHASE9-SPIKE.md).
"""

import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import torch
from transformers import Owlv2ForObjectDetection, Owlv2Processor

OWL_REPO = "google/owlv2-base-patch16-ensemble"
OWL_REV = "cfd3195ba4ea9592eec887ded089f4c08eff231d"
OWL_SIZE = 960

# Text queries: furniture labels plus doors and windows. Label -> prompts (embeddings are averaged). The labels and their
# order must match DetectionLabels.All on the server, which refuses a manifest that differs.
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
    "bin": ["a rubbish bin", "a waste bin"],
    "washing machine": ["a washing machine"],
    # Phase 10 (ADR-118): the rest of the catalogue, wall-mounted and ceiling items, and one with no model.
    "bedside table": ["a bedside table", "a nightstand"],
    "chest of drawers": ["a chest of drawers", "a dresser with drawers"],
    "dressing table": ["a dressing table with a mirror"],
    "side table": ["a small side table", "an end table"],
    "tv stand": ["a tv stand", "a tv cabinet"],
    "shelf": ["a wall shelf", "a floating shelf"],
    "bench": ["a bench"],
    "stool": ["a stool", "a bar stool"],
    "pouf": ["a pouf", "a footstool"],
    "dishwasher": ["a dishwasher"],
    "oven": ["a built-in oven"],
    "kettle": ["an electric kettle"],
    "toaster": ["a toaster"],
    "coffee machine": ["a coffee machine"],
    "wall cabinet": ["a wall-mounted kitchen cupboard", "an upper kitchen cabinet"],
    "cooker hood": ["a cooker hood", "a range hood"],
    "curtains": ["curtains", "drapes"],
    "blinds": ["a window blind", "a roller blind"],
    "picture": ["a framed picture", "a painting on the wall"],
    "clock": ["a wall clock"],
    "vase": ["a vase"],
    "radiator": ["a radiator", "a wall heater"],
    "air conditioner": ["a wall air conditioner", "an air conditioning unit"],
    "towel rail": ["a towel rail", "a towel rack"],
    "laundry basket": ["a laundry basket", "a wicker basket"],
    "ironing board": ["an ironing board"],
    "shoe rack": ["a shoe rack"],
    "ceiling light": ["a ceiling light", "a pendant lamp"],
    "ceiling fan": ["a ceiling fan"],
    "speaker": ["a loudspeaker"],
    "printer": ["a printer"],
    "whiteboard": ["a whiteboard"],
    "storage box": ["a cardboard box", "a storage box"],
    "suitcase": ["a suitcase"],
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


def main(out_dir: str, queries_only: bool) -> None:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    torch.set_grad_enabled(False)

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

    if queries_only:
        # The exported model takes the queries as an input, so new labels need only new embeddings (ADR-118): the
        # model file and its hash stay as they are.
        if not (out / "owlv2.onnx").exists():
            raise SystemExit(f"--queries-only needs an existing {out / 'owlv2.onnx'}; run a full export first.")
    else:
        export_model(owl, q, out)
    write_manifest(out, labels)


def export_model(owl, q, out: Path) -> None:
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


def write_manifest(out: Path, labels: list) -> None:
    files = [out / "owlv2.onnx", out / "owlv2-queries.npy"]
    manifest = {
        "$comment": "Phase 9 detection model (ADR-113). Written by tools/model-export/export.py; the server checks every hash before loading.",
        "model": {"repo": OWL_REPO, "revision": OWL_REV, "licence": "Apache-2.0", "inputSize": OWL_SIZE},
        "labels": labels,
        "files": {p.name: {"sha256": sha256(p), "bytes": p.stat().st_size} for p in files},
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(manifest["files"], indent=2))


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a != "--queries-only"]
    main(args[0] if args else ".data/models", "--queries-only" in sys.argv[1:])
