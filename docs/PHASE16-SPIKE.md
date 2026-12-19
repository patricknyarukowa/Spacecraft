# Phase 16 spike: floor plans recognised from an image

**Date:** 2026-12-19 · **Status:** finished; Phase 16 is built as suggestions in the tracer after the scale is set (PLAN.md §22, ADR-152 onwards)

The spike tested whether the rooms, doors and windows of an uploaded floor-plan image can be found automatically, on our own server, without an outside AI service and without a trained model (not tried: the best-known public floor-plan dataset, CubiCasa5k, is licensed for non-commercial use, and training our own needs labelled plans we don't have). Spike code is in `tools/plan-recognition-spike/` (OpenCvSharp 4.14, the version the server already uses). The real plans stay on the build machine and are not committed.

## Method

Classical image processing in five steps:

1. **Ink and scale.** The image is cut to 2400 px on its long edge, turned square to the page (the dominant line angle), and split into dark ink (Otsu) and light ink (half way to white, so faded door swings and hatching survive).
2. **Wall thickness** from ink runs that keep the same width row after row (walls are long; text and furniture strokes are short). When the user has set the scale, only 60–400 mm is searched, and the thinner of two strong widths is taken (inside walls against outside walls).
3. **Two readings.** Walls drawn solid or hatched (hatch cells filled), and walls drawn as two lines (free space narrower than the widest wall filled, isolated blocks such as filled words dropped). The reading whose rooms cover more of the plan wins.
4. **Gaps.** Each wall pixel is level or upright by its own run lengths. From the end of each wall run the gap to the next wall is walked along the same line and bridged if it is a door width (up to 1.1 m with the scale), has window frame lines in it, or ends on a wall running the same way (an opening up to 3 m). Both ends must be wall-thick.
5. **Rooms and openings.** Rooms are the enclosed free spaces of at least 1 m² and 0.6 m across, squared to level and upright edges. Each bridged gap is a door (a swing arc from either end), a window (frame lines in the gap) or an opening, with the rooms on either side.

## Results

**Generated plans** with exact truth (80 plans: 3 to 5 by 2 to 4 grids of 2.5–5 m cells, L-shapes and merged rooms, 100–150 mm inside and 200–300 mm outside walls, doors with leaves and swings, plain openings, windows, labels, furniture and dimension lines; drawn solid, grey, hatched and as a turned, blurred, noisy JPEG scan; tuned on seeds 1–5, seeds 6–20 held out):

| | Rooms within 0.9 IoU | Plans fully right | Corner error (median, worst room) | Doors | Windows | Opening type right |
|---|---|---|---|---|---|---|
| **With the scale** (as in the product) | **99 %** (held out 99 %) | 75 / 80 | 19 mm (worst 40 mm, one 1.6 m outlier) | 97 % | 98 % | 94 % |
| Without the scale | 75 % (held out 69 %) | 48 / 80 | 19 mm | 77 % | 90 % | 93 % |

About 1.1 s per plan on the build machine's CPU (both readings).

**Real plans** (7 open-licence plans from Wikimedia Commons, chosen for variety: 2 bhk Bungalow floor plan (CC BY-SA 4.0), 30BY35 home plan (CC0), Clifford O. Reid S Type first floor (CC BY-SA 3.0), Cambridge cottage floorplan, Boardman House floor plan, Andriesse House floor plan (public domain), Central Passage House floorplan (CC BY-SA 3.0)). No truth exists, so each was judged from its overlay:

| Plan | Style | Result |
|---|---|---|
| 30BY35 home plan (scale from its 35 ft dimension) | Clean CAD, walls as two lines | **9 of 10 rooms** right, all 8 doorways placed (typed as openings: the swings are drawn very faint); the parking bay is split by its tall label |
| 2 bhk Bungalow (scale from a 10 ft room) | Coloured render, black walls, tiles and furniture | Walls, 7 doors and 7 windows in place; **4 of about 10 rooms** right; the open-plan living, kitchen and dining area joins a bedroom through its door; the lobby and utility, open on one side, are missed |
| Cambridge cottage (no scale) | Historic black-wall drawing | Most main rooms found (dining, library, drawing room, halls, servants' rooms); several split by stairs and text; slanted walls kept as drawn |
| S Type first floor (no scale) | Rendered CAD, thin walls, dense furniture and paving patterns | **Unusable**: furniture and patterns read as walls |
| Boardman House, Andriesse House, Central Passage House (no scale) | Historic drawings, two of them under 800 px | **Nothing usable** |

## Findings

- **The user's scale is what makes it work.** It bounds the wall thickness, the door and opening widths and the smallest room, which no rule can guess across drawing styles (every rule tuned on one real plan broke another until the scale was used). The tracer already asks for it before anything else (ADR-138).
- **Clean drawings work; rendered and historic ones vary.** Plans drawn for building (solid, hatched or two-line walls, light furniture) come out nearly right. Plans drawn for selling (coloured floors, dense furniture, paving) and old drawings come out partly or not at all.
- **Open-plan spaces** are one free space on paper: they come out as one room, which the user splits.
- **No fully automatic plan.** As in Phase 9, the result is a suggestion the user checks.

## Recommendation (taken)

Build Phase 16 as **suggestions in the tracer**: after the user sets the scale, *Find rooms* runs this recognizer on our server on the stored plan image and adds the rooms and openings it finds as ordinary traced rooms, marked as suggested, for the user to keep, correct or delete before *Make the rooms*. When it finds nothing it says so and the user traces as before. The plan image never leaves our server.
