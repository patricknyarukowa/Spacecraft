# Performance

Targets (CLAUDE.md section 5) and how each is checked: what CI guards on every commit, and the device procedure to run before a release, because CI's software WebGL can't measure frame rate or a phone's load time.

| Target | Guarded in CI | Checked on a device |
|---|---|---|
| A typical room (≤ 30 items) loads in under 3 s on a mid-range Android phone | E2E: 30-item room, design on screen < 2 s and every model loaded < 8 s after navigation (`planner.spec.ts`, ADR-094) | §2.2 |
| 60 fps on desktop, ≥ 30 fps on mid-range Android | — | §2.3 |
| Three.js and the planner don't bloat the landing or auth bundles | `scripts/check-initial-bundle.mjs` fails the build if Three.js, the icon library or the PDF and Word writers reach the initial bundle; every route except the landing page is lazy (`app.spec.ts`) | — |
| Compressed models and textures where it pays off | Seed GLBs are 20 kB on average; floors are WebP; Draco, meshopt and KTX2 decoders are self-hosted for admin uploads (ADR-088) | — |
| Geometries and materials are disposed | Unit tests for the scene's dispose paths (`libs/planner/three`) | §2.4 |

Phones get a lighter renderer (`lowPower`: smaller shadow maps and pixel ratio, ADR-094).

## 1. What you need

- A **mid-range Android phone** from the last three years (for example a Samsung Galaxy A5x or a Pixel "a"), charged, not in battery saver, with USB debugging on.
- The **debug** APK pointed at the staging or production API: `npx nx run mobile:android-debug` after setting the origins as in RELEASE.md §2.1. Release builds turn WebView debugging off; the debug APK packages the same production web build, so the timings are the same.
- Chrome on the desktop, and the phone connected by USB.
- A test account with a room holding **30 placed items** and painted walls (add items in the planner, or duplicate one with the item panel's Duplicate button, then save).

## 2. Procedure

### 2.1 Attach the debugger

1. Install and open the app, sign in.
2. On the desktop open `chrome://inspect/#devices` and click **inspect** under the Spacecraft WebView.

### 2.2 Load time (target: under 3 s)

1. In the app, open the 30-item design.
2. In DevTools' console, reload on that page so the measurement starts from navigation: `location.reload()`.
3. When the furniture is visible, run:

   ```js
   ['sc:planner-design', 'sc:planner-models'].map((m) => Math.round(performance.getEntriesByName(m)[0]?.startTime))
   ```

   The first number is when the design is on screen, the second when every model has arrived, both in milliseconds from navigation. **Pass:** the second is under 3000.
4. Repeat three times and record the median, plus one cold start (force-stop the app first).

### 2.3 Frame rate (target: ≥ 30 fps on the phone, 60 fps on desktop)

1. DevTools → More tools → **Rendering** → tick **Frame rendering stats**.
2. Orbit the 3D view continuously for 10 seconds, then switch to the walkthrough and walk for 10 seconds. Drag a sofa around for 5 seconds.
3. Read the frame rate from the overlay. For a record, use the **Performance** panel: record those 25 seconds and read the frames track. **Pass:** sustained ≥ 30 fps on the phone, with no long freezes when dragging.
4. Repeat on a mid-range laptop in Chrome (60 fps target) with the web app.

### 2.4 Memory over a session

1. DevTools → **Memory** → take a heap snapshot after the planner first loads.
2. Switch between 3D, plan and walkthrough ten times and open a second design, then come back.
3. Take another snapshot. **Pass:** the heap has returned to within about 10% of the first snapshot, and the app doesn't slow down or reload the WebView.

### 2.5 Device-only features

These depend on Android and can't run in CI:
- **Share sheet:** export a PNG from the planner and share it to Files, Photos or a messenger. The receiving app shows the image. This exercises the narrowed `FileProvider` (`cache/exports/` only, SECURITY.md §2.11).
- **Camera:** take a photo from a room page and choose one from the gallery. Both go through the camera library's own provider.

## 3. Record

Add a row per release to the release notes:

| Date | Build | Device (model, Android version) | Design shown / models loaded (median ms) | Cold start (ms) | Orbit / walk / drag fps | Heap after session | Share sheet, camera |
|---|---|---|---|---|---|---|---|

If a target is missed, open an issue with the DevTools Performance recording attached before promoting the build.
