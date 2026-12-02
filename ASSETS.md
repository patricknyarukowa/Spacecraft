# Third-party assets and licences

Every non-code asset shipped in Spacecraft, with its source, licence and required attribution. Only open licences are allowed: MIT, ISC, Apache-2.0, OFL, CC0, or CC-BY with attribution recorded here (CLAUDE.md §0.8). Code dependencies are governed by their package manifests and lock files. This file covers fonts, icons, images, 3D models, textures and HDRIs.

## Fonts

| Asset | Source | Licence | Notes |
|---|---|---|---|
| Fraunces Variable (opsz, wght) | [@fontsource-variable/fraunces](https://fontsource.org/fonts/fraunces) 5.3.0 · designed by Undercase Type | SIL Open Font License 1.1 | Display and headings. Self-hosted from the npm package; no CDN. |
| Inter Variable (opsz, wght) | [@fontsource-variable/inter](https://fontsource.org/fonts/inter) 5.3.0 · designed by Rasmus Andersson | SIL Open Font License 1.1 | UI and body text. Self-hosted. |

## Icons

| Asset | Source | Licence | Notes |
|---|---|---|---|
| Lucide icons | [@lucide/angular](https://lucide.dev) 1.85.0 | ISC | Outline icons at 1.5 px stroke. Only imported icons are bundled. |
| Ionicons | [ionicons](https://ionic.io/ionicons) 8.1.1 | MIT | Used internally by Ionic components in the Android app. |

## Images and illustrations

| Asset | Source | Licence | Notes |
|---|---|---|---|
| Landing hero illustration (`apps/web/src/app/landing/hero-illustration.ts`) | Original work for this project | Project licence | Hand-authored inline SVG. |
| Favicon / house mark (`apps/*/public/favicon.svg`, header mark) | Original work for this project | Project licence | |
| Android launcher icons and splash (`apps/mobile/android/app/src/main/res/mipmap-*`, `drawable*`) | Capacitor Android template defaults | MIT (Capacitor) | **Placeholder.** Replace with generated brand icons (`@capacitor/assets`) before release (Phase 8). |

## Data files

| Asset | Source | Licence | Notes |
|---|---|---|---|
| Common-password list (`server/src/Spacecraft.Infrastructure/Auth/Resources/common-passwords-12plus.txt.gz`) | [SecLists](https://github.com/danielmiessler/SecLists) `Passwords/Common-Credentials/Pwdb_top-1000000.txt` | MIT | Filtered to entries of 12+ characters (31,094 lines), gzip. SHA-256 `3bbbafc03fac784e76cf91d3cd1013ccb16f865625fbfcb201cff23f245b44fa`. Offline fallback for the breached-password check (ADR-031, ADR-056). |

## 3D models, PBR textures, HDRIs

None yet. The seeded furniture catalogue (Phase 6) will list every model here with its source URL, author, licence and any modifications (rescaling, Draco/KTX2 compression, re-materialing). Preferred sources: Poly Haven (CC0), Kenney (CC0), Quaternius (CC0), ambientCG (CC0).
