# Phase 9a spike: rooms from photos

**Date:** 2026-12-10 · **Status:** finished; the owner chose assisted mode (option 2) on 2026-12-10 (PLAN.md §15)

The spike tested the Phase 9 design on the owner's three rooms (bedroom about 5 × 5.5 m, bathroom 3.5 × 2 m, kitchen 2.5 × 2 m, ceiling 3.25 m; 25 photos plus 2 originals with camera data) and on 20 computer-generated renders of two box rooms with exact, known geometry. Spike code is in `tools/reconstruction-spike/` and `tools/model-export/`; the photos and model files stay on the build machine (git-ignored).

## Results

| Part | Result | Verdict |
|---|---|---|
| **Models and licences** | Depth Anything V2 Small and OWLv2 exported to ONNX from pinned commits (both Apache-2.0, confirmed from the Hugging Face API); outputs match PyTorch (max difference 1e-4 for depth, 4e-3 for detection logits). | Works |
| **Server runtime** | .NET 10 with ONNX Runtime 1.32.0 and OpenCvSharp 4.14: line detection, sharpness and depth all run on Windows; depth 1.6 s per photo; about 550 MB working set. Both packages ship linux-x64 native files (not run on Linux here). Object detection takes about 9 s per photo on this 12-thread CPU. | Works |
| **Lens** | Estimated from straight lines when the photo has no camera data: 695–773 px against 739 px from the 16 mm value recorded by the owner's phone (within about 6 %). | Works |
| **Room directions** | Found in every real photo (line agreement 0.65–0.93). Computer-generated rooms with plain walls sometimes have too few lines (3 of 20 failed). | Works on real rooms |
| **Furniture, doors, windows** | Everything on the owner's list was found: bedroom bed, desk, sofa, fan, fridges, clothes rack, monitor, laptop, wardrobe, door; kitchen stove, small oven, sink, cupboards, counter, door; bathroom toilet, basin, shower, mirror, window, door, bin. False alarms come mostly from objects seen through doorways (the shower from the bedroom, the bed from the kitchen) and a few wrong labels (bathtub for the shower tray). The bedroom window behind closed curtains was missed. | Works; needs a distance check against the walls and the review step |
| **Photo check** | Blur alone (Laplacian variance) misfires on plain walls: sharp kitchen and bathroom photos scored as low as the blurry Kitchen3. Combined with the number of straight lines (Kitchen3: 33; every sharp photo: 98 or more) it flags only Kitchen3. The first, compressed set (1599 px) falls just under the 1600 px minimum. | Works with the combined rule |
| **Camera height and wall distances (the floor plan)** | **Not reliable.** Real photos gave camera heights of 1.16–2.01 m (a hand-held phone is about 1.3–1.6 m). On the computer-generated rooms, with the true lens supplied, heights were off by a median of 0.43 m. A direct test showed why: the depth model's output is not one consistent scale across floor, walls and ceiling (28–73 % relative error from the best single fit), which the method assumed. A bed or sofa filling the bottom of the photo was also taken for the floor until the fit was changed to prefer the lowest surface. | **Fails the §15.2 target** |
| **Joining photos into one plan** | The bedroom photos were taken from different spots with wide changes of view: only 2 of 21 photo pairs shared enough detail to line up. Without that, walls seen in different photos can't be placed relative to each other. | **Fails** with free-form photos |

The §15.2 targets (walls within 10 %, 80 % of large furniture found, positions within 0.5 m) are therefore met for **furniture recognition** but not for the **floor plan** or **furniture positions**.

## Options

1. **Test a metric 3D model (MoGe-2).** Microsoft's MoGe-2 small model (35M parameters, tagged MIT on its model page; its DINOv2 backbone is Apache-2.0) predicts 3D points in metres, surface directions and the lens from one photo, which addresses the failing step directly. Testing it needs its library installed from GitHub at a pinned commit, which the build machine's safety settings blocked pending the owner's approval. About an hour of testing. It does not solve joining photos taken from different spots.
2. **Assisted mode (dependable now).** Everything that works ships: the tutorial, the photo check, lens and room directions, furniture, door and window detection with photo crops. The user gives the room's **length and width** (two measurements rather than one) or picks a template; each detected item is placed against the wall its photo is tagged with, at the position it appears in the photo; the user moves and confirms items in the review step.
3. **Guided capture from one spot (Android).** Turning on the spot with overlapping photos makes joining reliable (no change of position between photos). Combined with option 1, this is the most promising route to a fully automatic plan, but it needs its own spike.

**Recommendation:** build Phase 9 as **assisted mode** (option 2), which is reliable and keeps the product promise of photos in, movable furniture out; run the **MoGe-2 test** (option 1) in parallel if the owner approves the install, and add the automatic outline as a second provider version only if it meets the targets on these rooms.

## What changes in the plan if option 2 is chosen

- Measurement: length and width for rectangular rooms (ADR-110 changes from one measurement to two); templates for L-shapes.
- Furniture placement uses photo wall tags (an existing feature) plus the item's horizontal position in the photo; confidence shown in the review step.
- Photo check: blur rule combines sharpness and line count; a warning when large furniture covers most of the floor in a photo; the 1600 px minimum stays.
- Tutorial additions learned from the owner's photos: in small rooms stand in the doorway or a corner and use the 0.5× lens; keep the ceiling in the picture; don't let the bed fill the bottom of the photo; send original files rather than ones shared through messaging apps.
- Detected items beyond the room's walls (seen through doorways) are listed as "probably in another room" and not placed by default.
