"""Phase 9a spike: rooms from photos. Throwaway research code, not shipped (PLAN.md section 15.7).

Per photo: Manhattan directions from line segments (and the focal length when EXIF lacks it), relative depth
(Depth Anything V2 Small), floor and ceiling planes fitted in inverse depth, the camera height from the known ceiling
height, wall/floor and wall/ceiling boundaries traced in metres, axis-aligned wall segments. Across photos: relative
rotations from feature matches put every photo in one frame; walls are identified by their side and solved by least
squares for a rectangular room.

Usage (repo root):
  tools/model-export/.venv/Scripts/python.exe -I -X utf8 tools/reconstruction-spike/spike.py ROOM_JSON OUT_DIR
ROOM_JSON: {"name", "ceilingMm", "truthMm": [w, l], "photos": [paths in capture order]}
"""

import json
import math
import sys
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps

MODELS = Path(".data/models")
RNG = np.random.default_rng(7)
_sessions: dict[str, ort.InferenceSession] = {}


def session(name: str) -> ort.InferenceSession:
    if name not in _sessions:
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 8
        _sessions[name] = ort.InferenceSession(str(MODELS / name), opts, providers=["CPUExecutionProvider"])
    return _sessions[name]


# ---------------------------------------------------------------- image and camera


def load(path: str):
    im = Image.open(path)
    exif = im.getexif()
    focal35 = exif.get_ifd(0x8769).get(0xA405) if exif else None
    im = ImageOps.exif_transpose(im).convert("RGB")
    return im, (int(focal35) if focal35 else None)


def focal_from_35mm(focal35: float, w: int, h: int) -> float:
    return focal35 * math.hypot(w, h) / math.hypot(36, 24)


def kmat(f: float, w: int, h: int) -> np.ndarray:
    return np.array([[f, 0, w / 2], [0, f, h / 2], [0, 0, 1.0]])


# ---------------------------------------------------------------- Manhattan frame


def segments(gray: np.ndarray):
    lsd = cv2.createLineSegmentDetector()
    s = lsd.detect(gray)[0]
    if s is None:
        return np.zeros((0, 4))
    s = s.reshape(-1, 4)
    length = np.hypot(s[:, 2] - s[:, 0], s[:, 3] - s[:, 1])
    return s[length > 0.03 * max(gray.shape)]


def manhattan(segs: np.ndarray, K: np.ndarray, iters: int = 2500):
    """Returns (score, 3x3 matrix whose columns are the three orthogonal directions in camera coordinates)."""
    p1 = np.c_[segs[:, :2], np.ones(len(segs))]
    p2 = np.c_[segs[:, 2:], np.ones(len(segs))]
    n = np.cross(p1, p2) @ K  # K^T l, as rows
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    w = np.hypot(segs[:, 2] - segs[:, 0], segs[:, 3] - segs[:, 1])
    thr = math.sin(math.radians(1.5))
    best = (-1.0, None)
    m = len(n)
    if m < 8:
        return best
    for _ in range(iters):
        a, b, c = RNG.choice(m, 3, replace=False)
        d1 = np.cross(n[a], n[b])
        if np.linalg.norm(d1) < 1e-6:
            continue
        d1 /= np.linalg.norm(d1)
        d2 = np.cross(n[c], d1)
        if np.linalg.norm(d2) < 1e-6:
            continue
        d2 /= np.linalg.norm(d2)
        d3 = np.cross(d1, d2)
        D = np.stack([d1, d2, d3], 1)
        score = (w * (np.abs(n @ D).min(1) < thr)).sum()
        if score > best[0]:
            best = (score, D)
    score, D = best
    if D is None:
        return best
    # refine each direction on its inliers, then the closest rotation
    res = np.abs(n @ D)
    lab = res.argmin(1)
    ok = res.min(1) < thr
    cols = []
    for k in range(3):
        sel = ok & (lab == k)
        if sel.sum() >= 2:
            _, _, vt = np.linalg.svd(n[sel] * w[sel, None])
            v = vt[-1]
            cols.append(v if v @ D[:, k] > 0 else -v)
        else:
            cols.append(D[:, k])
    u, _, vt = np.linalg.svd(np.stack(cols, 1))
    D = u @ vt
    return float((w * (np.abs(n @ D).min(1) < thr)).sum() / w.sum()), D


def world_axes(D: np.ndarray) -> np.ndarray:
    """Columns ex, ey (up), ez in camera coordinates (camera: x right, y down, z forward)."""
    up_i = int(np.argmax(np.abs(D[1])))
    ey = D[:, up_i] * (-1 if D[1, up_i] > 0 else 1)
    rest = [D[:, i] for i in range(3) if i != up_i]
    ex = max(rest, key=lambda v: abs(v[0]))
    ex = ex if ex[0] > 0 else -ex
    ez = np.cross(ex, ey)
    return np.stack([ex, ey, ez], 1)


def estimate_frame(gray: np.ndarray, w: int, h: int, focal35):
    segs = segments(gray)
    if focal35:
        f = focal_from_35mm(focal35, w, h)
        score, D = manhattan(segs, kmat(f, w, h))
        return f, score, D, "exif"
    best = None
    for hfov in np.arange(50, 106, 3):
        f = (max(w, h) / 2) / math.tan(math.radians(hfov / 2))
        score, D = manhattan(segs, kmat(f, w, h), iters=1200)
        if D is not None and (best is None or score > best[1]):
            best = (f, score, D)
    f, score, D = best
    score, D = manhattan(segs, kmat(f, w, h))
    return f, score, D, "lines"


# ---------------------------------------------------------------- depth and planes


def depth(im: Image.Image) -> np.ndarray:
    portrait = im.height >= im.width
    size = (518, 686) if portrait else (686, 518)
    x = np.asarray(im.resize(size, Image.BICUBIC), np.float32) / 255
    x = ((x - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225]).transpose(2, 0, 1)[None].astype(np.float32)
    name = "depth-portrait.onnx" if portrait else "depth-landscape.onnx"
    return session(name).run(None, {"pixel_values": x})[0][0]


def line_ransac(g: np.ndarray, d: np.ndarray, iters=600, tol=0.03, min_share=0.06):
    """All through-origin-offset lines d = b + s*g with enough support; returns the one with the SMALLEST slope.

    Horizontal surfaces below the camera (floor, bed, sofa seat) all fit d = b + a*g/dist; the floor is the farthest,
    so it has the smallest slope. Same for the ceiling versus lower bulkheads.
    """
    n = len(g)
    if n < 40:
        return None
    cands = []
    for _ in range(iters):
        i, j = RNG.choice(n, 2, replace=False)
        if abs(g[i] - g[j]) < 2e-3:
            continue
        s = (d[i] - d[j]) / (g[i] - g[j])
        b = d[i] - s * g[i]
        if s <= 0:
            continue
        inl = np.abs(d - (b + s * g)) < tol * np.abs(d)
        cnt = int(inl.sum())
        if cnt >= min_share * n:
            cands.append((s, b, cnt))
    if not cands:
        return None
    cands.sort(key=lambda c: -c[2])
    top = cands[0][2]
    # keep well-supported hypotheses, then take the smallest slope among them
    good = [c for c in cands if c[2] >= 0.35 * top]
    s, b, _ = min(good, key=lambda c: c[0])
    return s, b


def analyse_photo(path: str, ceiling_m: float, debug_dir: Path | None = None, focal_px: float | None = None):
    t0 = time.time()
    im, focal35 = load(path)
    w, h = im.size
    gray = np.asarray(im.convert("L").resize((round(w * 1024 / max(w, h)), round(h * 1024 / max(w, h)))))
    gs = gray.shape[1] / w
    if focal_px:
        f = focal_px
        mscore, D = manhattan(segments(gray), kmat(f * gs, gray.shape[1], gray.shape[0]))
        fsource = "given"
    else:
        f, mscore, D, fsource = estimate_frame(gray, gray.shape[1], gray.shape[0], focal35)
        f = f / gs
    if D is None:
        return {"photo": Path(path).name, "error": "too few straight lines for room directions"}, None
    A = world_axes(D)
    disp = depth(im)
    dh, dw = disp.shape
    sx, sy = dw / w, dh / h
    # camera rays for the depth grid, in original-image pixels
    u = (np.arange(dw) + 0.5) / sx
    v = (np.arange(dh) + 0.5) / sy
    U, V = np.meshgrid(u, v)
    mc = np.stack([(U - w / 2) / f, (V - h / 2) / f, np.ones_like(U)], -1)
    mw = mc @ A  # components along ex, ey(up), ez
    up = mw[..., 1]
    rows = np.arange(dh)[:, None] * np.ones((1, dw))
    fl_seed = (up < -0.12) & (rows > 0.55 * dh)
    ce_seed = (up > 0.12) & (rows < 0.35 * dh)
    out = {"photo": Path(path).name, "focalPx": round(f, 1), "focalSource": fsource, "manhattanScore": round(mscore, 3)}
    fl = line_ransac(-up[fl_seed], disp[fl_seed])
    ce = line_ransac(up[ce_seed], disp[ce_seed])
    if fl is None or ce is None:
        out["error"] = "floor or ceiling not found"
        return out, None
    # joint refit with a shared offset b: disp = b + a*G/dist
    for _ in range(3):
        fi = fl_seed & (np.abs(disp - (fl[1] + fl[0] * -up)) < 0.03 * disp)
        ci = ce_seed & (np.abs(disp - (ce[1] + ce[0] * up)) < 0.03 * disp)
        G = np.r_[-up[fi], np.zeros(ci.sum())]
        Gc = np.r_[np.zeros(fi.sum()), up[ci]]
        M = np.c_[np.ones(len(G)), G, Gc]
        y = np.r_[disp[fi], disp[ci]]
        b, s_f, s_c = np.linalg.lstsq(M, y, rcond=None)[0]
        fl, ce = (s_f, b), (s_c, b)
    if s_f <= 0 or s_c <= 0:
        out["error"] = "bad plane fit"
        return out, None
    cam_h = ceiling_m * s_c / (s_c + s_f)
    out.update(cameraHeightM=round(cam_h, 2), floorInliers=int(fi.sum()), ceilingInliers=int(ci.sum()))
    floor_lab = (up < -0.02) & (np.abs(disp - (b + s_f * -up)) < 0.035 * disp)
    ceil_lab = (up > 0.02) & (np.abs(disp - (b + s_c * up)) < 0.035 * disp)
    pts = []  # (x, z, kind)
    for c in range(dw):
        col = floor_lab[:, c]
        r = dh - 1
        miss = 0
        top = None
        while r >= 0:
            if col[r]:
                top, miss = r, 0
            else:
                miss += 1
                if miss > 4 and top is not None:
                    break
            r -= 1
        if top is not None and top < dh - 3 and up[top, c] < -0.03:
            t = cam_h / -up[top, c]
            pts.append((t * mw[top, c, 0], t * mw[top, c, 2], 0, c, top))
        col = ceil_lab[:, c]
        r, miss, bot = 0, 0, None
        while r < dh:
            if col[r]:
                bot, miss = r, 0
            else:
                miss += 1
                if miss > 4 and bot is not None:
                    break
            r += 1
        if bot is not None and bot > 2 and up[bot, c] > 0.03:
            t = (ceiling_m - cam_h) / up[bot, c]
            pts.append((t * mw[bot, c, 0], t * mw[bot, c, 2], 1, c, bot))
    P = np.array(pts) if pts else np.zeros((0, 5))
    walls = fit_walls(P)
    out["walls"] = walls
    out["seconds"] = round(time.time() - t0, 1)
    if debug_dir:
        draw_debug(im, disp, floor_lab, ceil_lab, P, walls, debug_dir / f"{Path(path).stem}.png")
    return out, {"A": A, "K": kmat(f, w, h), "img": im}


def fit_walls(P: np.ndarray):
    """Sequential RANSAC for axis-aligned wall lines in the photo's plan (x, z) coordinates."""
    walls = []
    rem = P.copy()
    for _ in range(6):
        if len(rem) < 12:
            break
        best = None
        for axis in (0, 1):
            vals = rem[:, axis]
            dist = np.hypot(rem[:, 0], rem[:, 1])
            for c in np.unique(np.round(vals, 2)):
                inl = np.abs(vals - c) < np.maximum(0.06, 0.025 * dist)
                n = int(inl.sum())
                if best is None or n > best[0]:
                    best = (n, axis, c, inl)
        n, axis, c, inl = best
        if n < 12:
            break
        c = float(np.median(rem[inl, axis]))
        inl = np.abs(rem[:, axis] - c) < np.maximum(0.06, 0.025 * np.hypot(rem[:, 0], rem[:, 1]))
        other = rem[inl, 1 - axis]
        lo, hi = np.percentile(other, [2, 98])
        walls.append(
            {
                "axis": "x" if axis == 0 else "z",
                "at": round(c, 3),
                "from": round(float(lo), 3),
                "to": round(float(hi), 3),
                "points": int(inl.sum()),
                "ceilingShare": round(float(rem[inl, 2].mean()), 2),
            }
        )
        rem = rem[~inl]
    # corners: perpendicular walls whose ends meet
    for i, a in enumerate(walls):
        a["corners"] = []
        for j, b in enumerate(walls):
            if a["axis"] == b["axis"]:
                continue
            # a's line: coord[a.axis] = a.at; intersection along a at b.at
            near_a = min(abs(b["at"] - a["from"]), abs(b["at"] - a["to"])) < 0.35
            near_b = min(abs(a["at"] - b["from"]), abs(a["at"] - b["to"])) < 0.35
            if near_a and near_b:
                a["corners"].append(j)
                if abs(b["at"] - a["from"]) < abs(b["at"] - a["to"]):
                    a["from"] = b["at"]
                else:
                    a["to"] = b["at"]
        a["lengthM"] = round(abs(a["to"] - a["from"]), 2)
        a["complete"] = len(a["corners"]) >= 2
    return walls


def draw_debug(im, disp, floor_lab, ceil_lab, P, walls, path: Path):
    dh, dw = disp.shape
    base = cv2.cvtColor(np.asarray(im.resize((dw, dh))), cv2.COLOR_RGB2BGR)
    over = base.copy()
    over[floor_lab] = (0.5 * over[floor_lab] + [0, 120, 0]).astype(np.uint8)
    over[ceil_lab] = (0.5 * over[ceil_lab] + [120, 0, 0]).astype(np.uint8)
    for x, z, kind, c, r in P:
        cv2.circle(over, (int(c), int(r)), 1, (0, 0, 255) if kind == 0 else (0, 255, 255), -1)
    plan = np.full((dh, dh, 3), 255, np.uint8)
    s = dh / 9.0  # 9 m across
    o = np.array([dh / 2, dh * 0.85])

    def tp(x, z):
        return int(o[0] + x * s), int(o[1] - (-z) * s)

    for x, z, kind, _, _ in P:
        cv2.circle(plan, tp(x, z), 1, (0, 0, 255) if kind == 0 else (0, 160, 160), -1)
    for wl in walls:
        if wl["axis"] == "x":
            a, b = tp(wl["at"], wl["from"]), tp(wl["at"], wl["to"])
        else:
            a, b = tp(wl["from"], wl["at"]), tp(wl["to"], wl["at"])
        cv2.line(plan, a, b, (0, 0, 0), 2)
        mid = ((a[0] + b[0]) // 2, (a[1] + b[1]) // 2)
        cv2.putText(plan, f"{wl['lengthM']}m", mid, cv2.FONT_HERSHEY_SIMPLEX, 0.4, (200, 0, 0), 1)
    cv2.circle(plan, tp(0, 0), 4, (255, 0, 0), -1)
    cv2.imwrite(str(path), np.concatenate([over, plan], 1))


# ---------------------------------------------------------------- across photos


def relative_rotation(a, b):
    """Rotation taking camera-a coordinates to camera-b coordinates, from SIFT matches and the essential matrix."""
    sift = cv2.SIFT_create(4000)

    def feats(img):
        g = np.asarray(img.convert("L"))
        sc = 1200 / max(g.shape)
        g = cv2.resize(g, None, fx=sc, fy=sc)
        k, d = sift.detectAndCompute(g, None)
        return k, d, sc

    ka, da, sa = feats(a["img"])
    kb, db, sb = feats(b["img"])
    if da is None or db is None:
        return None, 0
    matches = cv2.BFMatcher().knnMatch(da, db, k=2)
    good = [m for m, n in (p for p in matches if len(p) == 2) if m.distance < 0.75 * n.distance]
    if len(good) < 30:
        return None, len(good)
    pa = np.float32([ka[m.queryIdx].pt for m in good]) / sa
    pb = np.float32([kb[m.trainIdx].pt for m in good]) / sb
    Ka, Kb = a["K"], b["K"]
    na = cv2.undistortPoints(pa.reshape(-1, 1, 2), Ka, None)
    nb = cv2.undistortPoints(pb.reshape(-1, 1, 2), Kb, None)
    try:
        E, mask = cv2.findEssentialMat(na, nb, np.eye(3), cv2.RANSAC, 0.999, 1.5 / Ka[0, 0])
    except cv2.error:
        return None, len(good)
    if E is None or E.shape != (3, 3):
        return None, len(good)
    n_in, R, _, _ = cv2.recoverPose(E, na, nb, np.eye(3), mask=mask)
    return (R if n_in >= 25 else None), int(n_in)


def yaw_steps(A_pred: np.ndarray, A_own: np.ndarray) -> int:
    """How many 90-degree turns about up map the photo's own axes onto the predicted ones."""
    best, best_k = -9, 0
    for k in range(4):
        th = k * math.pi / 2
        Ry = np.array([[math.cos(th), 0, math.sin(th)], [0, 1, 0], [-math.sin(th), 0, math.cos(th)]])
        s = np.trace(A_pred.T @ (A_own @ Ry))
        if s > best:
            best, best_k = s, k
    return best_k


def turn(walls, k: int):
    """Express a photo's walls in the global frame after k quarter turns (x,z) -> rotated."""
    out = []
    for w in walls:
        for _ in range(k):
            w = rot90(w)
        out.append(w)
    return out


def rot90(w):
    """One quarter turn of plan coordinates: (x, z) -> (-z, x), matching frame = A_own @ Ry(90 degrees)."""
    w = dict(w)
    if w["axis"] == "x":  # x = c, z in [from, to]  ->  z' = c, x' in [-to, -from]
        w["axis"], w["from"], w["to"] = "z", -w["to"], -w["from"]
    else:  # z = c, x in [from, to]  ->  x' = -c, z' in [from, to]
        w["axis"], w["at"] = "x", -w["at"]
    return w


def solve_rectangle(photos):
    """Unknowns: room W (x) and L (z), camera (x, z) per photo. Walls are identified by side: a wall at x=c>0 is east."""
    rows, rhs, labels = [], [], []
    n = len(photos)
    nvar = 2 + 2 * n

    def eq(coef, val, label):
        r = np.zeros(nvar)
        for i, c in coef:
            r[i] = c
        rows.append(r)
        rhs.append(val)
        labels.append(label)

    for pi, walls in enumerate(photos):
        cx, cz = 2 + 2 * pi, 3 + 2 * pi
        for w in walls:
            if w["points"] < 20:
                continue
            if w["axis"] == "x":  # wall x = at: west if at < 0 else east
                if w["at"] < 0:
                    eq([(cx, 1)], -w["at"], (pi, "west"))
                else:
                    eq([(cx, 1), (0, -1)], -w["at"], (pi, "east"))
            else:
                if w["at"] < 0:
                    eq([(cz, 1)], -w["at"], (pi, "south"))
                else:
                    eq([(cz, 1), (1, -1)], -w["at"], (pi, "north"))
    A = np.array(rows)
    y = np.array(rhs)
    keep = np.ones(len(y), bool)
    sol = None
    for _ in range(10):
        if keep.sum() < 3:
            break
        sol, *_ = np.linalg.lstsq(A[keep], y[keep], rcond=None)
        r = np.abs(A @ sol - y)
        r[~keep] = 0
        if r.max() < 0.25:
            break
        keep[int(r.argmax())] = False
    # W and L are only determined if some photo constrains both sides of an axis
    has = {lab[1] for lab, k in zip(labels, keep) if k}
    return sol, has, int(keep.sum()), len(keep)


def main(room_json: str, out_dir: str):
    cfg = json.loads(Path(room_json).read_text())
    out = Path(out_dir) / cfg["name"]
    out.mkdir(parents=True, exist_ok=True)
    H = cfg["ceilingMm"] / 1000
    results, aux = [], []
    for p in cfg["photos"]:
        r, a = analyse_photo(p, H, out)
        results.append(r)
        aux.append(a)
        print(json.dumps({k: v for k, v in r.items() if k != "walls"}), flush=True)
        for wl in r.get("walls", []):
            print("   ", wl, flush=True)
    # global frame by chaining relative rotations over the best-connected pairs
    idx = [i for i, a in enumerate(aux) if a is not None]
    links = {}
    for i in idx:
        for j in idx:
            if i < j:
                R, n_in = relative_rotation(aux[i], aux[j])
                if R is not None:
                    links[(i, j)] = (R, n_in)
    print("links", {k: v[1] for k, v in links.items()}, flush=True)
    steps = {idx[0]: 0} if idx else {}
    frame = {idx[0]: aux[idx[0]]["A"]} if idx else {}
    changed = True
    while changed:
        changed = False
        for (i, j), (R, n_in) in sorted(links.items(), key=lambda kv: -kv[1][1]):
            for a, b, Rab in ((i, j, R), (j, i, R.T)):
                if a in frame and b not in frame:
                    pred = Rab @ frame[a]
                    k = yaw_steps(pred, aux[b]["A"])
                    th = k * math.pi / 2
                    Ry = np.array([[math.cos(th), 0, math.sin(th)], [0, 1, 0], [-math.sin(th), 0, math.cos(th)]])
                    frame[b] = aux[b]["A"] @ Ry
                    steps[b] = k
                    changed = True
    print("quarter turns", steps, "unlinked", [i for i in idx if i not in steps], flush=True)
    walls_global = [turn(results[i]["walls"], steps[i]) for i in idx if i in steps]
    sol, has, used, total = solve_rectangle(walls_global)
    summary = {"room": cfg["name"], "truthM": [t / 1000 for t in cfg["truthMm"]], "equationsUsed": f"{used}/{total}"}
    if sol is not None:
        summary["estimateM"] = [round(float(sol[0]), 2), round(float(sol[1]), 2)]
        summary["sidesSeen"] = sorted(has)
    complete = sorted(
        {round(w["lengthM"], 2) for r in results for w in r.get("walls", []) if w.get("complete")}
    )
    summary["completeWallLengthsM"] = complete
    print("SUMMARY", json.dumps(summary), flush=True)
    (out / "result.json").write_text(json.dumps({"summary": summary, "photos": results}, indent=1, default=float))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
