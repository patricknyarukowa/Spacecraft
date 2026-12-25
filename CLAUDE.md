# CLAUDE.md — Spacecraft 3D Room & House Planner

> Working name: **Spacecraft** (rename freely). This file is the project brief and the standing instructions for Claude Code. Read it in full before doing anything, and re-read the relevant section at the start of each phase.

---

## 0. How to work on this project

You are the lead engineer building this product from an empty folder. The owner is a developer with a C#/ASP.NET/Angular/SQL background and a penetration-testing focus, so he will review the code closely, especially auth, file handling and access control.

**Working rules**

1. **Plan before building.** At the start of the project, write `docs/PLAN.md` with the architecture, solution layout, data model (ERD in Mermaid), API surface and phase breakdown, then **stop and wait for approval** before writing application code.
2. **Work in phases** (section 9). Finish one phase completely before starting the next: code, tests, docs, all passing. At the end of each phase, give a short summary (what was built, how to run it, known gaps) and **stop for approval**.
3. **Pick best-practice defaults yourself.** Where this brief doesn't decide something, choose the current industry-standard approach, record the decision in `docs/DECISIONS.md` (one short ADR-style entry each) and carry on. Only stop to ask when a choice is hard to reverse *and* could reasonably go either way.
4. **Use the latest stable versions.** Before scaffolding, check the current stable releases of each framework below. Prefer the current **LTS** where one exists (.NET). Pin exact versions. Never use preview or RC packages.
5. **The dev machine is Windows with PowerShell.** All scripts, README commands and tooling must work in PowerShell. Provide `.ps1` scripts where scripts are needed. Docker Desktop is available for SQL Server and other local services.
6. **Git hygiene.** Use small, focused commits with conventional-commit messages (`feat:`, `fix:`, `chore:`, `test:`, `docs:`, `sec:`). Never commit secrets.
7. **Tests are part of done.** Every phase ships with tests (section 8). Don't mark a phase complete if tests fail or are skipped.
8. **No copyrighted assets.** The visual design is *inspired by* commercial themes. Don't copy their code, images, fonts or icons. Use only open-licence assets (MIT, Apache-2.0, CC0, CC-BY with attribution recorded in `ASSETS.md`).
9. **Keep this file current.** When a decision changes something described here, update this file in the same commit.

---

## 1. Product overview

Spacecraft helps people **see a space before they change it**. A user photographs a room, or every room in a house, with their phone, or uploads existing photos. They build an accurate 3D model of the space as it is now, then redesign it: paint the walls, change the floors, and move, add or remove furniture.

### Target users
| Persona | What they need |
|---|---|
| **Architects** | Capture the current layout of a property quickly as a base for redesign and renovation proposals. |
| **House designers / renovators** | A "before" model of a room or house under renovation, then design iterations on top of it. |
| **Decorators** | Try paint colours, finishes and furniture arrangements and show clients the result. |
| **People moving home** | Plan a new house or room: where the bed, sofa or fridge goes, and what colour the walls should be. |

### Core user journey (MVP)
1. Sign up / log in.
2. Create a **Project**, either a single room or a house with multiple rooms.
3. For each room, **add photos** with the phone camera (mobile) or upload from gallery/local storage (mobile and web). A room can have several photos covering different walls and areas.
4. **Build the room model** with photo-assisted modelling (section 4): draw the floor plan, set wall lengths and ceiling height, mark doors and windows, using the photos as reference.
5. **Recreate existing furniture** by placing items from the built-in catalogue to match what's in the photos.
6. **Redesign:** paint walls, change flooring, move, rotate, swap, add or delete furniture.
7. **View in 3D** (orbit, plus first-person walkthrough) and in a 2D top-down plan.
8. **Save** versions, e.g. "Current" vs "Proposal A" vs "Proposal B", and compare them.
9. **Export** a snapshot image (PNG) of any view.

---

## 2. Tech stack

| Layer | Technology |
|---|---|
| Backend API | **ASP.NET Core Web API**, C#, latest .NET LTS |
| Data | **Microsoft SQL Server** (Docker container locally), **EF Core** (code-first migrations) |
| Auth | **ASP.NET Core Identity** + JWT access tokens + rotating refresh tokens |
| Web frontend | **Angular** (latest stable, standalone components, signals, strict mode) |
| Mobile app | **Ionic (Angular)** + **Capacitor**, **Android only** for now (iOS later, so keep platform code isolated) |
| 3D | **Three.js** (wrapped in an Angular service/component layer), GLB/glTF models |
| Workspace | **Nx monorepo** so web and mobile share libraries |
| Vision (Phase 9) | **ONNX Runtime** (CPU) + **OpenCvSharp**, self-hosted open-licence model (OWLv2; ADR-109), files pinned by SHA-256 (ADR-113) |
| File storage | Abstraction `IFileStorage`. **Local disk** in development, **Azure Blob Storage** in production |
| API docs | OpenAPI (built-in .NET OpenAPI + Scalar or Swagger UI, dev only) |
| Logging | Serilog (structured, to console + file; no sensitive data) |
| Testing | xUnit + AwesomeAssertions (Apache-2.0 fork of FluentAssertions, which became commercially licensed in v8; see ADR-009) + Testcontainers (SQL Server) for API; Vitest for Angular; Playwright for web E2E |
| CI | GitHub Actions: build, test, lint, dependency audit, secret scan |

### Suggested repository layout
```
/apps
  /web            Angular web app (responsive)
  /mobile         Ionic Angular + Capacitor (Android)
/libs
  /shared/ui            design-system components, theme tokens
  /shared/data-access   typed API client, auth, interceptors, state
  /shared/models        TypeScript DTO interfaces
  /planner/engine       room geometry, snapping, units, undo history, placement rules (no Angular, no Three.js)
  /planner/three        Three.js scene: room builder, scene host, compare view, image export (imported dynamically only, ADR-083)
  /planner/floorplan    2D floor-plan editor, photo reference panel, wall textures, 3D preview
  /planner/feature      planner UI (toolbars, panels, catalogue)
/server
  /src/Spacecraft.Api             controllers/endpoints, middleware, DI
  /src/Spacecraft.Application     use cases, validation, DTOs
  /src/Spacecraft.Domain          entities, value objects, domain rules
  /src/Spacecraft.Infrastructure  EF Core, Identity, storage, email
  /tests/...                      unit + integration tests
/docs             PLAN.md, DECISIONS.md, SECURITY.md, API.md
/scripts          PowerShell helpers (dev-up.ps1, seed-admin.ps1, etc.)
docker-compose.yml  SQL Server (+ Azurite for blob emulation, optional)
```
Use a clean/layered architecture on the server. Keep it pragmatic, not ceremonial.

---

## 3. Roles & accounts

### Roles
- **User** (default on registration): manages only their own projects, rooms, photos and designs.
- **Admin** (superuser): everything a User can do, plus the admin console.

### Admin capabilities
- View a paginated, searchable, sortable **list of all registered users** (name, email, role, status, created date, last login).
- **Activate / deactivate** user accounts. Deactivation immediately revokes all of that user's refresh tokens and blocks login.
- **Reset a user's password** the secure way:
  - Option A: trigger a password-reset email to the user (time-limited, single-use token).
  - Option B: set a **temporary password** that forces the user to choose a new one on next login.
  - The admin **never** sees an existing password, and passwords are never logged or emailed in plain text.
- **Manage catalogue & templates:** add, edit and retire furniture items (upload GLB model + thumbnail + metadata) and **room templates** (pre-built layouts such as "Standard bedroom", "Galley kitchen").
- View the **audit log** (section 7).

### Admin rules
- An admin cannot deactivate or demote themselves, and the system must always keep at least one active admin.
- The first admin is created by a **seeding step that reads credentials from configuration/secrets** (user-secrets in dev, environment/Key Vault in prod), forcing a password change on first login. Never hard-code admin credentials.
- Promoting a user to admin is out of scope for the MVP UI. Record it as a future item, but design the roles table to support it.

### Account features (all users)
- Register (email + password), email confirmation, login, logout, forgot/reset password, change password, edit profile, **delete my account and all my data** (POPIA right to erasure).
- Password policy: minimum length 12, checked against a breached-password list (k-anonymity range check against Have I Been Pwned or a bundled list). Don't use arbitrary composition rules.
- Account lockout after repeated failed logins (with backoff), and generic error messages (no user enumeration).
- Leave room for optional Google sign-in and TOTP 2FA later. TOTP 2FA for admins is a stretch goal for the security phase.

---

## 4. Room modelling (photo-assisted, MVP approach)

**Decision:** version one uses **photo-assisted manual modelling**. The user supplies real dimensions, and photos act as reference images and optional wall textures. Don't attempt automatic 3D reconstruction in the MVP.

**Phase 9 (owner's request, 2026-12-08) adds rooms from photos in assisted mode** (`docs/PLAN.md` §15, ADR-108 to ADR-116; the spike in `docs/PHASE9-SPIKE.md` showed an automatic floor plan isn't reliable). Owner decisions:
- the analysis runs **on our own server** with open-licence models, and photos never go to an outside AI service;
- detected furniture, doors and windows become the **closest catalogue model** and openings, placed against the wall each photo is assigned to, movable like any item;
- real-world size comes from the room's **length and width** the user types (or the floor plan already drawn), 2026-12-10;
- a **photo tutorial** (illustrated steps, Android and web versions) and a **photo check** that recommends photos to add or retake come before building;
- the user always reviews and fixes the result before it's saved.

**Structure the code so automatic methods plug in** behind an interface:
```
IRoomReconstructionProvider
  ├─ ManualReconstructionProvider          (MVP: user-entered geometry)
  ├─ PhotoReconstructionProvider           (Phase 9: object detection + placement by photo wall, on our server)
  └─ ArCoreMeasurementProvider             (future: Android ARCore depth/measure via Capacitor plugin)
```
All providers output the same **RoomGeometry** model, so the planner engine never cares where the geometry came from.

### MVP modelling features
- **2D floor-plan editor:** click/tap to place corners and draw walls, snap to grid and right angles, type exact lengths (metric by default, imperial toggle), set ceiling height per room.
- Start from **room templates** (rectangle, L-shape, admin templates) and adjust.
- **Openings:** doors and windows placed on walls with width, height and sill height.
- **Photo reference panel:** photos for the current room shown beside the editor. The user can tag each photo with the wall it shows.
- **Wall textures (optional):** apply a cropped photo region as a wall texture so the "current state" model looks like the real room.
- A **house** is a set of rooms with a floor level. MVP: rooms are modelled individually and listed under the house. A stretch goal is arranging rooms side by side on one house plan.

---

## 5. Planner features

### Furniture catalogue
- A seeded catalogue of common items in categories: **Bedroom** (beds, wardrobes, side tables), **Living** (sofas, chairs, coffee tables, TV units), **Kitchen** (fridge, stove/oven, counters, dining table), **Bathroom** (bath, shower, toilet, basin), **Office**, **Decor** (rugs, lamps, plants).
- Each item has a name, category, real-world dimensions (W×D×H), a GLB model, a thumbnail, optional colour/material variants, and a licence/attribution.
- Use only **CC0 / permissively licensed models** (e.g. Poly Haven, Kenney, Quaternius) and record each one in `ASSETS.md`. Where no suitable model exists, generate a clean, correctly sized placeholder (box with label).
- Search and filter by category and size. Items can be **resized** within sensible limits.

### Placement and editing
- Drag from catalogue into the 3D or 2D view, **move, rotate (15° snap + free), duplicate, delete**, lock in place.
- Collision awareness: items stay inside walls and warn on overlap. Snap against walls.
- **Undo / redo** with a full history stack.
- Show measurements: distance to nearest walls while dragging.
- Touch gestures on mobile: one finger to orbit or drag the selected item, pinch to zoom, two fingers to pan, and a rotate handle.

### Painting and finishes
- **Paint walls:** pick a colour (picker + curated palettes + hex entry) and apply to one wall or all walls. Matte/satin/gloss finish changes material roughness.
- **Floors:** choose from flooring materials (wood, tile, carpet, concrete). Use open-licence PBR textures.
- **Ceiling** colour.
- Keep a "recently used colours" list per project.

### Views
- 3D **orbit** view, 3D **first-person walkthrough** (WASD/joystick at eye height), 2D **top-down plan** with dimensions.
- Lighting: a reasonable default (ambient + directional + soft shadows), with a day/evening toggle.

### Design versions
- Each room/house can have multiple **Designs**. The first one is "Current state". Users can duplicate a design to start a proposal.
- **Side-by-side or toggle compare** between two designs.
- Export PNG snapshot of the current view.

### Performance targets
- Planner loads a typical room (≤ 30 items) in under 3 seconds on a mid-range Android phone.
- Keep 60 fps on desktop and at least 30 fps on mid-range Android. Use instancing where useful, compress models (Draco/meshopt) and textures (KTX2) where it pays off (ADR-088: the seed models are small untextured GLBs and the floors are WebP), and dispose of geometries and materials properly.
- Lazy-load the planner module and Three.js. They must not bloat the landing or auth bundles.

---

## 6. Data model (starting point — refine in PLAN.md)

- **User** (Identity) — display name, status (Active/Deactivated), created/last-login timestamps, MustChangePassword flag
- **RefreshToken** — hashed token, user, expiry, created/revoked, replaced-by (rotation chain), device info
- **Project** — owner, name, type (Room | House), description, created/updated, soft-delete
- **Room** — project, name, floor level, ceiling height, `GeometryJson` (walls, openings), order
- **Photo** — room, storage key, original filename (sanitised), content type, size, width/height, wall tag, uploaded at
- **Design** — room, name, IsCurrentState, created/updated, `SceneJson` (placed items, wall/floor/ceiling finishes), version/row-version for optimistic concurrency
- **CatalogueItem** — name, category, dimensions, model storage key, thumbnail key, variants JSON, licence, attribution, IsActive
- **RoomTemplate** — name, description, `GeometryJson`, thumbnail, IsActive
- **AuditLog** — actor, action, target type/id, timestamp, IP, details JSON (no secrets)

Every user-owned query is **filtered by owner on the server**. Add an EF Core global query filter or an explicit ownership check in every handler, plus tests proving that user A cannot read or change user B's resources (IDOR tests).

Version the JSON schemas (`schemaVersion` field) so saved scenes can be migrated later.

---

## 7. Security requirements (non-negotiable)

Build to the **OWASP Top 10 (latest edition)** and **OWASP ASVS Level 2** as the target. Document how each item is handled in `docs/SECURITY.md`. Key requirements:

**Access control (A01)**
- Deny by default. Every endpoint has `[Authorize]` unless explicitly public. Admin endpoints use a policy requiring the Admin role.
- Ownership checks on every resource. Use GUIDs as public IDs, never sequential integers.
- Write automated tests for horizontal (user-to-user) and vertical (user-to-admin) privilege escalation.

**Cryptography (A02/A04)**
- HTTPS everywhere, with HSTS in production.
- Identity's default password hasher (PBKDF2) with current iteration counts. Refresh tokens are stored **hashed**.
- JWT: short-lived access tokens (≈10–15 min), validate issuer/audience/lifetime/signing key, signing key from secrets (≥256-bit), no sensitive claims.

**Token handling**
- Web: keep the access token **in memory only**. The refresh token goes in an **HttpOnly, Secure, SameSite=Strict cookie** scoped to the auth endpoints that use it (`/api/v1/auth`: refresh and logout), with Origin + antiforgery CSRF protection on those endpoints (ADR-014).
- Web sessions end after 10 minutes without activity (warning at 9), and the server's web refresh window is 15 minutes; Android keeps 14 days (ADR-160).
- Mobile: store the refresh token in Android secure storage (Keystore-backed, via a Capacitor secure-storage plugin), never in localStorage or Preferences.
- Refresh token **rotation with reuse detection**: if an old token is reused, revoke the whole chain.

**Injection (A03/A05)**
- EF Core parameterised queries only. No string-concatenated SQL. Any raw SQL must use parameters and be justified in a comment.
- Validate all input server-side (FluentValidation). Encode output. Angular's sanitisation must not be bypassed (`bypassSecurityTrust*` is banned unless reviewed and documented).

**File uploads (high-risk surface)**
- Allow-list: JPEG, PNG, WebP, HEIC (convert to JPEG/WebP server-side). Verify **magic bytes**, not just extension or Content-Type.
- Size limit per file (e.g. 15 MB) and per request. Limit image dimensions (decompression-bomb protection).
- **Re-encode every image** server-side (Magick.NET, hardened: explicit coder, coder allow-list policy, resource limits; see ADR-010), which also **strips EXIF/GPS metadata**. Generate thumbnails.
- Store under random generated keys, outside the web root. Never use the user's filename as a path. Serve through an authorised endpoint or short-lived signed URLs (SAS in Azure), with `Content-Disposition` and `X-Content-Type-Options: nosniff`.
- Admin GLB uploads: validate format and size limits, and serve with a correct content type.
- Leave a hook for malware scanning in production (e.g. Defender for Storage), documented in SECURITY.md.

**Security misconfiguration (A05)**
- Security headers: CSP (strict and nonce-based where possible, allowing what Three.js needs, such as blob: for workers/textures), X-Content-Type-Options, Referrer-Policy, Permissions-Policy, frame-ancestors 'none'.
- CORS: explicit allow-list of origins (web app + Capacitor's `https://localhost` / `capacitor://localhost`), never `*` with credentials.
- Production error responses use ProblemDetails with no stack traces. Swagger/Scalar only in Development.

**Vulnerable components (A06)**
- Dependabot/Renovate config. CI runs `dotnet list package --vulnerable` and `npm audit` (fail on high/critical).

**Authentication (A07)**
- Lockout, rate limiting (ASP.NET Core rate limiter) on login, register, forgot-password and upload endpoints. Generic auth error messages. Email confirmation required.

**Integrity (A08)**
- Lock files committed, CI builds from lock files, no CDN scripts without SRI (prefer bundling).

**Logging & monitoring (A09)**
- Structured logs for auth events, admin actions, access-denied events and upload rejections. **Never log** passwords, tokens or full personal data.
- **AuditLog table** for all admin actions (activate/deactivate, password reset, catalogue/template changes) and sensitive user actions (password change, account deletion).

**SSRF (A10)**
- The server never fetches user-supplied URLs. If a future feature needs to, it must use an allow-list.

**Privacy (POPIA, South Africa)**
- Treat room photos as **personal information** (the inside of someone's home). Get clear consent at upload (and before photos are analysed for rooms from photos, which the photo notice covers from version 2; ADR-116), write a privacy notice page, and provide account deletion that removes all photos and data from storage (plus a background cleanup job for orphaned blobs).
- Collect only the data the product needs. Show a cookie/storage notice only for what's actually used.

**Secrets**
- `dotnet user-secrets` in dev, environment variables / Azure Key Vault in prod. A `.env.example` / `appsettings.Example.json` holds placeholders only. Add gitleaks (or similar) to CI.

**Mobile**
- Android: `allowBackup=false` (or rules excluding tokens), network security config with cleartext disabled except for the local dev host, release builds minified, no debug logging of tokens.

---

## 8. Quality bar

- **Backend:** unit tests for domain/application logic, plus integration tests using Testcontainers SQL Server for every endpoint, including auth, ownership/IDOR and admin-policy tests. Target ≥ 80% coverage on Application/Domain.
- **Frontend:** unit tests for services, guards and interceptors, and for planner engine logic (geometry, snapping, collision, undo/redo). Component tests for key screens.
- **E2E (web):** Playwright flows for register → create project → add room → place furniture → paint wall → save → reload shows the same scene, plus the admin deactivate/reset flow.
- **Lint/format:** ESLint + Prettier (frontend), `dotnet format` + analyzers with warnings-as-errors on new code (backend).
- **Accessibility:** WCAG 2.2 AA for all non-3D UI (forms, navigation, admin console). Keyboard-operable planner toolbar, visible focus, sufficient contrast.
- **Responsive:** web works well from 360px phones to large desktops. The planner uses a collapsible side panel on small screens.

---

## 9. Phases

Complete in order. Stop for approval after each.

**Phase 0: Plan.** Write `docs/PLAN.md` (architecture, ERD, API list, screen list, phase checklist) and `docs/DECISIONS.md`. Check and pin the latest stable versions. *No app code.*

**Phase 1: Foundations.** Nx workspace, Angular web app, Ionic/Capacitor Android app, .NET solution, docker-compose SQL Server, EF Core with first migration, design-system tokens and base layout, CI pipeline, PowerShell `dev-up.ps1`, README with setup steps. Health check endpoint wired end to end.

**Phase 2: Auth & accounts.** Identity, JWT + refresh rotation, register/confirm/login/logout/forgot/reset/change password, profile, delete account, lockout, rate limiting, secure token storage on web and mobile, route guards, admin seeding. Full auth test suite.

**Phase 3: Admin console.** User list (search/sort/paginate), activate/deactivate, admin password reset (email link + temporary password with forced change), audit log viewer, catalogue item and room template management with secure uploads.

**Phase 4: Projects, rooms & photos.** Project/room CRUD, photo capture (Capacitor Camera) and gallery/file upload on mobile, drag-and-drop upload on web, the full upload security pipeline, photo gallery per room with wall tagging, consent notice.

**Phase 5: Room modelling.** 2D floor-plan editor, templates, dimensions, openings, ceiling height, photo reference panel, optional photo-as-wall-texture, 3D extrusion of the room. `IRoomReconstructionProvider` with the manual implementation.

**Phase 6: Planner.** Furniture catalogue (seeded with open-licence models), placement, move/rotate/resize/duplicate/delete, snapping and collision, wall painting and floor/ceiling finishes, undo/redo, orbit + walkthrough + 2D views, touch gestures, autosave and manual save.

**Phase 7: Designs & export.** Multiple designs per room, duplicate design, compare view, PNG export, house overview listing rooms.

**Phase 8: Hardening & release prep.** Security review against `docs/SECURITY.md` and the OWASP Top 10 with fixes. Performance pass against section 5 targets. Accessibility pass. Signed Android release build instructions. Production configuration guide (Azure App Service + Azure SQL + Blob + Key Vault). Optional admin TOTP 2FA.

**Phase 9: Rooms from photos** (added 2026-12-08). The spike on synthetic and real measured rooms is done (`docs/PHASE9-SPIKE.md`); the owner chose assisted mode (2026-12-10). Then: reconstruction jobs on our own server, room size and photo-to-wall assignment, photo check with advice, furniture, door and window detection with catalogue matching, the photo tutorial (Android and web), guided capture on Android, review, accept into a design and open in 3D. Details in `docs/PLAN.md` §15.

**Phase 10: Owner feedback from first use** (added 2026-12-11). Password guidance that suggests, never requires, capitals, numbers and symbols; about 150 low-poly catalogue items with matching detection labels, and labelled boxes for anything unmatched; right-angled room shapes (L-shapes, recesses, box-outs) in the photo flow. Details in `docs/PLAN.md` §16, ADR-117 to ADR-120.

**Phase 11: Resize rooms, real doors and windows, stricter detection** (added 2026-12-16). Drag a wall or type the room's size in the floor-plan editor and the planner, with furniture keeping its real size; door and window styles with frames, door leaves and see-through glass; stricter door detection, windows measured from the photo and repeated sightings merged; photo crops and tap-to-remove in the review; dimension lines on the plan (ideas from Planner 5D's public pages; section 0 rule 8 still applies). Details in `docs/PLAN.md` §17, ADR-121 to ADR-126.

**Phases 12 to 16: a Planner 5D-style editor, a whole house and outdoors** (owner's request after watching Planner 5D's editor, 2026-12-16; behaviour only, section 0 rule 8 stands). Phase 12: a tool rail with Search, Build, Furnish, Finishes and My items panels; furniture by room with open-licence photo tiles; favourites and recent items; Build tools (draw interior walls, room shapes, door, window and archway types, columns, fireplaces, partitions, simple forms); select a wall or the room to edit it in 2D and 3D; finished (2026-12-17) with an action ring round the selection, Build in folding groups, and a sky with stars, a moon and a ground grid in every 3D view (ADR-133 to ADR-135). Phase 13: new-project choices (start from scratch, a room wizard that sizes and furnishes a room with our own placement rules on the device, and tracing an uploaded floor-plan image into several rooms whose positions are kept for Phase 14; images only, no PDF; ADR-136 to ADR-139), built on the web and Android and approved (2026-12-18; as built in PLAN §19.7). Phase 14: a whole house (floors, joined rooms, stairs, roofs), including adding and changing rooms without leaving 3D; the owner chose one house editor for building and furnishing, and design versions for the whole house (2026-12-18; PLAN §20, ADR-140 to ADR-145), built on the web and Android and approved (2026-12-18; as built in PLAN §20.11). Phase 15: outdoors (plot, paths, lawns, fences, trees, pools); the owner chose the plot and its ground shared by every version and the garden per version, flat ground by default with slopes (hills, mountains, rocky ground) chosen when the house is made, houses only, and the plot typed, dragged or traced (2026-12-18; PLAN §21, ADR-146 to ADR-151), design approved the same day, built on the web and Android and approved (2026-12-19; as built in PLAN §21.13). Phase 16: automatic floor-plan recognition from an image; the spike (`docs/PHASE16-SPIKE.md`, 2026-12-19) found rooms reliably on clean drawings once the scale is known but not on rendered or historic plans, so **Find rooms** in the tracer adds rooms, doors and windows as suggestions the user keeps, edits or deletes, read on our own server with a classical recognizer and covered by photo notice 4 (PLAN §22, ADR-152 to ADR-156); built on the web and Android and waiting for approval (as built in PLAN §22.8). After using it, the owner asked for picture tiles in every panel, a widening panel, one toolbar with menus instead of the floors bar, and a way to remove doors and windows (2026-12-24; PLAN §23, ADR-157). After more use, stairs find their own floor, room and place, a room's own walls can be removed and put back, removing the wall between two rooms makes them one, and dragged furniture stays under the pointer (2026-12-25; PLAN §26, ADR-162 to ADR-165). The same day: the room wizard's preview turns, walls can be drawn inside rooms in the house editor, and existing projects open straight in the editor, with the room page only a step of creating a project (PLAN §24, ADR-158, ADR-159); and the path became a bar joined to the header, and the web app signs out after 10 minutes without activity (PLAN §25, ADR-160, ADR-161). Then: deleting a project is for good, stairs go in any room and bring a landing, and a project is exported as PDF, Word or images with plans to scale (PLAN §27, ADR-166 to ADR-168). Details in `docs/PLAN.md` §18 onwards, ADR-127 onwards.

**Phase 17: Rooms from video** (the owner's choice, 2026-12-16; moved after the Planner 5D-style phases the same day). Not designed yet; planned with a spike.

**Future (document only, don't build):** ARCore measurement, an automatic floor plan from photos (metric depth, PHASE9-SPIKE.md), iOS build, sharing designs with clients (view-only links), Google sign-in, role management UI, furniture shopping links.

---

## 10. Design & UX direction

**Feel:** clean, calm, editorial and minimal, like a premium interiors studio. The references are minimal multipurpose and furniture-retail themes (e.g. *Roneous*, *Arredo*, *Miini*), used as inspiration only. The user's rooms and designs are the hero, and the UI steps back.

**Visual language**
- **Generous white space**, a strong grid, big imagery (project thumbnails and renders), very little visual noise.
- **Colour:** warm off-white background (≈ `#FAF8F5`), near-black text (≈ `#1E1E1E`), soft warm greys for surfaces and borders, and **one muted accent** (e.g. sage green ≈ `#7A8F7B` or terracotta ≈ `#C46F4E`; pick one and make it a token). Use colour sparingly so that paint colours in the planner stand out.
- **Typography:** an elegant serif or high-contrast display face for headings (e.g. *Fraunces* or *Playfair Display*) paired with a clean sans for UI and body (e.g. *Inter*). Self-host the fonts (OFL licence). Large, confident headings with relaxed line heights.
- **Shape and depth:** soft radii (8–12px), subtle shadows, thin 1px borders, plenty of padding.
- **Motion:** subtle and quick (150–250ms ease-out) for panels, cards and route transitions. Respect `prefers-reduced-motion`.
- **Icons:** one consistent open-licence set (e.g. Lucide or Phosphor), outlined and thin-stroke.
- **Dark mode:** a nice-to-have, using the same tokens.

**Key screens**
- **Landing page (web):** full-width hero with a striking room render, short value proposition, a "how it works" section in three steps (Capture → Model → Redesign), persona sections (architects, designers, decorators, movers), clean footer.
- **Dashboard:** project cards in a masonry/grid layout with thumbnails, a prominent "New project" button, search.
- **Project / house view:** list of rooms with thumbnails, photos and designs.
- **Planner:** canvas takes most of the screen. Slim top bar (project name, undo/redo, view switcher, save state), collapsible left panel (catalogue / paint / floors), contextual right panel for the selected item. On mobile, use a bottom sheet for the catalogue and tools.
- **Admin console:** quiet, data-dense tables with filters, status badges and confirm dialogs for destructive actions.

Build the design system as **shared tokens and components** in `libs/shared/ui`, used by both web and Ionic (theme Ionic's CSS variables from the same tokens) so the two apps look like one product.

---

## 11. Definition of done (every phase)

- [ ] Builds cleanly. Lint and tests pass locally and in CI.
- [ ] New endpoints have authorisation, validation, ownership checks and integration tests.
- [ ] No secrets in code. No new high/critical dependency vulnerabilities.
- [ ] README / docs updated (setup, run, test commands in PowerShell).
- [ ] `docs/DECISIONS.md` updated with any new decisions.
- [ ] Phase summary given and approval requested before moving on.
