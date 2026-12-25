# Spacecraft

[![CI](https://github.com/patricknyarukowa/Spacecraft/actions/workflows/ci.yml/badge.svg)](https://github.com/patricknyarukowa/Spacecraft/actions/workflows/ci.yml)

A 3D room and house planner for the web and Android. Photograph a room or draw a whole house, see it in 3D, then repaint, refloor and refurnish it before you change a thing. Built with Angular, Ionic, Three.js, ASP.NET Core and SQL Server.

![Turning a house around in 3D, opening it up, repainting it, walking through it, then exporting an architect's plan](docs/demo.gif)

## What it does

- **Start any way you like:** from scratch, with a room wizard that sizes and furnishes a room, by tracing a floor-plan image, or from photos of the room.
- **Build a whole house:** joined rooms, floors, doors, windows, archways, stairs and roofs, in one editor for 3D and plan.
- **Furnish and finish:** over 200 indoor and outdoor items that snap to walls and warn when they overlap, with paint, floors and ceilings.
- **Go outside:** a plot with lawns, paths, fences, pools and trees, on flat or sloped ground.
- **Look around:** orbit the house, walk through it at eye height, or work on the plan with its measurements. Switch between day and evening light.
- **Compare versions:** keep the current state, try proposals and see them side by side.
- **Export the project:** a PDF, a Word document or images, with 3D pictures and plans drawn to scale for architects.
- **Rooms from photos:** a detection model on the app's own server finds furniture, doors and windows in your photos. You check the result before it's saved.
- **Admin console:** users, the furniture catalogue, room templates and an audit log.

| | |
|---|---|
| ![The house from outside, with its roof, garden and pool](docs/screenshots/outside.png) | ![The ground floor with its walls cut away](docs/screenshots/ground-floor.png) |
| ![Trying a wall colour from the Finishes panel](docs/screenshots/finishes.png) | ![The first floor: bedroom, kids' room and study](docs/screenshots/first-floor.png) |
| ![Walking through the living room](docs/screenshots/walk.png) | ![The plan view of the house and its plot](docs/screenshots/plan.png) |
| ![Choosing what goes in an export](docs/screenshots/export.png) | ![An exported ground floor plan, to scale with measurements](docs/screenshots/drawing.png) |

<p>
  <img src="docs/screenshots/phone-house.png" alt="The house in 3D on a phone" width="240">
  <img src="docs/screenshots/phone-plan.png" alt="The house plan on a phone" width="240">
</p>

## Tech stack

| Layer | Technology | Folder |
|---|---|---|
| Web app | Angular 22 (standalone components, signals), Three.js | `apps/web/`, `libs/` |
| Android app | Ionic and Capacitor, sharing the web app's libraries | `apps/mobile/` |
| Backend | ASP.NET Core 10 Web API | `server/` |
| Database | SQL Server with Entity Framework Core | `server/src/Spacecraft.Infrastructure/` |
| Sign-in | ASP.NET Core Identity, short-lived JWTs, rotating refresh tokens, two-step sign-in for admins | |
| Photo analysis | ONNX Runtime with OWLv2, and OpenCvSharp, on the app's own server | |
| Tests | xUnit with Testcontainers, Vitest, Playwright, GitHub Actions | `server/tests/`, `**/*.spec.ts`, `apps/web-e2e/` |

## Technical highlights

- **The planner's rules don't know about the screen.** Geometry, snapping, collisions, stairs and undo are plain TypeScript with no Angular or Three.js, so the web app, the Android app and the tests all use the same code. See `libs/planner/engine/`.
- **One drawing, every format.** A plan is laid out once in paper millimetres. The PDF draws it as vectors, and Word and the images draw it on a canvas. See `libs/planner/engine/src/lib/sheet/`.
- **Exports never leave the device.** The PDF, Word and image files are made in the browser, and their libraries load only when they're needed.
- **Three.js stays out of the first page.** A build check fails if it, or the export code, reaches the initial bundle. See `scripts/check-initial-bundle.mjs`.
- **Uploaded photos are never stored as sent.** Each one is checked by its content, decoded under strict limits and re-encoded, which removes its GPS location. See [docs/SECURITY.md](docs/SECURITY.md).
- **Nobody sees anyone else's projects.** The database layer filters every query by owner, and a test matrix tries each endpoint as another user. See `OwnershipMatrixTests.cs`.
- **A stolen refresh token gives itself away.** Tokens rotate on every use, and reusing an old one ends the whole session.

## Run it

You need the [.NET 10 SDK](https://dotnet.microsoft.com/download), [Node.js 26](https://nodejs.org) and [Docker Desktop](https://www.docker.com/products/docker-desktop/). The scripts are for Windows PowerShell.

```powershell
git clone https://github.com/patricknyarukowa/Spacecraft.git
cd Spacecraft
dotnet dev-certs https --trust          # first time only
npm ci                                  # first time only
./scripts/dev-up.ps1                    # database, API and website
```

Open http://localhost:4200 and register. The confirmation email arrives in the local test inbox at http://localhost:8025, not in your real one.

The first run creates the database and fills the furniture catalogue. To make an admin account:

```powershell
./scripts/seed-admin.ps1 -Email admin@example.test -DisplayName 'Site Admin'
```

Everything else, including the Android app, rooms from photos and troubleshooting, is in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Tests

```powershell
npx nx run-many -t lint test build                 # web, Android and shared libraries
dotnet test --solution server/Spacecraft.slnx      # API, needs Docker running
npx nx e2e web-e2e                                 # the whole app in a real browser
```

On every push, GitHub Actions runs these, builds the Android app, and checks for secrets and vulnerable packages.

## Structure

```
apps/web         the website
apps/mobile      the Android app
apps/web-e2e     browser tests
libs/planner     the planner: rules, 3D, floor plans and the editor
libs/projects    projects, photos and rooms from photos
libs/shared      design system, API client and shared types
server/          the API, its domain and its tests
assets/          the furniture catalogue
scripts/         setup, checks and asset builders
docs/            guides, decisions, screenshots and the demo gif
```

## Documentation

| | |
|---|---|
| [Development guide](docs/DEVELOPMENT.md) | Setup, commands, Android and troubleshooting |
| [Plan](docs/PLAN.md) and [decisions](docs/DECISIONS.md) | Architecture, data model, API and why things are the way they are |
| [Security](docs/SECURITY.md) | Controls and tests, against OWASP ASVS Level 2 |
| [Accessibility](docs/ACCESSIBILITY.md) and [performance](docs/PERFORMANCE.md) | Targets and how they're checked |
| [Production](docs/PRODUCTION.md) and [Android release](docs/RELEASE.md) | Putting it online |
| [Project brief](CLAUDE.md) | What was asked for, phase by phase |

## Not online yet

Spacecraft runs on your own machine for now. Before launch it still needs hosting, an email provider, a domain, and the legal contact details its privacy notice shows. [docs/PRODUCTION.md](docs/PRODUCTION.md) has the steps. The Android app hasn't been published.

## Credits

Furniture models come from [Kenney](https://kenney.nl) and other open-licence sources, and floor and ground textures from [ambientCG](https://ambientcg.com). The fonts are Fraunces and Inter (SIL Open Font License). Every asset and its licence is listed in [ASSETS.md](ASSETS.md). The house in the pictures is made up.

## Licence

The code is under the [MIT Licence](LICENSE). The furniture models, textures, photos, fonts, detection model and third-party libraries keep their own licences, listed in [ASSETS.md](ASSETS.md) and in each package.
