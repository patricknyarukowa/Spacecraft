# Spacecraft

**See a space before you change it.** Photograph a room, model it accurately in 3D, then repaint, refloor and refurnish it before you change a thing.

Spacecraft is an Nx monorepo with an Angular web app, an Ionic/Capacitor Android app and an ASP.NET Core API on SQL Server.

| | |
|---|---|
| Brief and standing instructions | [CLAUDE.md](CLAUDE.md) |
| Architecture, data model, API and phases | [docs/PLAN.md](docs/PLAN.md) |
| Decision log (ADRs) | [docs/DECISIONS.md](docs/DECISIONS.md) |
| Security controls and tests | [docs/SECURITY.md](docs/SECURITY.md) |
| Accessibility checks | [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md) |
| Performance targets and device procedure | [docs/PERFORMANCE.md](docs/PERFORMANCE.md) |
| Android release build | [docs/RELEASE.md](docs/RELEASE.md) |
| Production on Azure (South Africa North) | [docs/PRODUCTION.md](docs/PRODUCTION.md) |
| Asset licences | [ASSETS.md](ASSETS.md) |

**Status:** All phases (0–8) built and approved; ready for the owner's pre-launch actions (PLAN.md §12). Phase 9, rooms from photos, is built and waiting for approval (PLAN.md §15, spike report in [PHASE9-SPIKE.md](docs/PHASE9-SPIKE.md)): enter the room's length and width, assign photos to walls (a guided camera sequence on Android), get advice on photos to add or retake, then review the furniture, doors and windows found by a self-hosted model and open the result in 3D. All MVP features are in place: accounts with admin two-step verification, the admin console, projects, rooms and photos, photo-assisted floor plans, the 3D planner, and design proposals with compare and export. Phase 8 re-audited security (with fixes), added an accessibility pass, a signed Android release build, and guides for production on Azure ([PRODUCTION.md](docs/PRODUCTION.md)), releases ([RELEASE.md](docs/RELEASE.md)) and on-device performance ([PERFORMANCE.md](docs/PERFORMANCE.md)). Phase 10 (owner feedback, PLAN.md §16) adds password tips that suggest rather than require, 153 catalogue items with matching detection labels (wall-mounted and ceiling items included), labelled boxes for anything without a model, and right-angled room shapes with recesses and box-outs in the photo flow. Phase 11 (PLAN.md §17) resizes rooms with furniture keeping its size, adds door and window styles, and makes detection stricter; Phase 12 (§18) brings the tool rail with Search, Build, Furnish, Finishes and My items. Phase 13 (§19) starts a project or a house's room three ways: from scratch, with a room wizard that sizes, finishes and furnishes it, or by tracing an uploaded floor-plan image into several rooms, on the web and Android. Phase 14 (§20, built and approved) builds and furnishes a whole house in one editor: floors, joined rooms, stairs, roofs and whole-house design versions. Phase 15 (§21, built and approved) adds the outdoors in the same editor:
- a plot, typed, dragged or traced over the house's floor plan;
- flat or sloped ground with hills, hollows and rocky areas;
- a garden per version: lawns, paths, fences with gates, pools and ponds, and 77 outdoor items.

Phase 16 (§22, built and waiting for approval) adds **Find rooms** to the floor-plan tracer: once the scale is set, our own server reads the plan and suggests its rooms, doors and windows, which you keep, change or delete before the rooms are made. It works best on plans with solid or hatched walls (PLAN.md §22.8 has the measured results).

---

## Prerequisites (Windows + PowerShell)

| Tool | Version | Install |
|---|---|---|
| .NET SDK | 10.0.405 (pinned in `global.json`) | `winget install Microsoft.DotNet.SDK.10 --version 10.0.405` |
| Node.js | 26.14.0 LTS (pinned in `.nvmrc`) | `winget install OpenJS.NodeJS.LTS` |
| Docker Desktop | current, WSL 2 backend | `winget install Docker.DockerDesktop`, then reboot and start Docker Desktop |
| JDK | 21 (Temurin) | `winget install EclipseAdoptium.Temurin.21.JDK` (Android only) |
| Android Studio + SDK 36 | current | Android only. Set `ANDROID_HOME` to `%LOCALAPPDATA%\Android\Sdk`. |

Trust the ASP.NET Core HTTPS development certificate once:

```powershell
dotnet dev-certs https --trust
```

## First run

```powershell
git clone <repo-url> Spacecraft
cd Spacecraft
npm ci
./scripts/dev-up.ps1
```

`dev-up.ps1` does the following, and is safe to re-run:
1. Generates `.env` with a random SQL Server password (git-ignored) and stores the connection string and a 256-bit JWT key in `dotnet user-secrets`.
2. Starts SQL Server 2025 and Mailpit in Docker (loopback-only ports) and waits until they are healthy.
3. Applies EF Core migrations.
4. Opens the API and the web app in two new windows. On first start the API seeds the admin and the 153-item furniture catalogue (`Seed:Catalogue:Enabled`; existing items and admin edits are left alone).

| Service | URL |
|---|---|
| Web app (dev server, proxies `/api`, `/health`, `/media`) | http://localhost:4200 |
| API | https://localhost:7180 |
| API reference (Scalar, Development only) | https://localhost:7180/scalar |
| Mailpit (dev email inbox) | http://localhost:8025 |
| SQL Server | `127.0.0.1,14333` (user `sa`, password in `.env`; use the IP, not `localhost`) |

**Rooms from photos (optional).** The detection model isn't committed. Create it once with `./scripts/export-models.ps1` (needs Python 3.13 and about 5 GB free while it runs; it only downloads). Without the files the API logs "Rooms from photos is unavailable" and the apps hide the feature. To try the flow without the model, start the API with the deterministic stand-in: `$env:Reconstruction__Vision = 'Fake'` (Development only; red, green and blue photos stand for different furniture, see `FakeRoomVision`).

`./scripts/dev-up.ps1 -ServicesOnly` starts only Docker and migrations. `./scripts/dev-down.ps1` stops the services (`-RemoveData` also deletes the volumes). `./scripts/reset-db.ps1` recreates the database.

## Accounts in development

- **Create a user:** register at http://localhost:4200/auth/register, then open the confirmation email in Mailpit (http://localhost:8025). Passwords need 12+ characters and are checked against breached-password lists, so well-known phrases are refused.
- **Create the first admin** (stored in user-secrets, never in the repo). Start the API afterwards; it seeds the admin once, and the first sign-in forces a new password:

  ```powershell
  ./scripts/seed-admin.ps1 -Email admin@example.test -DisplayName 'Site Admin'   # generates a password and shows it once
  ./scripts/seed-admin.ps1 -Email admin@example.test -Password (Read-Host -AsSecureString 'Password')
  ```

- **Admin console:** sign in as the admin and choose **Admin** in the header (http://localhost:4200/admin). It covers:
  - users: search, filter, sort, deactivate and activate, reset email, temporary password;
  - the audit log;
  - catalogue items: details, GLB model and thumbnail uploads, retire and restore;
  - room templates: the four built-ins are read-only (duplicate them to change them).
- **Projects and photos:** after signing in, the dashboard (http://localhost:4200/app/projects) creates a single-room or house project. Open a room to add photos. The first upload asks you to accept the photo privacy notice, which is recorded once per account.
- **A whole house:** a house project's page has **Open house** (http://localhost:4200/app/projects/{id}/house), one editor for building and furnishing every room: floors, joined rooms, doors through shared walls, stairs and roofs in 2D and 3D, and whole-house versions with **Compare** (PLAN.md §20). **More → Export project** saves the plans and 3D pictures as a PDF, a Word document or images (PLAN.md §27). Deleting a project is for good.
- **Daily maintenance jobs** (purge of deleted projects, token cleanup, audit IP retention, orphaned-file sweep) start 10 minutes after the API starts and then run every 24 hours. Set `Maintenance:IntervalMinutes` to `0` to turn them off, or to a few minutes to watch them in the logs.
- **Uploaded files** go to `.data/storage` (git-ignored) in development. `dev-up.ps1` creates the media signing key in user-secrets. Set `Storage:Provider` to `Azure` to use Blob Storage (see `docs/SECURITY.md` §2.14).

## Everyday commands

```powershell
# Frontend: all projects, or one
npx nx run-many -t lint test build
npx nx serve web
npx nx test web
npx nx lint shared-ui

# Backend (Docker must be running: database tests use a SQL Server container, storage tests an Azurite container)
dotnet build server/Spacecraft.slnx
dotnet test --solution server/Spacecraft.slnx
dotnet format server/Spacecraft.slnx
# or through Nx
npx nx test server

# Coverage gate (Domain + Application >= 80%)
dotnet test --solution server/Spacecraft.slnx -- --coverage --coverage-output-format cobertura
./scripts/check-coverage.ps1

# E2E: builds the web app; the API serves it production-style over HTTPS on port 7190
# with its own database (SpacecraftE2E, dropped and recreated each run) and a throwaway admin.
# Needs SQL Server and Mailpit (the tests read confirmation/reset emails) plus internet access (HIBP):
# ./scripts/dev-up.ps1 -ServicesOnly
# A setup project changes the seeded admin's password once per run; the other projects depend on it.
npx nx e2e web-e2e
npx playwright test -c apps/web-e2e/playwright.config.mts --project=desktop admin   # one file, after a web build
npx playwright test -c apps/web-e2e/playwright.config.mts --project=desktop-3d planner   # 3D specs run in the *-3d projects

# Regenerate TypeScript API types after changing endpoints (commit the result)
./scripts/gen-api-types.ps1

# Type-check spec files (Vitest strips types without checking them; CI runs this)
node scripts/check-spec-types.mjs

# Rebuild the seed furniture or floor textures (rarely; the output is committed). Download the
# sources listed in ASSETS.md first; the scripts check each file's SHA-256 before using it.
node scripts/catalogue/build-catalogue.mjs C:/Downloads/kenney_furniture-kit.zip
node scripts/catalogue/build-floors.mjs C:/Downloads/ambientcg

# Rooms from photos: create the model files, or check the real model on your own photos (this machine only;
# walls of a rectangle are w1 to w4, counter-clockwise seen from above)
./scripts/export-models.ps1
./scripts/export-models.ps1 -QueriesOnly -UpdateManifest   # after changing the detection labels (keeps the model file)
./scripts/test-vision.ps1 -Length 4000 -Width 3000 -Photo 'C:/photos/wall1.jpg=w1','C:/photos/wall2.jpg=w2'
# Any floor plan, saved as a case file; --detections caches the model's findings so placement rules re-run in seconds
dotnet run --project server/tools/Spacecraft.VisionCheck -c Release -- .data/models assets/catalogue/manifest.json --case C:/photos/room.case.json --detections C:/photos/room.detections.json

# Security checks run in CI
./scripts/check-vulnerable-packages.ps1
npm audit --audit-level=high
```

### Android

```powershell
npx nx run mobile:cap-sync                          # production web build + cap sync
npx nx run mobile:cap-sync:development              # emulator build: API at http://10.0.2.2:5180
npx nx run mobile:android-debug                     # assemble app-debug.apk
npx nx run mobile:cap-open                          # open in Android Studio
```

The emulator reaches the host API at `http://10.0.2.2:5180`. Plain HTTP is allowed only for that host and only in debug builds, and the API skips its HTTPS redirect in Development for this reason. Release builds are HTTPS-only.

Room photos come from the system camera or the Android Photo Picker (`@capacitor/camera`). Neither needs an app permission, and nothing is saved to the gallery. In the browser preview, a file picker is shown instead.

Exported images open the Android share sheet (`@capacitor/filesystem` and `@capacitor/share`): the image is written to the app's cache and the user picks where it goes. No storage permission is needed. In the browser preview the image downloads instead.

`npx nx serve mobile` previews the app in a browser at http://localhost:8100 against the dev API. Off-device the refresh token is kept in memory (never in web storage), so a reload signs you out. On a device it lives in the Android Keystore. Confirmation and reset links in emails open the web app.

## Repository layout

```
apps/web              Angular web app (landing, auth, account, projects and photos, floor plans, planner, designs and compare, admin console)
apps/web-e2e          Playwright E2E (production-like, API-hosted build)
apps/mobile           Ionic + Capacitor Android app (android/ is the native project)
libs/shared/ui        Design tokens, base styles, Ionic theme map, UI primitives (dialog, pagination, tables)
libs/shared/models    Generated API types (do not edit by hand)
libs/shared/util      Pure helpers (unit conversion); testing/ holds test-only helpers (dialog shim)
libs/shared/data-access  API config, HTTP services, auth, the paged-list store feature
libs/admin/state      Admin API client and SignalStores, temporary passwords
libs/projects/state   Projects, rooms, photos and designs client, SignalStores and the photo upload queue (web and Android)
libs/projects/reconstruction  Rooms from photos: API store, review model, advice wording, tutorial and its drawings (web and Android)
libs/planner/engine   Pure TS: RoomGeometry rules, editing, snapping, units, undo history
libs/planner/three    Three.js room builder, design stage, planner and compare views, image export (import dynamically only)
libs/planner/floorplan  Floor-plan editor, photo reference panel, wall textures, 3D preview (web and Android)
libs/planner/feature  The design planner (store, 3D and plan views, catalogue, paint, floors, inspector), compare and image export (web and Android)
assets/catalogue      Seed furniture: GLBs, thumbnails and manifest, built by scripts/catalogue (committed)
fixtures/             Shared validator cases read by both the C# and TS tests
models/               Detection model manifest (pinned revision, labels, SHA-256); the model files aren't committed
tools/model-export    Locked Python toolchain that exports the detection model (run by scripts/export-models.ps1)
server/tools          VisionCheck: runs the photo check and placement on local photos (scripts/test-vision.ps1)
server/               .NET 10 solution: Api, Application, Domain, Infrastructure + tests
server/openapi        Generated OpenAPI document (committed)
tools/openapi         Isolated, locked openapi-typescript toolchain
scripts/              PowerShell dev scripts, CI checks, and the catalogue and floor asset builders
docs/                 Plan, decisions, security
```

Every library has a private `package.json` declaring `sideEffects`, so unused barrel exports stay out of the initial bundle (ADR-068). Copy one when adding a library.

## Troubleshooting

- **"Docker is installed but not running".** Start Docker Desktop. On first install, Windows needs a reboot to enable WSL 2.
- **Browser warns about the API certificate.** Run `dotnet dev-certs https --trust`.
- **Port 14333, 7180, 7190 (E2E), 4200 or 8100 is in use.** Stop the other process, or change the port in `docker-compose.yml` or `server/src/Spacecraft.Api/Properties/launchSettings.json`.
- **`Connection string 'Default' is not configured`** or **`Storage:MediaSigningKey`** errors. Run `./scripts/dev-up.ps1`; it writes user-secrets.
- **"The SPA build contains folders that server routes would hide".** A build wrote a top-level folder named like a server route (`media`, `api`, ...). Keep `outputPath.media` set to `static` in `apps/web/project.json` (ADR-067).
