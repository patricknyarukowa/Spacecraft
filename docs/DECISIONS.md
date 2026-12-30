# Architecture Decision Log

Short ADR-style entries. Each records **Context → Decision → Consequences**. Newest decisions are appended at the end. Superseded entries stay in place, marked *Superseded by ADR-nnn*.

Status values: **Accepted** (in force) · **Proposed** (awaiting owner review) · **Superseded**.

Phase 0 entries (ADR-001 to ADR-038) were **Accepted** when the plan was approved on 2026-12-01. Phase 1 entries start at ADR-039.

---

### ADR-001: Keep an ADR log
- **Context:** CLAUDE.md asks for best-practice defaults to be chosen autonomously and recorded.
- **Decision:** Record every non-trivial choice here, one short entry each. When a decision changes something CLAUDE.md describes, update CLAUDE.md in the same commit.
- **Consequences:** The reviewer can audit why something is the way it is without reading code.

### ADR-002: .NET 10 LTS, not .NET 11
- **Context:** .NET 11.0.0 (STS, 18-month support) shipped in November 2026. .NET 10 is the current LTS (patch 10.0.15, SDK 10.0.404). The brief says to prefer LTS.
- **Decision:** Target `net10.0`. Pin the SDK with `global.json` (`10.0.404`, `rollForward: latestPatch`). Pin Microsoft.* packages to 10.0.x even when 11.0.0 exists.
- **Consequences:** Support runs to November 2028. Third-party packages must still support `net10.0`, which all chosen ones do.

### ADR-003: Node.js 26 LTS, npm, exact pins
- **Context:** Node 26 entered Active LTS in October 2026 (26.13.1). Node 24 is in maintenance. Angular 22 supports `^24.15 || >=26`.
- **Decision:** Pin Node 26.13.1 in `.nvmrc` and `engines`. Use npm (bundled, no extra tooling on Windows) with `save-exact=true` and a committed `package-lock.json`. CI runs `npm ci`.
- **Consequences:** The dev machine needs Node 26 installed (it currently has 24.22.1).

### ADR-004: TypeScript 6.0.x, not 7.0
- **Context:** TypeScript 7.0.2 (the native port) is the npm `latest`, but `@angular/compiler-cli@22.3.0` requires `typescript >=6.0 <6.1`.
- **Decision:** Pin TypeScript 6.0.3.
- **Consequences:** Move to TS 7 when Angular supports it (expected with Angular 23).

### ADR-005: Capacitor 8.3.x rather than 9.0.0
- **Context:** Capacitor 9.0.0 was published on 2026-11-30, the day of planning, with no patch releases yet. The Keystore secure-storage plugin we depend on (`@aparajita/capacitor-secure-storage@8.0.1`) is built and tested against Capacitor 8. A major Capacitor bump usually needs plugin, Gradle and AGP alignment.
- **Decision:** Use Capacitor 8.3.7 (latest 8.x) with matching 8.x official plugins. Reassess in Phase 8, or earlier if plugin support for 9 lands.
- **Consequences:** We are one major version behind for a while. Upgrading later is a contained change (`npx cap migrate`).

### ADR-006: Nx for the frontend; .NET solution under `/server`, wrapped by Nx targets
- **Context:** Web and mobile must share libraries. The backend has its own mature tooling.
- **Decision:**
  - The Nx 24 workspace sits at the repo root and holds `apps/*` and `libs/*`.
  - The .NET solution lives at `server/Spacecraft.slnx` (the new XML solution format, default in .NET 10).
  - `server/project.json` exposes `build`, `test`, `lint` and `serve` as `nx:run-commands`, so `nx affected` and `nx run-many` cover the whole repo.
  - We don't use an Nx .NET plugin.
- **Consequences:** Developers can use plain `dotnet` commands or Nx. There is no coupling to a third-party plugin's release cadence.

### ADR-007: Minimal APIs with feature endpoint groups; deny-by-default fallback policy
- **Context:** The brief allows "controllers/endpoints". Minimal APIs are the current ASP.NET Core default, with first-class OpenAPI, endpoint filters, typed results and lower overhead.
- **Decision:**
  - Each feature has a static `MapXxxEndpoints(this IEndpointRouteBuilder)` in its own folder, under `/api/v1/<feature>` route groups.
  - `AuthorizationOptions.FallbackPolicy` requires an authenticated **full-session** user, so every endpoint is protected unless it explicitly calls `.AllowAnonymous()`.
  - The admin group calls `.RequireAuthorization("Admin")`.
  - FluentValidation runs through a generic endpoint filter.
  - An integration test enumerates all endpoints and asserts each one is either anonymous by an explicit allow-list or protected.
- **Consequences:** It is hard to accidentally ship an unprotected endpoint. Developers coming from controllers will need a short orientation, so the README covers it.

### ADR-008: Pragmatic clean architecture without MediatR or AutoMapper
- **Context:** MediatR (v13+) and AutoMapper (v15+) moved to commercial licences in 2025. They also add indirection that makes a security review harder.
- **Decision:**
  - Use four projects (Domain, Application, Infrastructure, Api).
  - Write one handler class per use case and inject it directly into its endpoint. Handlers are registered by an assembly scan in a DI extension method.
  - Map explicitly in code. Handlers return a small in-house `Result<T>`.
  - `IAppDbContext` (exposing `DbSet<T>`) lives in Application, a deliberate pragmatic shortcut instead of repositories.
- **Consequences:** No licence exposure. Control flow can be read top to bottom. Pipeline behaviours such as validation and logging live in endpoint filters instead.

### ADR-009: AwesomeAssertions instead of FluentAssertions
- **Context:** The brief names FluentAssertions. FluentAssertions v8+ requires a paid Xceed licence for commercial use. AwesomeAssertions is the Apache-2.0 community fork with an API-compatible surface.
- **Decision:** Use AwesomeAssertions 9.6.0. CLAUDE.md's testing row is updated accordingly.
- **Consequences:** Same developer experience, no licence risk. Switching back is a namespace change.

### ADR-010: Magick.NET for image processing, hardened
- **Context:** The brief requires decoding JPEG/PNG/WebP/HEIC, stripping metadata and re-encoding. ImageSharp (named as an example) cannot decode HEIC, and v3+ uses the Six Labors Split Licence (commercial above a revenue threshold). SkiaSharp lacks portable HEIC decoding. Magick.NET (Apache-2.0) bundles libheif and supports every required format, plus the perspective distort needed for wall textures.
- **Decision:** Use Magick.NET-Q8-AnyCPU 15.1.1, hardened as follows:
  - The format is set explicitly from our own magic-byte sniff, never auto-detected.
  - A custom `policy.xml` allows only the JPEG/PNG/WEBP/HEIC coders.
  - `ResourceLimits` cap memory, area, width, height and time, and set disk to 0.
  - We ping before decoding to check dimensions.
  - All profiles are stripped, then the image is re-encoded to WebP.
- **Consequences:** ImageMagick has a large CVE history, which we mitigate with the measures above plus Dependabot. Native binaries add about 30 MB to the deployment. HEIC can be turned off through configuration.

### ADR-011: Same-origin web hosting; CORS only for the Android app
- **Context:** The refresh cookie must be `HttpOnly; Secure; SameSite=Strict`, CSRF-protected, with a nonce-based CSP. These are simplest and strongest when the SPA and API share an origin.
- **Decision:**
  - **Production:** ASP.NET Core serves the Angular build from `wwwroot`, using `MapStaticAssets` and an SPA fallback. A middleware injects a per-request CSP nonce into `index.html` through Angular's `ngCspNonce` placeholder.
  - **Development:** the Angular dev server proxies `/api`, `/media` and `/health` to Kestrel.
  - **CORS:** allows only `https://localhost` (Capacitor Android) and `capacitor://localhost` (future iOS), with `AllowCredentials` **off**.
- **Consequences:** One App Service hosts both. A CDN in front (Front Door) can be added later without changing the origin model.

### ADR-012: Our own JWT issuance on ASP.NET Core Identity, not `MapIdentityApi`
- **Context:** `MapIdentityApi` issues opaque, Data-Protection-based bearer tokens and gives no control over refresh rotation chains, reuse detection, device metadata or the forced-password-change flow.
- **Decision:** Use `AddIdentityCore<AppUser>` with roles, `SignInManager` for password checks and lockout, and Identity token providers for email confirmation and reset. Issue our own **JWT access tokens** (HS256, ≥256-bit key from secrets, `kid` for rotation, 10-minute lifetime) and opaque **refresh tokens**.
- **Consequences:** More code to own and test. That code is covered by the auth test suite and documented in SECURITY.md.

### ADR-013: Refresh tokens: hashed, rotated, family reuse detection, no grace window
- **Context:** The brief requires rotation with reuse detection.
- **Decision:**
  - Tokens are 32 random bytes, and only their SHA-256 is stored. A plain hash suffices because the entropy is high.
  - Each use rotates the token: the old one is marked revoked and points to its successor.
  - Presenting a revoked or rotated token revokes the **whole family**, writes an audit entry and logs `RefreshReuseDetected`.
  - Expiry is sliding at 14 days (Android; the web's is 15 minutes since ADR-160), with a 30-day absolute cap per family.
  - There is **no reuse grace window**. Instead, the web client serialises refreshes across tabs with the Web Locks API.
- **Consequences:** Maximum detection strength. A dropped response after a successful rotation logs that one device out, which is an accepted trade-off.

### ADR-014: CSRF protection on cookie-authenticated endpoints via ASP.NET Core Antiforgery + Angular XSRF
- **Context:** Only `/auth/refresh` and `/auth/logout` accept an ambient credential (the cookie). Bearer-authenticated endpoints are not CSRF-prone.
- **Decision:** `GET /auth/csrf` issues the antiforgery cookie and a JS-readable `XSRF-TOKEN` cookie. Angular's built-in `withXsrfConfiguration` sends `X-XSRF-TOKEN`, and the server validates it whenever the refresh token came from a cookie. Defence in depth: `SameSite=Strict`, cookie `Path=/api/v1/auth`, and an Origin header check against the app origin.
- **Consequences:** Uses framework-maintained primitives rather than a hand-rolled scheme. Mobile, which sends the token in the body, is unaffected.

### ADR-015: Near-immediate access-token revocation through a security-stamp claim
- **Context:** Deactivating a user or changing a password must take effect "immediately", but JWTs are stateless for their 10-minute life.
- **Decision:** Access tokens carry `sstamp`, a hash of Identity's SecurityStamp. `JwtBearerEvents.OnTokenValidated` compares it with the user's current stamp and status through `IMemoryCache` with a 30-second TTL, evicted locally on change. Deactivation, password change and reset all rotate the stamp and revoke refresh families.
- **Consequences:** Worst-case revocation is about 30 s across instances and instant on the same instance. Cost is one cached lookup per request.

### ADR-016: Guid v7 primary keys
- **Context:** The brief requires GUIDs as public IDs. Random v4 GUIDs fragment clustered indexes.
- **Decision:** Every entity key is `Guid.CreateVersion7()`, generated in the application, so one key serves as both the internal and public identifier.
- **Consequences:** IDs are unguessable (74 random bits) and insert in near order. They reveal creation time to the millisecond, which is acceptable for this domain.

### ADR-017: Ownership via denormalised `OwnerId`, EF Core named query filters, and 404 on foreign resources
- **Context:** IDOR is the primary horizontal risk.
- **Decision:**
  - Every user-owned entity stores `OwnerId`, copied from its parent on create and never bound from input.
  - EF Core 10 named filters, `Owner` and `SoftDelete`, apply automatically, so admin and job code must opt out explicitly, and visibly, with `IgnoreQueryFilters(["Owner"])`.
  - Requests for resources the caller doesn't own return 404.
  - An IDOR test matrix covers every owned endpoint.
- **Consequences:** Defence in depth: a handler that forgets a check still can't read foreign rows. Filters also make the indexes simple, since every owned table has an `OwnerId` index.

### ADR-018: Geometry and scenes as versioned JSON in integer millimetres
- **Context:** Room geometry and scenes are documents edited as a whole, read by the client and versioned for migration.
- **Decision:**
  - `Room.GeometryJson` holds `RoomGeometry` v1 and `Design.SceneJson` holds `SceneDocument` v1. Both carry `schemaVersion`, are size-capped and are validated server-side.
  - All lengths are integer millimetres, and the floor polygon describes the **interior face** of the walls, matching what users measure.
  - Three.js uses metres internally and converts at the boundary.
  - Ceiling height lives in the geometry JSON as the single source of truth.
  - A shared JSON fixture set is tested by both the C# and TS implementations.
- **Consequences:** No floating-point drift in saved data. Migration means "load → migrate vN→vN+1 → validate". SQL can't query inside scenes, which no MVP feature needs.

### ADR-019: File access via short-lived signed URLs; catalogue assets are public and immutable
- **Context:** `<img>` tags and Three.js loaders can't attach a bearer token held in memory. Photos are personal information.
- **Decision:**
  - The metadata endpoint, after its ownership check, returns 5-minute read URLs. Locally these are HMAC-SHA256-signed `/media/{key}?v=&exp=&sig=` URLs, checked with a constant-time compare. On Azure they are user-delegation SAS URLs with read-only access and pinned `Content-Type` and `Content-Disposition`.
  - Catalogue models and thumbnails, which are open-licensed and contain no personal data, are stored under content-hashed keys and served publicly with `Cache-Control: immutable`.
- **Consequences:** Same code path for dev and prod. A leaked photo URL is useful for 5 minutes at most.

### ADR-020: Synchronous upload processing, one file per request, WebP output
- **Context:** Upload volumes in the MVP are modest, and asynchronous pipelines add queues and status polling.
- **Decision:**
  - Process each photo inside its request, within Magick resource limits and a concurrency limiter (`SemaphoreSlim`, size equal to the CPU count).
  - The client sends one file per request, three in parallel.
  - Output a main image (WebP, 4096 px long edge) and a thumbnail (WebP, 480 px).
- **Consequences:** Simple and immediately consistent. Moving to a quarantine container with an async worker later (for Defender scanning) is isolated behind `IMalwareScanner` and the upload handler.

### ADR-021: Background jobs with `BackgroundService` and SQL app locks; a storage-deletion outbox
- **Context:** POPIA erasure must still complete if blob storage is briefly unavailable, and jobs must not run twice when the app is scaled out.
- **Decision:** Use hosted `BackgroundService` workers with `PeriodicTimer`. Each run takes `sp_getapplock` (raw SQL, parameterised and commented). Blob deletions are written to a `StorageDeletion` outbox table in the same transaction as the DB delete, then drained with retry. We don't use Hangfire or Quartz.
- **Consequences:** Few dependencies. No job dashboard, so job outcomes are logged and the health check reports outbox backlog.

### ADR-022: URL-prefix API versioning (`/api/v1`)
- **Context:** Installed Android apps lag behind server deploys.
- **Decision:** Use a route-group prefix `/api/v1`, without the Asp.Versioning package. Breaking changes go to `/api/v2`, which runs alongside v1 during a deprecation window.
- **Consequences:** Cheap now, with an upgrade path later.

### ADR-023: Generated TypeScript API types from OpenAPI
- **Context:** DTOs must stay in sync between C# and TS.
- **Decision:** Generate the OpenAPI document at build time with `Microsoft.Extensions.ApiDescription.Server`. `openapi-typescript` turns it into `libs/shared/models/src/api.generated.ts`, types only with no runtime. The output is committed, and CI regenerates it and fails on diff. Angular services stay hand-written thin wrappers.
- **Consequences:** Type drift fails the build, and the generator adds no runtime dependency.

### ADR-024: Shared headless state, per-app views; admin console is web-only
- **Context:** Ionic components look native on Android, while the web app needs an editorial custom look. Sharing visual components across both compromises each.
- **Decision:**
  - Share `models`, `data-access`, headless `*/state` SignalStores, the planner engine and the planner and floor-plan features, which are built with plain Angular and shared/ui and work inside an Ionic page.
  - Auth, dashboard and room screens get separate thin views per app.
  - The admin console is web-only.
- **Consequences:** Some view duplication (auth, project lists). Each app feels right on its platform, and the expensive parts (planner, state) are written once.

### ADR-025: Styling: CSS-custom-property tokens, SCSS, Angular CDK; sage accent; Fraunces + Inter; Lucide
- **Context:** The brief asks for a premium editorial look, one accent token, and self-hosted OFL fonts.
- **Decision:**
  - Tokens are semantic CSS custom properties in `libs/shared/ui`, also mapped onto Ionic variables.
  - Component styles are SCSS. The Angular CDK provides accessible primitives. No Angular Material, no Tailwind.
  - The accent is **sage `#7A8F7B`**, chosen over terracotta because it competes less with warm paint colours. At about 3.3:1 on the background it is used for non-text only, with **`#4F6250`** for buttons, links and focus (≥ 6:1).
  - Fonts are Fraunces Variable and Inter Variable through `@fontsource-variable`, bundled with no CDN.
  - Icons are Lucide (ISC) via `@lucide/angular` (the legacy `lucide-angular` caps at Angular 21).
- **Consequences:** The design system stays small and fully owned. Dark mode becomes a token override.

### ADR-026: Signals and `@ngrx/signals`; zoneless; a command-pattern planner document
- **Context:** Angular 22 defaults to zoneless and signals. The planner needs undo and redo, plus synchronised 2D and 3D views.
- **Decision:**
  - Feature state uses `@ngrx/signals` SignalStores.
  - The planner keeps an immutable `SceneDocument` changed only through `Command`s on a `CommandStack` with merge support. The 3D and SVG views reconcile from the document by id.
  - Both apps run zoneless. If Ionic 9 has problems, the mobile app alone falls back to zone-based change detection.
- **Consequences:** Undo and redo cover everything, and the engine logic is testable without a browser.

### ADR-027: SVG for all 2D, Three.js render-on-demand for 3D, and walls built without CSG
- **Context:** 2D editing needs crisp dimension labels and simple hit-testing. Mobile needs to conserve battery.
- **Decision:**
  - The floor-plan editor and the planner's plan view are SVG.
  - Three.js renders only when something changes, except in walkthrough.
  - Each wall is a 2D shape with its openings as holes, extruded by the wall thickness, so no CSG library is needed.
  - Compare mode uses one renderer with two scissor viewports.
- **Consequences:** Fewer dependencies. Curved walls are out of scope for v1.

### ADR-028: Email via MailKit + Mailpit in dev, Azure Communication Services in prod
- **Decision:** `IEmailSender` has two implementations: `SmtpEmailSender` (MailKit, pointing at the Mailpit container in dev, whose API is also used by E2E tests) and `AcsEmailSender` (Azure Communication Services Email). Templates are plain HTML plus text, with no secrets in them, only links to time-limited, single-use tokens.
- **Consequences:** Stays Azure-native. Real email can be exercised locally through the Mailpit UI.

### ADR-029: Migrations: auto-apply in dev only; EF migration bundles in prod
- **Decision:** In Development, `dev-up.ps1` and the API apply pending migrations at startup. In Production, CI builds an `efbundle` artefact and the deploy pipeline runs it with a dedicated migration identity. The app never migrates itself in prod.
- **Consequences:** The production app's database identity needs only data permissions, not DDL.

### ADR-030: Data Protection keys in Blob, wrapped by Key Vault (prod)
- **Context:** Antiforgery and Identity tokens use Data Protection, and keys must be shared across instances and survive restarts.
- **Decision:** In prod, call `PersistKeysToAzureBlobStorage` + `ProtectKeysWithAzureKeyVault` through managed identity. In dev, use the default local key ring.
- **Consequences:** Scale-out works, and keys stay encrypted at rest.
- **Update (Phase 8):** The re-audit found this wasn't wired up: production would have used the host's local key folder, unencrypted and per slot. Now `DataProtection:KeyBlobUri` and `DataProtection:KeyVaultKeyId` configure it, and start-up fails if they are missing whenever Azure storage is used through managed identity (`DataProtectionSettingsValidator`). Azurite setups (development, tests) keep the local ring.

### ADR-031: Breached-password check through the HIBP range API, with a bundled fallback
- **Context:** The brief requires checking against a breached-password list.
- **Decision:**
  - A custom `IPasswordValidator` SHA-1-hashes the candidate and sends only the 5-character prefix to `api.pwnedpasswords.com/range/{prefix}` with `Add-Padding: true`, a 2-second timeout and a typed `HttpClient` fixed to that host.
  - If the call fails, it falls back to a bundled breached list (SecLists, 12+ character entries; see ADR-056). It fails open only after that check.
  - This is a fixed, allow-listed outbound host, so it stays within the A10 SSRF rule.
- **Consequences:** The password never leaves the server, and only an anonymised prefix does.

### ADR-032: Test stack: xUnit v3, Testcontainers, Respawn, Vitest, Playwright
- **Decision:**
  - The API integration tests share one SQL Server 2025 container per test assembly (Testcontainers xUnit v3 fixture) and reset with Respawn between tests.
  - Frontend unit and component tests use Vitest through Angular's `@angular/build:unit-test`.
  - E2E uses Playwright via `@nx/playwright`.
  - Coverage comes from coverlet, gated at ≥ 80 % for Domain + Application.
- **Consequences:** Real SQL Server behaviour (filters, rowversion, cascades) is tested, not an in-memory fake. Docker is required to run the integration tests.

### ADR-033: Central Package Management, lock files and NuGetAudit
- **Decision:** `Directory.Packages.props` holds exact versions, and `RestorePackagesWithLockFile=true`. CI restores with `--locked-mode`. `NuGetAudit` is on with `NuGetAuditMode=all`, and warnings at moderate or above fail the build. CI also runs `dotnet list package --vulnerable --include-transitive`.
- **Consequences:** Builds are reproducible, and vulnerable dependencies block the build.

### ADR-034: Photo wall textures through 4-corner perspective rectification on the server
- **Context:** A plain rectangular crop of a photo taken at an angle looks skewed when applied to a wall.
- **Decision:** The user marks the wall's 4 corners on a stored photo. The server applies Magick.NET `Distort(Perspective)` to produce a rectified texture (2048 px long-edge cap) saved as a `WallTexture`. The input is the already re-encoded stored image, never new user bytes.
- **Consequences:** A noticeably more convincing "current state" model. A rectangle crop is just the degenerate case.

### ADR-035: Paint palettes and floor materials ship as static frontend assets
- **Decision:** Curated palettes (JSON) and floor PBR material sets (KTX2 textures from ambientCG and Poly Haven, CC0) are bundled with the planner chunk and referenced by allow-listed ids in `SceneDocument`. They are not stored in the database or admin-managed in the MVP.
- **Consequences:** Less admin scope. Adding a material requires a release. Admin-managed materials are a possible future item.

### ADR-036: The admin temporary password is never echoed
- **Decision:** The admin enters a temporary password or generates one in the browser (`crypto.getRandomValues`). The server validates it against the full policy, including the breach check, stores only the hash, sets `MustChangePassword`, rotates the security stamp and revokes all sessions. The password never appears in any response, log or audit detail.
- **Consequences:** The admin must pass the password to the user out of band. The UI says so, and recommends Option A (the reset email) as the default.

### ADR-037: Photo consent recorded per user per notice version
- **Context:** POPIA treats room photos as personal information, so consent must be clear and provable.
- **Decision:** `User.PhotoConsentVersion` and `PhotoConsentAt` are set by `POST /account/photo-consent`. The upload endpoint rejects users whose consent version is older than the current privacy-notice version. The UI shows the notice before the first upload and again after any version bump.
- **Consequences:** No per-photo consent noise. Consent is auditable and can be re-requested when the notice changes.

### ADR-038: Escalating account lockout
- **Context:** The brief asks for lockout "with backoff". Identity's lockout is a fixed duration.
- **Decision:** Identity locks after 5 failures. `User.ConsecutiveLockouts` doubles the next lockout duration (15 min → 30 → 60…, capped at 24 h) and resets on successful login. Combined with per-IP and per-email rate limits.
- **Consequences:** Online guessing becomes impractical. The rate limits and the 24-hour cap keep the lockout-DoS risk bounded.

---

## Phase 1

### ADR-039: Vitest 4.1.x; Angular's runner for apps, Analog for libraries
- **Context:** Vitest 5.1.2 is current, but Nx 24.1's Vitest plugin and library generator only support Vitest ≤ 4. Angular's `@angular/build:unit-test` builder needs a buildable or publishable library, and making every library buildable (ng-packagr) adds build complexity for no benefit.
- **Decision:** Pin Vitest 4.1.12. Apps use `@angular/build:unit-test` (the Angular default). Non-buildable Angular libraries use `@analogjs/vitest-angular` 3.0.1 through `@nx/vitest`. Pure TypeScript libraries use plain Vitest in a Node environment. This refines ADR-032.
- **Consequences:** Two Angular test setups, both on Vitest and both run by `nx test`. Move to Vitest 5 when Nx supports it.

### ADR-040: Microsoft Testing Platform runner for .NET tests
- **Context:** xUnit v3 (4.x) runs on Microsoft.Testing.Platform (MTP). On the .NET 10 SDK, `dotnet test` refuses the VSTest bridge unless the repo opts in.
- **Decision:** Opt in through the repo-root `global.json` (`"test": { "runner": "Microsoft.Testing.Platform" }`). Drop `Microsoft.NET.Test.Sdk`, `xunit.runner.visualstudio` and coverlet. Use `Microsoft.Testing.Extensions.CodeCoverage` (Cobertura output) and `TrxReport`. `scripts/check-coverage.ps1` merges the per-project reports and enforces ≥ 80 % on Domain + Application.
- **Consequences:** The command line changes to `dotnet test --solution server/Spacecraft.slnx -- <MTP options>` (for example `--filter-not-class`, `--coverage`). Visual Studio and VS Code support MTP natively.

### ADR-041: `TimeProvider` instead of a custom clock abstraction
- **Decision:** Use the built-in `System.TimeProvider` (registered as `TimeProvider.System`; tests use `FakeTimeProvider`) instead of the `IClock` interface named in PLAN.md.
- **Consequences:** One less custom abstraction. Framework types such as rate limiters and the Identity token providers take the same `TimeProvider`.

### ADR-042: CSP specifics: nonce without `'strict-dynamic'`, `base-uri 'self'`, production-like E2E
- **Context:** PLAN §4.8 sketched `'strict-dynamic'` and `base-uri 'none'`. Running the real build in a browser showed that Angular's `<base href="/">` violates `base-uri 'none'`. `'strict-dynamic'` would make browsers ignore `'self'`, which every bundled script relies on.
- **Decision:**
  - `script-src 'self' 'nonce-…' 'wasm-unsafe-eval'` and `style-src 'self' 'nonce-…'`, with `base-uri 'self'` for documents. Non-HTML responses get `default-src 'none'`.
  - The Angular dev server sends no CSP. CSP is verified by E2E against the API-hosted production build over HTTPS (HTTPS is required because of `upgrade-insecure-requests`), and the E2E fixture fails on any `securitypolicyviolation` event.
  - The Android WebView CSP is a meta tag with `style-src 'unsafe-inline'`, which Ionic's web components require.
- **Consequences:** Strict policy with no `'unsafe-inline'` or `'unsafe-eval'` on the web. Any regression is caught in a real browser, not only by header assertions.

### ADR-043: Ionic 9 standalone APIs from the package root; zoneless in both apps
- **Context:** Ionic 9 removed the `@ionic/angular/standalone` entry point. Standalone components, `provideIonicAngular` and `IonicRouteStrategy` are exported from `@ionic/angular` itself.
- **Decision:** Import from `@ionic/angular`. The mobile app runs zoneless like the web app; it builds, unit tests pass and the Android debug APK assembles. Behaviour on a device or emulator still has to be checked (Phase 2 adds the first interactive Ionic screens). The zone fallback from ADR-026 remains available.

### ADR-044: Local development secrets handling
- **Decision:**
  - `scripts/dev-up.ps1` generates a random SQL Server SA password into the git-ignored `.env`, used by docker-compose.
  - The connection string and a 256-bit JWT key go into `dotnet user-secrets`. Values are written through stdin (a short-lived temp file, because Windows PowerShell 5.1 adds a BOM when piping).
  - `dotnet ef database update/drop` receives the connection string through the `ConnectionStrings__Default` environment variable, read by the design-time factory.
  - Secrets therefore never appear as process arguments.
  - SQL Server listens on `127.0.0.1:14333` only.
- **Consequences:** Running `dev-up.ps1` on a fresh clone is the only setup step, and nothing secret is ever committed.

### ADR-045: Provisional Android application id
- **Decision:** Use `dev.spacecraft.app` as the Capacitor `appId` and Android `applicationId` for now. It **must be finalised before the first Play Store upload** (Phase 8), because it can't change afterwards.

### ADR-046: Unknown server routes return 401 to anonymous callers
- **Context:** If unknown routes return 404 while protected ones return 401, an anonymous caller can map the API surface.
- **Decision:** Requests under `/api`, `/health`, `/media`, `/openapi` and `/scalar` never fall back to the SPA. Anonymous callers get 401 for any unmatched route, the same as for existing protected routes. Authenticated callers get 404.

### ADR-047: Isolated openapi-typescript toolchain
- **Context:** openapi-typescript 7.13 requires TypeScript 5 as a peer, and the workspace uses TypeScript 6 (ADR-004).
- **Decision:** It lives in `tools/openapi` with its own `package.json` and lock file (openapi-typescript 7.13.0 + TypeScript 5.9.3). `scripts/gen-api-types.ps1` installs it with `npm ci` and runs it. CI audits it separately. This refines ADR-023.

### ADR-048: Updated pins at the start of Phase 1
- Node.js **26.14.0** LTS (released after Phase 0; supersedes 26.13.1 in ADR-003). `@lucide/angular` 1.85.0. Vitest 4.1.12 (ADR-039). Every other Phase 0 pin was unchanged on 2026-12-01.

### ADR-049: Email-link tokens travel in the URL fragment
- **Context:** Confirmation and reset links carry single-use tokens. Query strings end up in server, proxy and analytics logs, browser history sync and `Referer` headers.
- **Decision:** Links are `/auth/confirm#uid=…&token=…` and `/auth/reset#email=…&token=…`. Browsers never send the fragment to any server. The page reads it once (`takeLinkFragment`) and removes it from the address bar and history with `history.replaceState` after the router commits the navigation, then POSTs the token to the API.
- **Consequences:** Tokens never reach our logs, and a screenshot of the address bar after load holds no secret. The pages need JavaScript, which the SPA needs anyway.

### ADR-050: Identity use cases live in Infrastructure, on UserManager without SignInManager
- **Context:** The auth use cases are mostly orchestration over ASP.NET Core Identity. SignInManager is built around cookie sign-in, which we don't use.
- **Decision:** `AuthService` and `AccountService` in Infrastructure implement Application interfaces (`IAuthService`, `IAccountService`) using `UserManager` directly: password checks, lockout and tokens. Domain holds the pure rules (lockout escalation, refresh-token lifetimes), and Application holds DTOs, validators and `Result`/`AppError`.
- **Consequences:** No leaky Identity abstraction in Application. The pure rules have 100% unit coverage, and the orchestration is covered by integration tests against real SQL Server.

### ADR-051: Emails are sent by a background dispatcher
- **Context:** Sending SMTP inside "forgot password" or "register" makes a real account measurably slower to answer than an unknown address, which leaks who has an account.
- **Decision:** `IEmailSender` writes to a bounded in-memory channel (`EmailOutbox`, 1,000 messages). A hosted service sends with retry and backoff. Endpoints for known and unknown addresses do the same work before answering 202 with the same message.
- **Consequences:** Messages still queued at shutdown are lost, and users can request a new link. A durable outbox is a Phase 8 option if delivery guarantees matter.

### ADR-052: Refresh tokens are bound to their channel and rotated with a conditional update
- **Context:** Web refresh tokens live in an HttpOnly cookie, and mobile ones are sent in the body. A token stolen from one channel shouldn't work through the other. Two concurrent refreshes with the same token must not both succeed.
- **Decision:** Each token records the client type it was issued to. Web tokens are accepted only from the CSRF-checked cookie, and mobile tokens only from the body. Rotation marks the presented token with `ExecuteUpdate … WHERE RevokedAt IS NULL`, so exactly one of two racing requests wins. The loser is treated as reuse, and the family is revoked (ADR-013, no grace window).
- **Consequences:** Two browser tabs refreshing at once would trip reuse detection, so the web client serialises refreshes across tabs with the Web Locks API (`navigator.locks`).

### ADR-053: A readable session-hint cookie instead of web storage
- **Context:** The web client must know at start-up whether a refresh is worth attempting, because an anonymous visitor shouldn't trigger a 401 on every page load. The refresh cookie is HttpOnly, and `localStorage` is banned by lint (CLAUDE.md §7).
- **Decision:** The API sets `__Secure-sc_session=1` (Secure, SameSite=Strict, Path=/, same expiry as the refresh cookie, no secret) alongside `__Secure-sc_rt` and clears both together.
- **Consequences:** Nothing auth-related is in web storage (the E2E test asserts this). The hint can be wrong, for example when the server revokes the session, and the only cost is one failed refresh.

### ADR-054: Refresh and logout read an optional body by hand
- **Context:** Mobile sends `{ refreshToken }`, and web sends no body. Declaring `[FromBody]` or `.Accepts()`, even as optional, adds a content-type route constraint, so a body-less web POST missed the endpoint and fell through to the fallback (401/404).
- **Decision:** These two endpoints read the JSON body themselves (`ReadOptionalBodyAsync`, size-limited) and document it in OpenAPI through an operation transformer (`WithOptionalJsonBody<T>()`).
- **Consequences:** The generated TypeScript client still has the request type. The pattern is limited to these two endpoints.

### ADR-055: Strict JSON number handling
- **Decision:** `JsonNumberHandling.Strict` in the API's JSON options. Numbers are never read from or written as strings.
- **Consequences:** The OpenAPI schemas and generated TypeScript types say `number` rather than `number | string`, and `"12"` for a numeric field is a validation error.

### ADR-056: Bundled breached-password list from SecLists
- **Context:** ADR-031 needs an offline fallback when the HIBP range API is unreachable.
- **Decision:** A gzip resource built from SecLists' top-1M common passwords (MIT), filtered to entries of 12+ characters (the minimum length makes shorter entries irrelevant): 31,094 lines, about 29,900 after case-insensitive de-duplication. It is checked case-insensitively. This replaces the "top-100k" wording in ADR-031. Recorded in ASSETS.md.

### ADR-057: Rate limiter after authentication; isolated E2E environment
- **Decision:**
  - `UseRateLimiter()` runs after `UseAuthentication()`, so per-user partitions (account deletion, authenticated traffic) see the user. Anonymous partitions key on the IP address and, for login and email actions, also on the normalised email.
  - Web E2E runs the API on its own port (7190) and database (`SpacecraftE2E`, dropped and re-created on every local run), with a seeded throwaway admin and raised rate limits passed through the environment. It reads confirmation and reset emails from Mailpit's API and calls the real HIBP API. CI runs Mailpit as a container.
- **Consequences:** E2E never touches dev data, and the dev API and E2E API can run side by side.

### ADR-058: Capacitor 8.6.3 and a tar override
- **Context:** `npm audit` reported GHSA-rvm3-566m-v7fv (critical, Capacitor Android 8.3.5 to 8.4.2: remote content loadable at the app origin through the internal proxy path) and a set of `tar` ≤ 8.0.1 extraction advisories (high) through `@capacitor/cli`.
- **Decision:** Pin `@capacitor/core`, `cli` and `android` to 8.6.3. Add an npm `overrides` entry pinning the CLI's `tar` to 8.2.3 (8.0.5 until 2026-12-30, when new advisories covered 8.2.0 and older). The CLI only calls `tar.extract`, which 8.x still exports for CommonJS (checked before applying). Supersedes the Capacitor pin in ADR-003/048.
- **Consequences:** `npm audit` reports 0 vulnerabilities. Remove the override once the CLI depends on a fixed tar.

### ADR-059: Mobile auth scope and bundle hygiene
- **Decision:**
  - The Android app has sign-in, registration (with in-place "check your email" and resend), forgot password, change password (forced and normal) and account screens. Email links (confirm, reset) open the web app, because links can't be routed into the app until App Links and the final application id exist (ADR-045, Phase 8).
  - The refresh token is stored with `@aparajita/capacitor-secure-storage` 8.0.1 (Android Keystore). Off-device, for example in `nx serve mobile`, the adapter keeps tokens in memory, because the plugin's web fallback uses `localStorage`.
  - Eagerly loaded mobile code imports Ionic through per-component entry points (`@ionic/angular/ion-app`, `/provide`, and so on). The `@ionic/angular` barrel pulled every lazy page's components into `main` (initial bundle 766 kB, now 547 kB).

### ADR-060: No HTTPS redirection in Development
- **Context:** The debug Android build reaches the host at `http://10.0.2.2:5180` (cleartext allowed for that host in debug builds only). `UseHttpsRedirection` redirected every request, and browsers refuse redirected CORS preflights, so the debug app could never reach the API. The Phase 2 mobile smoke test found this.
- **Decision:** `UseHttpsRedirection` and HSTS apply outside Development only. Development CORS also allows `http://localhost:8100` (`nx serve mobile`).
- **Consequences:** Production behaviour is unchanged. App Service also enforces HTTPS-only (Phase 8 guide).

### ADR-061: Parametric room-template editor; 3D preview in Phase 6
- **Context:** Admins need to author room templates in Phase 3, but the full floor-plan editor and the Three.js engine arrive in Phases 5 and 6.
- **Decision:** The admin template editor builds geometry from parameters: a shape (rectangle, L-shape), overall width and depth, an L cut-out, ceiling height, and doors and windows by wall, offset and size. A live 2D SVG plan preview is included. The same shape rules live in `Spacecraft.Domain.Geometry.RoomShapes` (server, authoritative) and `@spacecraft/admin/state` `room-shapes.ts` (client, for instant feedback). A template whose stored geometry is not an exact rebuild of a known shape opens as "custom" and only its metadata can be edited. The four built-in templates are seeded with EF `HasData` and are read-only (duplicate to change them).
- **Consequences:** No 3D preview until Phase 6. The client helpers move to the planner libraries in Phase 5, when the free-form editor replaces the parameter form for custom shapes.

### ADR-062: Storage-deletion outbox in Phase 3; signing-key checks
- **Decision:**
  - Replacing a catalogue model or thumbnail, or a template thumbnail, writes the old key to a `StorageDeletion` outbox row in the same transaction as the database change. A hosted `StorageDeletionWorker` (default interval 30 s, `Storage:DeletionWorkerIntervalSeconds`, 0 disables it) deletes the blobs with retries. This was planned for Phase 4 with account deletion, but Phase 3 already replaces files.
  - Read URLs are produced asynchronously (`IFileStorage.GetReadUrlAsync`), because user-delegation SAS needs a delegation key from Azure.
  - `Storage:MediaSigningKey` must be base64, at least 256 bits and not obviously non-random (the same check as the JWT key). Startup fails otherwise. Build-time OpenAPI generation injects an ephemeral key and disables the worker.
- **Consequences:** A file is never deleted before the database stops pointing at it. A crash between commit and delete leaves an outbox row to retry, never an orphan.

### ADR-063: Public catalogue assets under content-hashed keys, always through `/media`
- **Decision:** Catalogue models and thumbnails and template thumbnails are stored as `catalogue/{id}/model-{sha256 prefix}.glb` and similar. They are always served by `GET /media/{**key}`, on Azure too (no public blob container), with `Cache-Control: public, max-age=31536000, immutable`, an exact content type, `nosniff`, `Content-Disposition: inline` and `Cross-Origin-Resource-Policy: cross-origin` (the Android WebView origin loads them). Private keys (room photos, Phase 4) need an HMAC-signed, expiring URL (locally) or a short-lived read-only SAS (Azure).
- **Consequences:** A new upload gets a new URL, so immutable caching is safe and no CDN purge is needed. One serving path means one place for headers and access rules.

### ADR-064: Antiforgery disabled on bearer-only upload endpoints
- **Context:** ASP.NET Core minimal APIs enforce antiforgery on form-bound endpoints (`IFormFile`) by default.
- **Decision:** Upload endpoints call `DisableAntiforgery()`. They authenticate with the bearer token only. Browsers never attach an `Authorization` header by themselves, so a cross-site form post carries no credential. Antiforgery stays on the cookie-credential endpoints (refresh, logout; ADR-014).
- **Consequences:** If cookie authentication ever reaches these endpoints, antiforgery must come back.

### ADR-065: Enum query filters bound as strings
- **Context:** Minimal API enum binding is case-sensitive and accepts numbers, so `?status=deactivated` failed with 400 and `?status=7` passed binding.
- **Decision:** List filters (`status`, `role`, `category`, and so on) bind as strings and are parsed by `QueryFilters`: ASCII letters only, at most 40 characters, matched to a defined enum name ignoring case. Validators reject anything else with a field error.
- **Consequences:** Filters are forgiving about case and strict about everything else. The OpenAPI document shows them as strings, and the TypeScript client narrows them to the enum's values.

### ADR-066: Atomic sign-in bookkeeping and failure counting
- **Context:** Login updated `LastLoginAt` and reset the failure counters through `UserManager.UpdateAsync`, and counted failures with `AccessFailedAsync`. Both are read-modify-write under Identity's concurrency stamp. The Phase 3 E2E run signed in as one admin from parallel workers and got 500s. The losing update left the user entity dirty in the shared `DbContext`, so the refresh-token insert threw. The same race let five parallel wrong passwords produce no lockout at all.
- **Decision:** Successful sign-in bookkeeping is one `ExecuteUpdate`. A failed password is counted with an atomic SQL increment, and the lockout is applied by a conditional update (`AccessFailedCount >= 5 AND ConsecutiveLockouts = n`), so exactly one racing request locks the account and escalates once. Failure-path writes rotate the concurrency stamp, so a stale `UserManager` update fails instead of undoing a lockout. Regression tests run 8 parallel sign-ins and 5 parallel wrong guesses. Both failed before the fix.
- **Consequences:** Lockout can't be bypassed by parallelism. The limits still come from `LockoutPolicy`.

### ADR-067: SPA build media in `static/`; startup guard against shadowed folders
- **Context:** Angular writes fonts and other referenced media to `media/` by default. Static files are served only when no endpoint matches, and `/media/{**key}` matched first, so every font request returned 403. The Phase 3 E2E console-error check caught it.
- **Decision:** `outputPath.media` is `static`. At startup, `SpaHosting` refuses an SPA root containing a top-level folder named like a reserved server prefix (`api`, `health`, `media`, `openapi`, `scalar`).
- **Consequences:** A future route or build change can't silently hide assets again.

### ADR-068: Admin frontend state and library hygiene
- **Decision:**
  - Admin pages use `@ngrx/signals` 22.0.1 SignalStores in a new `admin-state` library (`type:state`, `scope:admin`). A generic `withPagedList` feature provides query, paging and latest-request-wins loading. Stores are provided per route, so state resets when the admin leaves.
  - Every library has a private `package.json` with `sideEffects` (`false`, or only its stylesheets for `shared-ui`). Without it, esbuild kept unused barrel exports (the new dialog and pagination components) in the initial bundle: 399.28 kB, now 389.05 kB.
  - Confirmations use the native `<dialog>` element through a `ConfirmDialog` component (`ask(): Promise<boolean>`). jsdom lacks `<dialog>`, so unit tests install a small shim from `@spacecraft/shared/util/testing`.
  - Temporary passwords are generated in the browser (`generateTemporaryPassword`, CSPRNG with rejection sampling, about 116 bits), so the server never has to return a password.
- **Consequences:** Phase 4+ feature state follows the same pattern. New libraries need the `package.json` file.

### ADR-069: E2E setup project; request-log levels
- **Decision:**
  - A Playwright `setup` project runs the seeded admin's forced first password change once per run, to a random per-run `E2E_ADMIN_NEW_PASSWORD`. The `desktop` and `mobile` projects depend on it, so parallel workers can all sign in as the admin. Shared account helpers live in `support/accounts.ts`, and test files (a minimal GLB, a real PNG) are built in code.
  - E2E waits on explicit signals (`aria-busy`, headings, success messages) rather than `networkidle`, which the Playwright lint rules ban.
  - Serilog request logging uses `RequestLogLevel`. Error is reserved for exceptions and 5xx responses. Requests the client aborted log at Information.
- **Consequences:** E2E runs need no ordering between spec files. Error-level log alerts mean a server fault.

### ADR-070: Ownership as EF Core named query filters, fed by `ICurrentUser`
- **Context:** CLAUDE.md section 6 needs every user-owned query filtered by owner on the server. One ownership check forgotten in a handler would be an IDOR.
- **Decision:**
  - Projects, rooms and photos carry `OwnerId`. `AppDbContext` adds a named `Owner` query filter (`OwnerId == CurrentUserId`) to each. `CurrentUserId` comes from a scoped `ICurrentUser`, which the API implements from the JWT `sub` claim.
  - With no signed-in user (background jobs, design-time tools) the id is `Guid.Empty`, so filtered queries return nothing (deny by default). Jobs opt out explicitly with `IgnoreQueryFilters`.
  - A second named filter, `SoftDelete`, hides deleted projects. Rooms and photos inherit it through their project. (The "recently deleted" list that turned it off has gone: ADR-166.)
  - Rooms and photos repeat `OwnerId` (denormalised, with no foreign key, because SQL Server allows one cascade path), so the filter needs no join.
  - Another user's ids get 404, never 403, so their existence is never confirmed.
- **Consequences:** Ownership can't be forgotten in a new query. `OwnershipMatrixTests` discovers every route under `/projects`, `/rooms` and `/photos` from the endpoint list and checks that another user gets 404 with no side effects, and that anonymous callers get 401. A new route without a test body fails the test.

### ADR-071: Hierarchical photo storage keys, deleted by prefix
- **Decision:** Photos are stored at `users/{owner}/projects/{project}/rooms/{room}/photos/{photo}/main.webp` (and `thumb.webp`). Deleting a photo, room, project or account queues one prefix deletion in the existing `StorageDeletion` outbox. The keys are built only from GUIDs (`StorageKeys`) and are never derived from user input.
- **Consequences:** Erasure is one outbox row per object, whatever its size. The orphan sweep (ADR-074) catches files whose outbox row never existed, such as from a crash between storing and committing.

### ADR-072: Quotas enforced with SQL Server application locks
- **Context:** The Phase 3 lockout race (ADR-066) showed that count-then-insert checks fail under parallel requests.
- **Decision:** 100 projects per user, 50 rooms per house, 1 room per single-room project and 60 photos per room. Each create runs in a transaction that takes `sp_getapplock` on the parent (`AppLocks`), recounts, then inserts. Photo uploads do the slow image work and storage writes first, and take the lock only for the final recount and insert. Over the limit, the stored files are deleted again and the API returns 409.
- **Consequences:** Limits are exact. The parallel tests (3 or 5 requests racing for the last slot) failed with the lock removed (2 or 3 winners) and pass with it.

### ADR-073: Single-room and house projects; soft delete with a 30-day restore
**Status:** amended by ADR-166: a project is now deleted for good
- **Decision:**
  - A single-room project is created with its room, from an optional template or the default 3 × 4 m rectangle. It can never have a second room. Switching a house with more rooms to single-room is refused (409).
  - Deleting a project is soft. The dashboard offers Undo and a "Recently deleted" view, and `POST /projects/{id}/restore` works for 30 days, subject to the quota. Deleting a room or photo is permanent and immediate, behind a confirmation.
- **Consequences:** A mistaken project delete is recoverable, and the data is still erased within 30 days (POPIA). Restoring after the window returns 404.

### ADR-074: Daily maintenance jobs with a safety stop
- **Decision:** A hosted `MaintenanceWorker` runs four jobs once a day, each under a session-owned application lock (`spacecraft:job:{name}`), so only one instance runs a job at a time:
  - **SoftDeletePurge:** projects deleted more than 30 days ago (since ADR-166, any still marked as deleted) get a prefix deletion queued and are hard-deleted, in batches of 50.
  - **TokenCleanup:** refresh tokens that expired more than 30 days ago are deleted.
  - **AuditRetention:** IP addresses on audit entries older than 12 months are set to null. The entries themselves are kept.
  - **OrphanBlobSweep:** files under `users/`, `catalogue/` and `templates/` that are older than 24 hours and referenced by no row are deleted. The referenced columns are listed in `CheckedColumns`, and a test fails if a new `*Key` column is missing from that list. If more than 1,000 files, or more than half of 20 or more scanned, look orphaned, the job deletes nothing and logs an error, because that pattern points to a bug or a wrong database rather than real orphans.
- **Consequences:** Retention promises in the privacy notice are enforced by code. `Maintenance:IntervalMinutes = 0` turns the worker off (tests, OpenAPI generation).

### ADR-075: Shared failure counter for every password check
- **Context:** While writing Phase 4, a test showed that account deletion counted wrong passwords with the old read-modify-write. Five parallel wrong guesses on `DELETE /account` left the account unlocked, which ADR-066 had fixed only for sign-in.
- **Decision:** The atomic counting moved into `FailedPasswordCounter`, used by sign-in and account deletion (and any future password check).
- **Consequences:** One implementation, one regression test per entry point. Photo consent is now an atomic `ExecuteUpdate` with an audit entry (`User.PhotoConsent.Grant`).

### ADR-076: Frontend projects state shared by web and Android
- **Decision:**
  - A `projects-state` library (`type:state`, `scope:shared`) holds the typed client, three SignalStores (dashboard, project, room photos) and the upload queue.
  - `withPagedList` and `toParams` moved from `admin-state` to `shared/data-access`, because two state libraries now need them and state libraries can't depend on each other.
  - The upload queue pre-checks type (MIME type, or the extension when the browser reports none, which Android does for HEIC), size and the room's remaining slots. It sends at most three files at a time with progress, and supports cancel (which aborts the request) and retry. Files stay out of the store state.
  - Pages fetch fresh signed URLs when an image fails to load, at most every 30 seconds.
  - Route-driven loads run inside `untracked()`, because `load()` reads store signals. A component test caught the room page loading itself twice.
  - `PlanPreview` moved from the admin area to `apps/web/src/app/shared`. Phase 5 moves the geometry helpers it uses from `admin-state` into the planner engine.
- **Consequences:** Web and mobile behave the same, and the store tests cover both.

### ADR-077: Android camera and gallery through `@capacitor/camera` 8.2.7
- **Context:** Capacitor 9.0.0 was released on 2026-11-30, and `@capacitor/camera` 9 requires it. The app is on Capacitor 8.6.3.
- **Decision:**
  - Pin `@capacitor/camera` 8.2.7, the latest version that works with Capacitor 8. Upgrading the whole Capacitor platform to 9 is a separate change (a `chore:` commit with its own Android build and device check), not part of a feature phase.
  - The plugin is used only in `PhotoCapture`. It calls `takePhoto` (the system camera intent) and `chooseFromGallery` (the Android Photo Picker), with nothing saved to the gallery and metadata not requested. Neither needs an Android permission: the merged manifest still lists only `INTERNET`.
  - Picked files are read only through local WebView URLs (`_capacitor_file_`, `_capacitor_content_` or `blob:`).
  - The backported Photo Picker module for older devices is not declared. Those devices fall back to the system document picker.
- **Consequences:** iOS later means changing one file. The Capacitor 9 upgrade is tracked in PLAN.md.

### ADR-078: Consent is asked before any capture or upload
- **Decision:** Before the first photo, web shows a dialog and Android a sheet, both summarising the notice and linking to `/privacy#photos`. Agreeing records consent through `POST /account/photo-consent` with the current notice version (1). No photo is captured or sent before that. If the server still answers `photo_consent_required` (for example after a version bump), the queue marks those uploads and offers the notice, then retries them. On Android, the full notice opens in the system browser.
- **Consequences:** Changing what the photo section of the privacy notice promises means bumping `UserRules.CurrentPhotoNoticeVersion` and `PHOTO_NOTICE_VERSION` together.

### ADR-079: Spec files are type-checked in CI
- **Context:** Vitest (through esbuild) strips TypeScript types without checking them. In Phase 4 a store test passed while its room fixture no longer matched the generated `RoomGeometry` type.
- **Decision:** `scripts/check-spec-types.mjs` runs `tsc --noEmit` on every `tsconfig.spec.json`, and CI runs it after lint, test and build. Two spec configs (`shared-models`, `shared-util`) needed `module: preserve` to type-check their Vitest configs.
- **Consequences:** Test fixtures drift with the API types no longer go unnoticed.

### ADR-080: One geometry rule set, checked against shared fixtures
- **Context:** The editor must explain problems before saving, and the server must refuse the same documents (ADR-018).
- **Decision:**
  - `RoomGeometryValidator` (C#) and `validateGeometry` (TS, `planner-engine`) apply the same rules, in the same order, with the same messages. `fixtures/room-geometry/cases.json` (7 valid, 31 invalid) is read by both test suites: each invalid case pins its first message, each valid case its normalised output.
  - A third opening type, `passage` (an opening with no door: sill 0, no door properties), joins `door` and `window`.
  - Normalising a clockwise outline keeps the first corner first and reverses the rest, so wall *i* still runs from corner *i* to corner *i+1*. Reversing the whole list (the Phase 4 code) produced documents that failed validation when loaded again; it was latent until Phase 5 let users draw clockwise. Both suites now check that every normalised document validates again.
- **Consequences:** A rule change is one fixture edit and two implementations, and CI fails if they drift.

### ADR-081: Saving a plan goes through the reconstruction provider and requires If-Match
- **Decision:**
  - `PUT /api/v1/rooms/{id}/geometry` takes a whole `RoomGeometry` (64 KB body cap). It **requires** `If-Match`: without one it answers 428 `precondition_required` (new `ErrorKind.PreconditionRequired`), and a stale version answers 412. A blind overwrite of a plan someone else saved is never possible.
  - The body goes through `RoomReconstruction`, which dispatches to the first `IRoomReconstructionProvider` that accepts the input. The only provider is `ManualReconstructionProvider`, which validates, normalises and stamps `source` as `manual` v1, whatever the client claimed. Depth and ARCore providers can be added later without touching the endpoint or the editor.
  - Walls missing from the new plan lose their photo tags (`ExecuteUpdate`) and their wall textures (rows deleted, files queued in the deletion outbox) in the same transaction as the save.
  - The editor resolves a 412 by letting the user choose: load the other version, or keep theirs (it fetches the latest version and saves again).
- **Consequences:** Two devices can't silently overwrite each other. Saving can clear photo links, so the editor asks first (ADR-084).

### ADR-082: Wall texture details
- **Decision (refines ADR-034):**
  - One texture per wall: a unique (`RoomId`, `WallId`) index, and a new texture replaces the old one under an application lock, with the old file outboxed.
  - Corners are fractions of the photo in the order top-left, top-right, bottom-right, bottom-left. They must lie inside the photo, turn the same way at every corner (convex, in order) and cover at least 1% of it. The client mirrors these rules for instant feedback.
  - The output keeps the wall's proportions (length / ceiling height), uses the source's resolution and is capped at 2048 px on the long edge. It is a stripped WebP stored under the photo's prefix (`.../photos/{photoId}/walls/{textureId}.webp`), so deleting the photo, room, project or account removes it with everything else, and the orphan sweeper knows the column.
  - The route shares the upload rate limit, because rectification decodes a full photo.
  - Signed `/media` links work cross-origin without credentials (default CORS policy), which the Android app needs to use a texture in WebGL. A test pins this.
  - The `WallTextures.RoomId` foreign key is `NoAction` (photos cascade to textures; a second cascade path from rooms is not allowed by SQL Server). Rooms reach textures through their photos.
- **Consequences:** No new upload surface: the input is always the stored, re-encoded photo.

### ADR-083: Planner libraries and the north-up plan
- **Decision:**
  - `planner-engine` (`@spacecraft/planner/engine`): geometry rules, editing operations, snapping, units, shapes and undo history. Pure TypeScript, no Angular (lint-enforced), imported statically.
  - `planner-three` (`@spacecraft/planner/three`): the Three.js room builder and scene host, imported **dynamically only**. It started as a second entry point of the engine, but Nx treats a project imported dynamically anywhere as lazy-loaded, and then forbids every static import of it. A separate project keeps the rule meaningful. `type:engine` libraries may now depend on each other.
  - `planner-floorplan` (`type:feature`): the plan store, editor, inspector, photo panel, texture picker, 3D preview and the `RoomPlanner` workspace, used by both the web and the Android page.
  - The parametric shape helpers moved from `admin-state` into the engine.
  - Plans are drawn north-up: SVG y is the negated plan y, and Three.js maps plan (x, y) to (x, -y) in metres. The admin template preview flipped with them.
- **Consequences:** The engine is unit-tested in Node. Three.js loads only when a 3D view opens.

### ADR-084: Floor-plan editor interaction
- **Decision:**
  - The SVG editor is controlled: it draws a geometry and emits edits, and the store records them. One drag is one undo step (a merge key per gesture). History holds whole snapshots (a plan is a few kB), capped at 100.
  - Snapping: to a neighbour corner's x or y within 10 screen pixels, then to 15° angles, then to a 50 mm grid.
  - Everything works from the keyboard: corners, walls and openings are focusable buttons with descriptive names; arrows move by 1 cm (Shift: 10 cm), Delete removes; the inspector edits lengths as typed text (metric or imperial, parsed forgivingly). The units choice is not persisted, to avoid adding client storage.
  - A redrawn outline or an applied template gets ids the room never used, so photo tags and textures are cleared on save rather than silently moved to a different wall. Before such a save the editor says how many tags and textures will be cleared and asks.
  - Leaving with unsaved edits asks first: a route guard (`window.confirm`, modal and accessible on web and in the Android WebView) and `beforeunload`.
- **Consequences:** The planner phase can build on the same history and selection model.

### ADR-085: `@lucide/angular` stays out of the initial bundle
- **Context:** The package is a single ES module. esbuild keeps, in the chunk that first imports a module, every export used anywhere in the app, so an eager import (`provideLucideConfig` in `app.config.ts`, icons on the landing page) put every icon of every lazy page into `main`. The web initial bundle had reached 412 kB (over the 400 kB warning budget) by the end of Phase 4, and Phase 5's icons took it to 448 kB.
- **Decision:** Icon defaults are provided on each lazy route tree (`apps/web/src/app/icons.ts`). The landing page's three icons are inlined (Lucide paths, ISC). `scripts/check-initial-bundle.mjs` now also fails if the initial bundle contains Lucide.
- **Consequences:** Initial bundle 338 kB. Icons used by eager code must be inlined.

### ADR-086: The Android app loads the shared class-based primitives
- **Context:** `planner-floorplan` is the first shared feature library rendered inside the Ionic app. It uses `scButton`, `scInput`/`sc-form-field`, the native `<dialog>` and utility classes such as `sc-visually-hidden`, all styled by global partials that only the web app loaded. A phone-sized check of the Android preview showed unstyled buttons and visible "hidden" labels; unit tests can't see global CSS.
- **Decision:** The utility classes moved from `_base.scss` into `_utilities.scss`. `apps/mobile/src/styles.scss` now loads `utilities`, `button`, `form` and `dialog` after the Ionic theme. These partials are class-based (the dialog partial styles only `<dialog>`, which Ionic doesn't use), so they don't collide with Ionic. The element reset in `_base` stays web-only.
- **Consequences:** Shared libraries can use the shared primitives in both apps. Any shared screen gets a phone-sized look in the Android preview before its phase ends.

### ADR-087: A seeded furniture catalogue built from committed, checked sources
- **Context:** The planner needs a catalogue covering every category from day one (CLAUDE.md section 5), with open-licence models only.
- **Decision:**
  - Source: Kenney's Furniture Kit 2.0 (CC0). `scripts/catalogue/build-catalogue.mjs <zip>` checks the archive's SHA-256, extracts it with the system `tar`, converts the kit's flat colours to named PBR materials (`fabric*` materials take the variant colour), sizes each model to real dimensions from `items.mjs` (with overrides where the kit's proportions are unrealistic), renders a 512 px WebP thumbnail in headless Chromium and writes `assets/catalogue/` (GLBs, thumbnails, `manifest.json`). The output is committed, so builds never download anything.
  - 71 items, each with a fixed id (`0193a4f0-0000-7000-8000-c{n}`), so re-seeding is idempotent and references in designs stay valid.
  - `CatalogueSeeder` runs at startup (`Seed:Catalogue:Enabled`, on by default; off for the build-time OpenAPI host and the integration-test factory). Each file goes through the normal upload pipeline (GLB inspection, image re-encode) via `CatalogueService.SeedAsync`, and creation is audited as a seed. An item that already exists is left alone, apart from re-uploading a missing file: an admin's edits win.
  - Every model is recorded in `ASSETS.md`.
- **Consequences:** A fresh database has a complete catalogue at first start (a few seconds). Replacing the kit is a script run plus a review of `ASSETS.md`.

### ADR-088: Compress assets where it pays off
- **Context:** CLAUDE.md section 5 asks for Draco-compressed GLBs and KTX2 textures. The seed models are untextured and 20 kB each on average (1.4 MB for all 71). The floor textures are photographs.
- **Decision:**
  - The seed GLBs ship without Draco: decoding would cost more (a 250 kB WebAssembly decoder and wrapper, plus start-up) than the bytes it saves.
  - Floor textures are WebP (colour 1024 px; normal and roughness 512 px; 1.3 MB for eight floors) rather than KTX2. ETC1S loses fine detail such as wood grain, and UASTC files are several times larger than WebP. Each floor is decoded once and cached.
  - The loaders still handle Draco, meshopt and KTX2 (decoders self-hosted under `/planner/`), so admin uploads that use them work.
- **Consequences:** CLAUDE.md section 5 now says compression is applied where it pays off. Revisit if the catalogue gains textured models.

### ADR-089: Scene document details
- **Decision:**
  - `SceneDocument` v1 (PLAN section 5.3) is validated by the same rules in C# and TypeScript, checked against shared fixtures. The editor adds one client-only rule: positions, sizes and angles are whole numbers.
  - Each item stores its own dimensions, so a design looks the same if the catalogue entry is later edited. Resizing is limited to the entry's `minScale`..`maxScale`.
  - Catalogue items have an `ElevationMm` (mounting height, 0 to 5000) that new items start at, so wall cabinets and mirrors don't land on the floor.
  - Wall finish `kind: "photo"` (the default) shows the wall's rectified photo texture when it has one and its paint colour otherwise, so a new design starts as the room really looks.
  - Designs may keep items an admin has since retired. `GET /designs/{id}` and scene saves return the catalogue entries the scene places, retired ones included, because the public catalogue hides them. Saving validates against those entries too.
- **Consequences:** Retiring furniture never breaks a saved design.

### ADR-090: Recent colours are saved without If-Match
- **Decision:** `PUT /projects/{id}/recent-colours` replaces the project's list (at most 16, upper-case hex) and is last-write-wins. The planner saves it one second after the last paint change.
- **Consequences:** Two devices painting at once may drop each other's latest colour from the list. The list is a convenience and is rebuilt as the user paints, so it doesn't warrant a conflict dialog.

### ADR-091: Lighting without an HDRI download
- **Decision:** The environment is Three.js's procedural `RoomEnvironment` (PMREM), not a Poly Haven HDRI as PLAN first proposed. Lighting is a hemisphere light plus one shadow-casting sun. "Evening" adds a warm ceiling light and a dark background. The mode is part of the scene, so it is saved and undoable.
- **Consequences:** Nothing extra to download or license; the light suits interiors. An HDRI could still be added for exterior views.

### ADR-092: The planner saves on its own
- **Decision:**
  - Edits save automatically 1.5 s after the last change, with the version the design was loaded at (`If-Match`). A drag or turn waits until it ends. Edits made while a save is in flight stay unsaved and go in the next one. A Save button and Ctrl+S save at once.
  - A 412 stops autosave and shows a choice: load the other version, or keep mine (re-read the version and save over it).
  - Scenes that the shared rules reject aren't sent: the planner says why.
  - Leaving the page first saves pending edits (route guard). It asks only when that fails; `beforeunload` covers closing the tab.
  - One undo history per visit (100 steps). A drag, a turn or a run of arrow-key nudges is one step.
- **Consequences:** The status in the toolbar ("Saving…", "Saved", "Unsaved changes", "Not saved: …") is the user's only save feedback, so it is a live region.

### ADR-093: Placement rules
- **Decision:**
  - Overlaps and items outside the walls are warnings (red outline, a note in the inspector), never blocked: real rooms have furniture against odd corners, and users may be mid-arrangement.
  - Rugs and other floor coverings (at most 30 mm high, on the floor) are exempt; items overlap only if their height ranges overlap, so a shelf can hang over a desk.
  - Within 150 mm and 10° of a wall, an item snaps flush to it, then into a corner if a second wall is close. The handle turns in 15° steps (Shift: free).
  - A pressed catalogue item goes to the free spot nearest the middle of the room (`freeSpot`), then against a wall if that adds no warning. A dropped item lands where it was dropped.
  - Locked items can't be moved, turned, resized or deleted, only unlocked.
- **Consequences:** The same rules drive the warnings, placement and the server-independent checks, all in the engine and unit-tested.

### ADR-094: Planner layout, tests and the load budget
- **Decision:**
  - Below 1100 px wide the tools and the selected item's properties become bottom sheets over the canvas; above, they are side panels.
  - Load timing uses `performance.mark`s (`sc:planner-design`, `sc:planner-models`) from navigation start. E2E asserts the design is on screen within 2 s for a 30-item room and guards model loading at 8 s. CI renders with software WebGL, which takes several seconds to draw the first frames, so the 3 s device target (CLAUDE.md section 5) is checked on a phone in the Phase 8 performance pass, using the same marks over remote debugging.
  - Planner E2E tests in one file run one at a time per browser project: several software-WebGL pages at once starved the browser until timers stalled.
- **Consequences:** CI measures loading honestly; frame rate needs a device.

### ADR-095: Design renders live in their own table
- **Decision:**
  - The planner renders the design (WebP, 960×600, camera framed on the room) and uploads it to `PUT /designs/{id}/thumbnail`. The server re-encodes it through the photo pipeline (ADR-010) to 512 px wide WebP and stores it under a key named after the image's SHA-256 inside the design's storage prefix. The replaced render goes to the storage-deletion outbox.
  - The render is a `DesignThumbnail` row (one per design), not a column on `Design`, so storing one never changes the design's `RowVersion`: the planner uploads renders while it is open, and its next autosave must not look like a conflicting save.
  - It shares the upload rate limit and has a 4 MB cap; SVG, truncated files and decompression bombs are refused like photos.
  - Room and project covers prefer a design render and fall back to a photo.
- **Consequences:** Renders are user content and follow every photo rule (re-encoding, signed URLs, deletion with the design, room, project or account, and the orphan sweep).

### ADR-096: Creating and duplicating designs are separate endpoints
- **Decision:**
  - `POST /rooms/{roomId}/designs {name}` creates a blank proposal (the room as it is: default finishes, no furniture). `POST /designs/{id}/duplicate {name}` copies a design's scene. PLAN first proposed one POST with `from: "blank"|"current"|designId`; two endpoints keep each request's validation and authorisation simple, since duplicate authorises on the source design.
  - `PATCH /designs/{id} {name}` renames, with optional `If-Match` (412 on a stale version). The current state can be renamed but not deleted (409).
  - `DuplicatedFromId` records where a copy came from, without a foreign key, so deleting the source neither cascades nor fails. Responses show it as null once the source is gone.
  - A room has at most 20 designs, current state included. The count and insert run under an application lock (`sp_getapplock`, as for photo quotas), and a test shows that 12 parallel creates on 19 designs give exactly one success. Removing the lock makes that test fail.
- **Consequences:** The client offers "Start from: a copy of any design, or the empty room" and calls whichever endpoint fits.

### ADR-097: One WebGL context for the planner and the compare view
- **Decision:**
  - `DesignStage` holds what one design looks like (room shell with finishes, furniture, lighting) in its own Three.js `Scene`, without a camera or input. The planner draws one stage. `CompareView` draws two with one renderer, one camera and one set of orbit controls, using scissor viewports: side by side when landscape, stacked when portrait, or one at a time.
  - Both stages share the asset cache, so a model or texture loads once.
- **Consequences:** Comparing costs one WebGL context, not two: mobile browsers limit contexts and drop the oldest. The cameras can't drift apart because there is only one.

### ADR-098: Image export is done in the browser
- **Decision:**
  - 3D export redraws the current view into the preserved drawing buffer at 2× (capped at 4096 px on the long side) and reads it with `canvas.toBlob`, restoring the canvas in the same task. Plan export serialises the on-screen SVG with its computed styles copied as SVG presentation attributes (inline `style` attributes are blocked by the CSP, ADR-042), then draws it onto a canvas. Compare exports put the two images side by side or stacked.
  - Exports and renders show the design, not the editor: the selection outline, rotate handle, wall clearances and warning outlines are left out for that one draw.
  - File names are the room and design names reduced to letters, digits and hyphens (at most 80 characters).
  - An `IMAGE_SAVER` token chooses how the file is saved: a download on the web, and on Android a write to the app's cache directory (emptied before each export) followed by the share sheet, through the existing FileProvider (`@capacitor/filesystem` 8.1.6, `@capacitor/share` 8.0.3, the newest releases for Capacitor 8). No storage permission is needed and nothing reaches shared storage unless the user picks a destination.
- **Consequences:** No server endpoint renders images, so there is no new server-side attack surface and no server GPU. The CSP needs no relaxation.

### ADR-099: When the planner captures a render
- **Decision:** After a successful save, once every model has loaded, at most every 30 seconds, and once more when the user leaves the planner if the last render predates the last save. Capture runs in the background: it never blocks navigation or reports errors to the user (a failed render keeps the previous one).
- **Consequences:** A typical session uploads a handful of small images. Room cards show what the room looks like now, not a placeholder.

### ADR-100: Compare page
- **Decision:**
  - `/compare?a=&b=` (web under `/app`) with pickers for either design, swap, 3D or plan, side by side or one at a time, and a "What differs" table: furniture (a summary, and whether the same items are in different places), walls, floor, ceiling and light, with differing rows marked in text as well as colour.
  - A "photo" wall finish is described by what it shows: its paint in rooms without wall photos.
  - Without WebGL the page opens in plan mode. The plan view gained a read-only mode (`interactive=false`): an image with a label, no item buttons or handlers.
  - The room page links to compare the newest proposal with the current state, and each proposal links to compare itself with it.
- **Consequences:** The comparison is useful on any device, including screen readers, which get the table and labelled images.

### ADR-101: Capacitor stays on 8.x for Phase 7
- **Decision:** Capacitor 9 has been released, and the newest `@capacitor/filesystem` and `@capacitor/share` need it. The new plugins are pinned to their newest 8.x releases instead of upgrading the platform mid-phase.
- **Consequences:** The Capacitor 9 upgrade (core, CLI, Android platform, plugins and the secure-storage plugin) is a Phase 8 dependency-audit item, tested on its own.

### ADR-102: WebGL E2E specs run in their own one-worker projects
- **Decision:** The planner, designs and modelling specs run in `desktop-3d` and `mobile-3d` Playwright projects limited to one worker each; every other spec stays in the parallel `desktop` and `mobile` projects. ADR-094 serialised the tests inside the planner file, but once a second WebGL file (designs) existed, the files ran side by side: the first Phase 7 full run had seven timeouts, including sign-ins and dialogs in non-3D specs, because software-rendered 3D pages starved the machine.
- **Consequences:** At most one WebGL page per browser project at any time, the same load as Phase 6. A new spec that draws in 3D must be added to `WEBGL_SPECS` in the Playwright config.

### ADR-103: Phase 8 dependency review; Capacitor stays on 8
- **Decision:**
  - Patch updates taken: Angular 22.3.2, Ionic 9.0.15, Lucide 1.87.0, Playwright 1.65.2, Prettier 3.10.2, Vite 8.4.1, Scalar 3.4.2. Vitest moves to 5.1.2; Angular's unit-test builder, Analog and Nx all declare support for it.
  - Not taken: TypeScript 7 (Angular 22 requires `>=6.0 <6.1`) and the .NET 11 packages (.NET 11 isn't LTS; CLAUDE.md asks for the current LTS). .NET is on the latest 10.0 servicing release (runtime 10.0.15, SDK 10.0.404).
  - Capacitor 9 is not adopted. `@aparajita/capacitor-secure-storage`, which keeps the refresh token in the Android Keystore, has no Capacitor 9 release: 8.0.1 depends on `@capacitor/core ^8`. Replacing it would weaken or rewrite the token storage for no security gain. Capacitor 8.6.3 is the newest 8.x and includes the GHSA-rvm3-566m-v7fv fix (ADR-058).
  - `@oxc-project/runtime` stays at the version Vite's Oxc transform expects; nothing declares it, so it is pinned by hand.
- **Consequences:** Revisit Capacitor 9 when the secure-storage plugin supports it; Dependabot will raise it. `npm audit` and the NuGet vulnerability check are clean.

### ADR-104: Privacy notice version 2, acknowledgement and consent withdrawal
- **Context:** Three POPIA gaps were found after Phase 4: the "I have read the privacy notice" tick was client-side only, photo consent could not be withdrawn, and the notice lacked the section 18 details. The owner chose the fixes at the start of Phase 8.
- **Decision:**
  - The whole notice gets a version (`PrivacyNotice.CurrentNoticeVersion` = 2, `PRIVACY_NOTICE_VERSION` on the client), separate from the photo notice version (still 1, ADR-037). Registration must send the current version; the server stores it and the time on the user.
  - Accounts from before version 2 (null) see a non-blocking "We've updated our privacy notice" prompt in both apps until they acknowledge it, which is audited. Not blocking: the notice informs, and the processing rests on the contract and, for photos, on separate consent, so locking people out of their projects would add nothing.
  - Withdrawing photo consent clears it, which the existing upload check already enforces. Stored photos are kept: deleting them silently would surprise people, and they can delete them individually or with their account. The notice and the confirmation both say so. The photo section's processing didn't change (only a sentence about withdrawing was added), so the photo notice version stays 1 and nobody has to consent again.
  - Section 18 content: lawful basis, voluntary versus required information, the operators (Azure South Africa North, the email provider, Have I Been Pwned's hash prefix), cross-border transfers, rights (access, correction, deletion, objection, withdrawal) and the Information Regulator complaint route, linked to its complaints page rather than an address that could change.
  - The responsible party and Information Officer are configuration (`Legal:*`), served by an anonymous read-only endpoint. The shipped values are bracketed placeholders, which a validator accepts only in Development and Testing (and while generating the OpenAPI document); any other environment fails at start-up until the owner fills them in.
- **Consequences:** Owner actions before launch: supply the legal details, confirm the email provider and its transfer terms, and have the notice reviewed by a lawyer. Changing the notice means bumping both version constants together.
- **Amended 2026-12-29 (owner):** the repository is going public, so `appsettings.json` holds only the owner's name, as responsible party and Information Officer. The address and emails are empty and the notice leaves them out; production still refuses to start until they are set.

### ADR-105: Admin two-step verification (TOTP)
- **Context:** CLAUDE.md section 3 makes TOTP 2FA for admins a stretch goal for Phase 8; the owner chose to build it, with recovery codes, required for the admin console once enabled, audited, and counted towards the lockout.
- **Decision:**
  - **Codes.** RFC 6238 (HMAC-SHA1, six digits, 30 seconds), which every authenticator app reads from an `otpauth://` QR code. One step of drift is accepted either way. The last accepted step is stored and a code is accepted only by a conditional update that requires a newer step, so a code can't be replayed, even by two requests at once (ASVS 2.8.4).
  - **The secret** is 160 random bits, encrypted with AES-256-GCM under a dedicated key (`TwoFactor:EncryptionKey`, user-secrets in development, Key Vault in production), with the user id as associated data so a secret can't be moved to another account. Not ASP.NET Data Protection: its keys aren't persisted in this deployment, and losing them would lock every admin out. A new secret stays pending (15 minutes) until a code from it is confirmed.
  - **Recovery codes.** Ten per set, 80 random bits each (16 base32 characters in groups of four), stored only as SHA-256 hashes, which is enough at that entropy. Each works once (conditional update on `UsedAt`), its use is audited and emailed, and the set can be replaced with a code.
  - **Sign-in.** The password step answers with a five-minute `scope=2fa` challenge token, accepted only by `POST /auth/login/two-factor`. The failure count is not reset until the second step succeeds, so wrong passwords and wrong codes add up to the same escalating lockout (ADR-038/066). Sessions that passed the second step carry `amr=mfa` (RFC 8176); refresh families remember it, and a forced password change after the code keeps it.
  - **Admin console.** With `TwoFactor:RequiredForAdmins` (false in development, true in the example and production configuration) the Admin policy also requires `amr=mfa`. The admin's own two-step settings use an `AdminAccount` policy without that requirement, so an admin can enrol when it is first required. Turning 2FA on rotates the security stamp and ends every session, returning a fresh verified one, so no older unverified session survives.
  - **Turning it off** needs the password and a code. For an admin who lost both phone and codes, another admin can turn it off from the users page (audited, the user is signed out and emailed). A sole admin who loses both needs the database runbook in PRODUCTION.md.
  - **Scope.** Admins only, per the brief; the domain and endpoints don't depend on the role, so offering it to every user later is a policy change. The web app shows the QR code with `qrcode-generator` (MIT, no dependencies), drawn as one SVG path through attribute bindings, lazy-loaded with the account page. The mobile app supports the sign-in step; enrolment stays on the web, like the admin console (ADR-024).
- **Consequences:** Production needs the encryption key in Key Vault; losing or rotating it without re-encryption disables every enrolled admin's authenticator (they can still use recovery codes, and another admin can reset them). The E2E flow runs in the setup project because turning 2FA on ends the shared admin's sessions.

### ADR-106: Single-letter shortcuts act only while the plan or 3D view has focus
- **Context:** The planner's `Q`/`E` (turn), `L` (lock) and the walkthrough's `W`/`A`/`S`/`D` listened on the whole document. WCAG 2.2 SC 2.1.4 (Character Key Shortcuts) requires single-character shortcuts to be switchable off, remappable, or active only while their component has focus, because speech-input users "type" words and would trigger them.
- **Decision:** Take the focus option, which needs no settings UI. Letter shortcuts act only while focus is inside the planner canvas (a plan item, or the 3D view, which is now focusable by Tab or click and shows an inset focus ring). Delete, the arrows, Escape and Ctrl/⌘ shortcuts aren't character keys and stay page-wide outside text fields. Key releases always count in the walkthrough, so a key can't stick if focus moves while it is held.
- **Consequences:** After choosing an item in the catalogue, a keyboard user turns it with the item panel's buttons or focuses it in the view first; the walkthrough hint says WASD works once the view has focus. Covered by the planner unit test and E2E keyboard flows (docs/ACCESSIBILITY.md).

### ADR-107: Forwarded headers only from configured or platform proxies
- **Context:** The re-audit found that `X-Forwarded-For` was honoured from any sender when `ForwardedHeaders:KnownProxies` was empty: ASP.NET Core's middleware treats empty trust lists as "trust everyone". A client could pick a new address for every request and never reach the per-IP rate limits (login, registration, password reset), and audit-log IPs could be forged. Azure App Service has no fixed front-end address to list, so a list alone can't describe production either.
- **Decision:** `ForwardedHeadersSettings` makes trust explicit: `KnownProxies` (IP addresses) or `KnownNetworks` (CIDR) for a proxy you run, or `TrustAllProxies` for a platform whose front end is the only way in and appends the client's address (App Service). `ForwardLimit` is 1, so only the last address, the one the trusted proxy added, is used; addresses a client puts earlier in the header are ignored. With nothing configured the headers are ignored. Combining `TrustAllProxies` with lists, or malformed entries, fail start-up. Don't set `ASPNETCORE_FORWARDEDHEADERS_ENABLED`, which would add a second, unconditional middleware.
- **Consequences:** Production on App Service sets `TrustAllProxies=true` (PRODUCTION.md). Putting Azure Front Door or another proxy in front of App Service changes which address is last; that setup needs `KnownNetworks` for the extra hop and `ForwardLimit` raised, decided then.


### ADR-108: Furniture from photos on our own server (Phase 9)
**Status:** Accepted (2026-12-10; proposed 2026-12-08, revised after the spike)
- **Context:** The owner asked for 3D rooms built from photos, with the furniture in the photos movable. Room photos are personal information under POPIA (ADR-037), and the owner chose self-hosted analysis over a cloud AI service. The 9a spike (PHASE9-SPIKE.md) showed detection works but an automatic floor plan from casual photos does not, and the owner chose assisted mode.
- **Decision:** A new `PhotoReconstructionProvider` behind the existing `IRoomReconstructionProvider` (PLAN §5.2) produces ordinary `RoomGeometry` v1 and `SceneDocument` v1 items, so the planner, designs, compare and export work unchanged. The user supplies the size (ADR-110) and assigns photos to walls; the server finds furniture, doors and windows and proposes where they go; the user reviews and accepts. Vision runs in the API process on ONNX Runtime (CPU) with OpenCvSharp, behind `IRoomVision`, in a background job. Photos never leave our hosting region and are never used for training. Rejected: a cloud vision API (third-party processing, per-call cost, consent and transfer terms), photogrammetry such as COLMAP (needs many overlapping photos, fails on plain walls), NeRF or Gaussian splats (a picture of the room, not editable walls and furniture), and the automatic outline from relative depth (failed in the spike).
- **Consequences:** More server CPU and memory (about 9 s per photo on 12 threads; sized in PRODUCTION.md). No outside data processor in the privacy notice. A metric-depth model can be added later as a provider version if it meets the original targets.

### ADR-109: Vision models and their licences
**Status:** Accepted (2026-12-10)
- **Context:** Every model must allow commercial self-hosting.
- **Decision:** **OWLv2** base patch16 ensemble (open-vocabulary detection, Apache-2.0), exported to ONNX from a pinned upstream commit with its text queries precomputed, covers every furniture label plus doors and windows with one model. Image statistics (sharpness, lines, exposure, tilt) come from OpenCvSharp (Apache-2.0). Depth Anything V2 Small (Apache-2.0) was tested in the spike and isn't shipped: assisted mode doesn't use depth. RF-DETR-M wasn't needed: OWLv2 found every object on the owner's list. Rejected for licensing: Depth Anything V2 Base/Large (non-commercial), the metric indoor checkpoints (no licence stated, checked 2026-12-08), Ultralytics YOLO (AGPL-3.0), SegFormer (NVIDIA non-commercial).
- **Consequences:** ASSETS.md gains a models section. Changing a model means a new manifest entry (ADR-113) and re-running the real-model test.

### ADR-110: Size from length and width (supersedes "one measurement")
**Status:** Accepted (2026-12-10; replaces the 2026-12-08 proposal of one measurement)
- **Context:** The owner first chose one measurement, which only works if the floor plan's shape comes from the photos. The spike showed it can't be.
- **Decision:** The user enters the room's length and width (a rectangle), or keeps the floor plan already drawn in the editor (any shape, including templates and L-shapes), plus an optional ceiling height that defaults to the room's current one.
- **Consequences:** Two measurements instead of one. Angled walls and odd shapes are drawn in the existing editor first, then the photo flow is run with "Keep my floor plan".

### ADR-111: Detected furniture becomes the closest catalogue item, placed by wall
**Status:** Accepted (2026-12-10)
- **Context:** A photo shows only the front of an object, so a cut-out can't be turned or walked around. The owner chose catalogue models. Without a reliable floor plan from the photos, positions come from which wall a photo shows.
- **Decision:** Each detection label maps to active catalogue items through a fixed list of name words in Application (an admin's "King bed" matches "bed"; "Bedside table" doesn't), so the admin form needs no new field. The estimated width and the box's proportions choose between candidates; items keep their catalogue size, with up to two alternatives. An item is placed along its photo's wall at the box's horizontal position, back to the wall or (for free-standing kinds) moved into the room by how low it sits in the photo, facing into the room. Boxes inside a door's box are "probably in another room". Placed items are ordinary, movable scene items.
- **Noise rules (after the real-model test on the owner's photos, 2026-12-10).** OWLv2 often gives one object several labels and several boxes, so detections are cleaned before placement: boxes with a side under 3% of the photo are dropped; boxes overlapping by IoU 0.7 or more keep only the best-scoring label (a stove that also scored as a microwave); a box mostly (half or more) inside a box of the same label is dropped. The same label on the same wall in different photos is merged into the nearest item not already seen in that photo, so the count is the most shown in any one photo (a toilet seen in eight photos is one toilet). Items scoring 0.4 or more and not in another room start ticked ("suggested"); the rest are listed unticked. Labels without a catalogue item are listed once each.
- **Consequences:** Positions are proposals, and the review says so. Labels with no catalogue item (a fan) are listed as "not in the catalogue". A catalogue item renamed so it no longer contains its word stops matching; the word list is covered by tests against the seed catalogue.

### ADR-112: Photo check with advice before building
**Status:** Accepted (2026-12-10)
- **Context:** The owner asked the system to check whether the photos are enough and to recommend what to add or retake.
- **Decision:** The first stage of each job checks per photo: blur (sharpness under 40 **and** fewer than 60 long lines, because sharpness alone misfires on plain walls), exposure, size (1600 px long edge) and tilt (8°); and across the set, walls without a usable photo. Results are codes with parameters (photo and wall ids) that the apps turn into sentences and actions, so wording can change without a server release. Verdicts: ready (build starts), usable with warnings (build anyway allowed), not enough (no usable photo: blocked). Changing photos means a new job.
- **Consequences:** Thresholds come from the spike photos (Kitchen3 is the only blurry one) and are covered by unit tests and the real-model test.

### ADR-113: Model files are pinned, hashed and never committed
**Status:** Accepted (2026-12-10)
- **Context:** A model file is code the server executes, and the OWLv2 export is 365 MB.
- **Decision:** `tools/model-export/` (pinned Python requirements, run in a virtual environment by `scripts/export-models.ps1`) exports the ONNX file and query embeddings from a pinned upstream commit. A committed `models/manifest.json` lists each file's name, size, source commit, licence and SHA-256. Development keeps the files in a git-ignored folder; production ships them inside the deployment package, fetched by the deploy pipeline from a private `models` blob container with Entra sign-in (PRODUCTION.md §5). That replaced downloading them at start-up (more code and a runtime storage role) and a storage mount (needs an account key, and shared key access is off), and ties each release to the model it was tested with. The API checks every hash before creating a session and loads nothing that isn't in the manifest. With `Reconstruction:Enabled` in Production, a missing file or a mismatch fails start-up; elsewhere the feature reports itself unavailable. A re-export that produces different bytes is a reviewed manifest change.
- **Consequences:** CI uses the fake vision and doesn't need the models; the real-model test runs locally before release.

### ADR-114: Keep the camera's focal length from EXIF
**Status:** Withdrawn (2026-12-10)
- **Context:** Proposed so the floor-plan geometry would know the lens. Assisted mode doesn't compute geometry from the photos, and the spike showed the lens can be estimated from lines when it's needed.
- **Decision:** Not done. The upload pipeline keeps stripping all metadata (ADR-010) with no exception.
- **Consequences:** No schema change to `Photo`. A future automatic-outline provider would estimate the lens from the image.

### ADR-115: Photo tutorial with our own illustrations
**Status:** Accepted (2026-12-10)
- **Context:** The owner asked for a short illustrated tutorial on which photos rebuild a room best, for both the Android app and the web.
- **Decision:** Steps drawn for Spacecraft as SVG line drawings in the design tokens, with short text and alt text; one shared content set with a camera version for Android and a choosing-photos version for the web. It includes what the spike's photos taught: stand in the doorway or a corner of a small room and use the 0.5× lens, keep floor and ceiling in the picture, don't let furniture fill the bottom, send original files. It opens by itself until the user has built one room or turns it off (a non-sensitive preference stored on the device and listed in the storage notice), and is always reachable from the photo screens.
- **Consequences:** No third-party image licences. The illustrations are lazy-loaded with the flow, so the room page's bundle doesn't grow.

### ADR-116: Analysing photos is a change to the photo notice
**Status:** Accepted (2026-12-10)
- **Context:** Photo notice version 1 says photos are kept "only so you can see them and use them as a reference". Rooms from photos also analyse them on our server to find furniture, doors and windows. The plan called for a privacy notice version 3, but the notice's own rule is that changing what the photo section promises means asking for photo consent again.
- **Decision:** Photo notice version 2 and privacy notice version 3 both describe the analysis: it runs only when the user starts it, on our own server in our hosting region, with open-licence models; photos and results are never sent to an outside AI service or used for training; results are kept with the room and expire after 7 days if not saved. Starting or building a photo job requires current photo consent on the server (`photo_consent_required`, as for uploads), and the apps ask for it in the existing consent dialog. Signed-in users acknowledge notice version 3 through the ADR-104 prompt. The storage section lists the tutorial's one browser preference.
- **Consequences:** Everyone who uploaded photos under version 1 is asked once to agree again before their next upload or photo job; existing photos stay. The new wording goes into the owner's lawyer review with the rest of the notice.

### ADR-117: Password guidance suggests, never requires, composition
**Status:** Accepted (2026-12-11)
- **Context:** After using the app, the owner asked that a refused password come with advice on what to use instead, giving capitals, symbols and a minimum length as examples. The brief (CLAUDE.md section 3) and ADR-031 follow NIST 800-63B: no composition rules.
- **Decision:** The owner chose suggestions, not rules. Every new-password field shows the real rules as you type (12 to 128 characters, not your email or name, checked for breaches when you continue) plus tips (unrelated words; a capital, number or symbol makes it stronger). Server messages say what to do instead. The checks are shared logic tested against a fixture read by both the C# and TS tests.
- **Consequences:** No change to what is accepted, so existing passwords and the policy tests stay valid. The breach check stays server-side only.

### ADR-118: About 150 low-poly catalogue items and matching detection labels
**Status:** Accepted (2026-12-11)
- **Context:** Rooms from photos only find what is on the detection list (32 labels) and only place what the catalogue has (71 items), so much of a real room is missed: wall cupboards, countertop appliances, curtains, pictures.
- **Decision:** The owner chose the current low-poly style. The catalogue grows to about 150 items from CC0 sources (the rest of the Kenney Furniture Kit, other Kenney kits, Quaternius packs), plus simple shapes drawn by our build script. *As built (2026-12-11):* 153 items, 112 from the Furniture Kit (every furniture and decor model in it), 40 shapes drawn by `scripts/catalogue/shapes.mjs` in the same style, and the Box. No other pack was needed, so there is still a single source archive to pin. About 30 detection labels are added, with a new wall-mounted kind and a score threshold per label. Only the precomputed query file is re-exported; the OWLv2 model and its hash stay the same.
- **Labels as built (2026-12-11):** 66 labels, 34 more than before, tried on the owner's photos with the real model on this machine.
  - **Kinds.** Two new kinds. *Wall-mounted* (pictures, curtains, blinds, shelves, wall cabinets, cooker hoods, towel rails, mirrors, radiators, air conditioners) takes its height from the photo: the tutorial puts the middle of the photo at chest height (1300 mm) and the matched model's real height is the ruler. The result stays within 600 mm of the model's usual height and under the ceiling. *Ceiling* (lights, fans) hangs from the ceiling halfway across the room. A model that usually hangs (catalogue height 1 m or more) is placed the same way whatever label found it, because OWLv2 calls upper cupboards "cabinet". Choosing another model in the review keeps the height worked out from the photo.
  - **Dropped after the test.** "Kitchen island" took every kitchen counter, "filing cabinet" took the bar fridge, and "cot" took a clothes-drying rack (0.57). Without them those boxes go back to "kitchen counter" and "refrigerator".
  - **Minimum scores.** Eleven labels need more than the vision threshold of 0.3, each set just above the wrong guesses seen: 0.4 for bedside table, side table and suitcase; 0.45 for bench, pouf, shelf, dishwasher, radiator, towel rail and storage box (shower taps scored 0.30 and 0.37 as towel rails, a real towel ring 0.77); 0.5 for TV stand (a door edge scored 0.41). Such a label starts ticked from its minimum plus 0.1.
  - **The one label without a model** is "suitcase", so labelled boxes stay tested.
  - **Results.** Run per room, with the room sizes from the spike, the Phase 9 code with its labels against this code:

    | Room | Phase 9 | Phase 10 |
    |---|---|---|
    | Bedroom (9 photos) | 25 items; a fan listed but not placed | 32 items, nothing left unplaced. Added: curtains ×2, ceiling light, floor fan, bedside table, ottoman, a second bin; the crate first called a bin is now a laundry basket, and the coat hooks a wall coat rack |
    | Bathroom (11) | 11 items | 14 items. Added: a towel rail (the real ring), curtains ×2 seen through the door |
    | Kitchen (7) | 13 items | 17 items. Added: kettle (right), curtains (the next room), ceiling light, a weak "wall cabinet" (unticked) |

    Wall cabinets landed at 1360 to 1650 mm and mirrors at 1360 to 1630 mm. The towel ring is matched to an 800 mm heated rail, so it sits low: the model is the ruler, which the 600 mm limit only bounds.
  - **Export.** The export is deterministic. Re-running the Phase 9 query list reproduced its file hash exactly, and `export-models.ps1 -QueriesOnly` writes only the new query file. `models/manifest.json` changed in its labels and query hash only, and a test now checks it against `DetectionLabels`.
- **Consequences:** A consistent look and small files. More labels mean more wrong guesses, which the review and the per-label minimum scores handle; things seen through a doorway (curtains in the next room) are still proposed, as before. Every source archive is pinned by SHA-256 in ASSETS.md, as before.

### ADR-119: Unmatched detections become labelled boxes
**Status:** Accepted (2026-12-11)
- **Context:** Something found in a photo with no catalogue model is listed in the review but never placed, so the user loses it. The brief allows "a correctly sized placeholder (box with label)".
- **Decision:** The owner chose boxes. They are sized from the photo (100 mm to 3 m) and labelled with what was found. Scene schema version 2 adds an optional plain-text `label` (at most 60 characters) on any item. Version 1 scenes are read and upgraded on save. The user can rename a box or replace it with a catalogue model.
- **Consequences:** A schema bump on both validators (C# and TS), with an upgrade path tested. Labels are user-visible text, so they are length-limited, validated on the server and only ever shown as text.

### ADR-120: Right-angled room shapes in the photo flow
**Status:** Accepted (2026-12-11)
- **Context:** The photo flow offers only a rectangle (or a plan drawn earlier in the editor, an option that only appears when such a plan exists). The owner's rooms have recesses and boxed-out sections.
- **Decision:** The owner chose right angles with any wall length. A shape step offers rectangle, L-shape and custom (recesses and box-outs added to any wall). Every wall's length is editable, and two walls are worked out so the shape closes. Walls under 600 mm are skipped by guided capture and the photo check. Placement measures distances across the real polygon and keeps items inside it.
- **Consequences:** Slanted walls and bay windows still need the floor-plan editor (linked from the step). The engine gains pure, tested functions for right-angled shapes; the server already validates any polygon.

### ADR-121: Resize a room from the planner, saved with the design in one request
**Status:** Accepted (2026-12-16)
- **Context:** The owner's photo room was too small for its furniture. Its shape could only be changed in the floor-plan editor, one corner at a time, and nothing moved the furniture. The owner wants to drag a wall with the mouse or type the size, anywhere, with furniture keeping its real size.
- **Decision:**
  - **Drag a wall:** dragging a whole wall slides its two corners along the neighbouring walls, so every angle stays as it was.
  - **Type the size:** a Room size panel sets the bounding-box width and length by moving the east-most or north-most walls.
  - **Furniture:** items standing against a moved wall move with it; anything left outside is moved just inside and listed. Item sizes never change.
  - **Saving:** from the planner, `PUT /designs/{id}/room` saves the room's geometry and this design's scene in one transaction, checking both versions. The floor-plan editor keeps `PUT /rooms/{id}/geometry`.
  - **Other designs:** their furniture isn't moved. They get the existing outside-the-walls warning and a Move inside action.
- **Rejected:** saving geometry and scene in two requests (a failure between them leaves furniture moved for walls that didn't move); moving items in every design on the server (surprising, and a much larger write).
- **Consequences:** One new endpoint with ownership, escalation, concurrency and validation tests. Undo in the planner covers geometry and scene together.
- **As built:** in the planner, walls drag (in the plan view, and in the 3D orbit view) only while the Room tab is open, so an ordinary drag on a wall still orbits. A plan-view wall is a button that the arrow keys move. Each change says which furniture moved with the wall or was moved inside. When the room has other designs, a notice says once per visit that they share the new shape but keep their furniture where it was. A save sends the room only when its shape changed; otherwise it is the usual scene save. On a conflict, "Keep mine" refreshes both versions before saving again.

### ADR-122: Door and window styles in RoomGeometry
**Status:** Accepted (2026-12-16)
- **Context:** Every door looked the same (a hole) and so did every window. Real entrances are single, double or sliding doors, or plain doorways.
- **Decision:** Openings get an optional `style`:
  - doors: `single` (default), `double`, `sliding`;
  - windows: `casement` (default), `sliding`, `fixed`.

  A doorway with no door is the existing `passage` type, which takes no style. Doors keep `hinge` and `swing`. Both validators (C# and TS) check the field against the shared fixture cases.
- **No schema version bump:** the field is optional, and leaving it out means exactly what v1 documents already show. Every reader (the API, the web and Android apps) ships with the change. A bump is kept for changes that alter meaning or need a migration (ADR-119's scene v2 was such a case).
- **Consequences:** Stored rooms, templates and proposals stay valid unchanged. Reconstruction proposals set `style` only when they know it.

### ADR-123: Doors and windows drawn with frames, leaves and see-through glass
**Status:** Accepted (2026-12-16)
- **Context:** In 3D a door was a hole and a window a hole with 25 % glass and no frame, so neither looked like the photo, and with nothing behind it a window read as a pale panel.
- **Decision:**
  - **Doors:** a frame (lining and architrave) and a leaf, ajar 20° so it reads as a door.
  - **Windows:** a frame, a sill board, glazing bars by style, and clear glass.
  - **Outside:** a shared sky-and-ground backdrop outside the room, so windows and open doors show daylight.
  - **2D plan:** swing arcs for doors and three thin lines for windows.

  All geometry is built from boxes in code: no new model files and no new licences. Materials are shared across openings and released with the room.
- **Consequences:** A few more meshes per opening; well within the 30-item load budget (re-measured at the gate).
- **As built:** the backdrop shows in the walkthrough only. In the orbit view the camera is outside the room, so the sky would sit behind the walls and only add clutter. When a wall is hidden because it faces the orbit camera, its doors and windows are hidden with it.
- **Amended 2026-12-17 (ADR-135):** the backdrop is replaced by a sky and ground that show in every 3D view, the orbit view included, at the owner's request.

### ADR-124: Stricter doors, measured windows and collapsed duplicates
**Status:** Accepted (2026-12-16)
- **Context:** Rebuilt from the owner's photos, "Kitchen and Bedroom" got a door on all six walls and no window; "R1" got three doors. All windows were 1200 mm high on a 900 mm sill. The room looked crowded. Drawing the boxes on the photos showed why:
  - most "doors" were the open door leaf cut off at the photo's edge, wardrobe and cupboard doors, or a door's thin edge;
  - the window was behind curtains, which OWLv2 found but didn't call a window (as in the Phase 9 spike);
  - the crowding came from one object found as several overlapping boxes in one photo (a wardrobe's doors as three tall cupboards), not from repeated sightings across photos, which were already merged (ADR-111).
- **Decision:**
  - **Doors** (`FurniturePlacement.LooksLikeDoor`). A door must be:
    - clear of the photo's left and right edges;
    - at least 7 % of the photo wide and 40 % high, and at least 1.6 × taller than wide in pixels;
    - bottom edge in the lower 35 %;
    - not 60 % or more inside a higher-scoring furniture box from the same photo.
    - Its minimum score is 0.48: every wrong door that passed the shape rules scored 0.43 or less, every real one 0.52 or more.
  - **Windows:** height and sill come from the box. The photo spans the wall's length, its middle is at the 1300 mm camera height (ADR-118), the height stays within 300–2400 mm and the sill within 0–1500 mm, and the window is fitted under the ceiling by lowering the sill first.
  - **Curtains:** a wall with curtains or blinds but no window gets a window behind them, as wide as the placed curtains, **unticked** and labelled "Window behind curtains" in the review (`ProposedOpening.Suggested` and `BehindCurtains`, both additive; the proposal stays at schema version 1).
  - **Collapse:** same-model items against one wall whose centres are closer than 90 % of their width (same height, similar depth) are one object. They are repacked side by side, as many as fit in the span the boxes covered, keeping the strongest sighting.
- **Results** on the owner's two photo rooms (27 photos, the same cached detections before and after, `Spacecraft.VisionCheck --case --detections`):

  | Room | Before | After |
  |---|---|---|
  | Kitchen and Bedroom (16 photos, L-shape) | 6 doors (one per wall), 0 windows, 44 items | 2 doors (front door, bathroom door), 1 unticked window behind curtains, 42 items |
  | R1 (11 photos) | 3 doors, 1 window 400 × 1200 on a 900 sill, 14 items | 1 door, 1 window 400 × 1080 on a 1320 sill, 13 items |

  Both kept doors are the real ones. The spike's three rooms (PHASE9-SPIKE.md) couldn't be rerun: their photos aren't on this machine.
- **Consequences:**
  - A door photographed from too close (cut off by the frame) is missed. The review says "No door was found" and the user adds one in the floor-plan editor.
  - Thresholds come from two rooms, so they are constants with tests and easy to retune.

### ADR-125: The review shows where each find came from and removes from the plan
**Status:** Accepted (2026-12-16)
- **Context:** The review was a list of checkboxes with names like "Door on wall 3", which didn't say which thing in which photo was meant.
- **Decision:**
  - **Crops:** each row shows a crop of the photo the find came from. The crop is drawn client-side on a canvas from the photo URL the user is already allowed to load, so there's no new endpoint and no new stored copy.
  - **Plan preview:** it draws doors and windows; tapping anything there selects its row, and Remove unticks it.
  - **Groups:** each group can be ticked or unticked as a whole.
- **Consequences:** No server change. Canvas reads of same-origin media are allowed under the existing CSP (`img-src 'self' blob:`), checked against the production-like build.

### ADR-126: Dimension lines stored per design
**Status:** Accepted (2026-12-16)
- **Context:** Room planners such as Planner 5D let you add your own measurement lines to the plan. The owner asked for its ideas to be brought in.
- **Decision:** The scene gets an optional `measures` list: at most 50 lines, each `{ id, a: {x, y}, b: {x, y} }` in plan millimetres within ±100 m, validated on the server and client. They belong to a design, are drawn on the 2D plan with their length, and are edited there. As with ADR-122, the field is optional and additive, so the scene stays at schema version 2.
- **Consequences:** One more list for both scene validators, with tests.

### ADR-127: A tool rail with one panel at a time
**Status:** Accepted (2026-12-16)
- **Context:** The planner's five text tabs had already outgrown one row (Phase 11 made them wrap). Phase 12 adds Build, Search and My items, and Phases 14 and 15 add more. The owner liked Planner 5D's slim icon rail.
- **Decision:** A vertical rail of labelled icons (Search, Build, Furnish, Finishes, My items) opens one panel at a time. The panel can be expanded or closed. On phones the rail is a bottom row and the panel the existing bottom sheet. The rail is a toolbar for assistive technology; each button is a disclosure with `aria-expanded`, and `aria-controls` only while its panel exists (the Phase 11 lesson).
- **Rejected:** more tabs (they don't fit and can't be closed); a menu bar (hides the choices behind another click).
- **Consequences:** The Room tab's tools move into Build; dimension lines get a toolbar button. E2E helpers that open tabs change.
- **Style budget (2026-12-17):** the rail and the wall, opening and room bars took the planner's stylesheet to 7.5 kB, over the 6 kB per-component warning. The warning is now 8 kB in the web and mobile builds; the 10 kB error stays. If the planner grows again, the rail moves into its own component rather than the budget rising further.

### ADR-128: Furniture by room, with open-licence photos
**Status:** Accepted (2026-12-16)
- **Context:** People think in rooms ("what goes in a kids' room"), and the catalogue's six categories don't include dining, kids' rooms or hallways. The owner asked for photo tiles and chose open-licence photos.
- **Decision:** Nine room collections, curated per catalogue item in `scripts/catalogue/items.mjs` (an item may be in several) and written by the catalogue script to a generated TypeScript file. Items without a curated room fall back to the room of their category. The tiles use CC0 photos where possible (CC-BY with credit otherwise), re-encoded to WebP without metadata, listed in ASSETS.md, with no people, brands or logos.
- **Rejected:** a `rooms` column on catalogue items (a migration and an admin form for what is presentation); renders of our own models (the owner chose photos).
- **Consequences:** Admin-added items appear by category until the script's list is updated. Nine more files in ASSETS.md.

### ADR-129: Favourites and recent items per user, one row per change
**Status:** Accepted (2026-12-16)
- **Context:** My items needs favourites and recently used items that follow the user between the web and Android.
- **Decision:** A `CatalogueListEntries` table keyed by user, list (favourite or recent) and catalogue item, with the time it was added. Favouriting is an insert, unfavouriting a delete, and using an item updates its time and trims recent to 24, in one transaction. Endpoints sit under `/account/catalogue-lists` and act only on the signed-in user, so there is no other user's id to guess. Favourites stop at 200 (409). Rows cascade with the user and the catalogue item.
- **Rejected:** a JSON list on the user, like recent colours on a project (a whole-list PUT from two devices at once loses one change); device storage (doesn't follow the user, and lingers after sign-out on a shared device).
- **Consequences:** One table and migration, four endpoints in the security matrix.

### ADR-130: Interior walls in RoomGeometry
**Status:** Accepted (2026-12-16)
- **Context:** Planner 5D's Draw walls adds walls anywhere. Spacecraft's room is one polygon, so there was no way to split a space or build a nib wall.
- **Decision:** `RoomGeometry` gets an optional `interiorWalls` list: at most 64, each `{ id, from: {x, y}, to: {x, y}, thicknessMm }`, at least 100 mm long, 50 to 1000 mm thick, within ±100 m, full ceiling height, with ids unique in the document. Both validators check it against the shared fixture cases. As with ADR-122 the field is optional and additive, so the schema stays at version 1. Interior walls are room geometry, shared by the room's designs, and save with the design through `PUT /designs/{id}/room`. They have no openings yet; a wall with a doorway is two walls with a gap.
- **Consequences:** The 3D builder, both plans and the layout warnings treat them as walls. Joining rooms through them belongs to the whole-house phase (14).

### ADR-131: Construction items and more opening styles
**Status:** Accepted (2026-12-16)
- **Context:** The Build menu the owner listed has entry and garage doors, archways, columns, fireplaces, partitions and simple forms.
- **Decision:**
  - **Openings:** door styles `entry` (a panelled front door with a glass light) and `garage` (a sectional door); passages may take style `arch` (an arched head). Leaving the style out still means a single door, a casement window or a plain doorway (ADR-122).
  - **Items:** columns, fireplaces, a folding-screen partition and five forms are catalogue items in a new `Construction` category, drawn by `scripts/catalogue/shapes.mjs` (original work, no new licences). They are offered by Build and Search rather than in Furnish.
- **Rejected:** forms as a new scene object type (catalogue items already resize, colour, rotate, lock, undo and save).
- **Consequences:** `CatalogueCategory` gains a value (the admin console offers it); the seed gains the items.

### ADR-132: Select a wall or the room to edit it
**Status:** Accepted (2026-12-16)
- **Context:** Walls could only be dragged with the Room tab open, and their length and thickness, the room's ceiling height and doors and windows could only be changed in the separate floor-plan editor.
- **Decision:** Clicking a wall (plan or 3D) or empty floor selects it, and a bar under the canvas edits it: a wall's inside length and thickness (outside length shown), Paint, Hide in 3D and Delete for interior walls; the room's ceiling height, Floor and Paint all walls; an opening's style, size and door hinge and swing. A selected wall drags; dragging an unselected wall in 3D still orbits. Changing a wall's length moves the next wall, keeping angles. Hiding a wall lasts for the visit and is not saved.
- **Consequences:** The planner's selection becomes item, wall, opening or room. Every change is undoable and saves with the design.
- **As built (2026-12-17):** the bar sits beside the canvas on wide screens and in the bottom sheet on phones. An opening is selected by a click in the plan or a tap in 3D (a visible wall in front wins), and its bar is the floor-plan editor's inspector. Doors and windows slide along their wall in the plan (drag or arrow keys, one undo step per drag) but not in 3D. Inside walls drag in 3D as well as the plan. Arrow keys move the selected wall or opening wherever the focus is, except in the walkthrough, where they walk.

### ADR-133: An action ring round the selection
**Status:** Accepted (2026-12-17)
- **Context:** The owner, after watching Planner 5D, asked for a ring of round buttons that pops out round whatever is clicked in 2D or 3D, keeping the side bar too. Until now every action was in the side bar or behind a shortcut.
- **Decision:**
  - **What it offers:**
    - **an item:** Colour (when it has colours), Duplicate, Turn 90°, favourite, Lock in place and Delete; a locked item offers only Unlock, Duplicate and favourite;
    - **a room wall:** Paint, Add a door, Add a window and Hide or Show in 3D;
    - **an inside wall:** Paint, Hide or Show and Delete;
    - **a door or window:** Delete, plus Hinge on the other side for hinged doors;
    - **the floor:** Floor, Paint the walls and Room size and shape (opens Build's Size and shape);
    - **every ring** ends with Close (amended 2026-12-17, the owner's last Phase 12 request).
  - **Closing it** (amended 2026-12-17):
    - **Close, or a press anywhere outside the view** (a panel, the side bar, the toolbar): the ring goes and the selection stays, so the side bar can still change it. Clicking the same thing again brings the ring back, and so does any new selection.
    - **A click in the view away from the selection** clears the selection, which closes the ring. That includes the floor: with an item, wall, door or window selected, the first click on the floor deselects, and the next selects the room.
  - **Where it sits:** a ring of 44 px circles round an item's on-screen outline, and an arc above a wall's or opening's middle. It is placed from the camera's projection after each draw, so it follows orbit, zoom and pan. It stays inside the view and above a phone's bottom sheet. It is hidden while dragging, measuring or drawing walls.
  - **Motion:** each button springs out from the middle, one after another (220 ms, 18 ms apart), only when the ring appears; with reduced motion they fade in.
  - **Keyboard and screen readers:** the ring is a toolbar named "Actions for …". Tab reaches it after the view, arrow keys and Home and End move along it, and Esc closes it and clears the selection. Each button has a name, toggles say whether they are on, and every action is also in the side bar.
  - Our own component and icons (Lucide); nothing taken from Planner 5D.
- **Consequences:** The plan and 3D views report each draw and can project scene points to the screen; the planner measures the phone sheet after each draw. Turn 90° adds exactly 90° (15° becomes 105°), unlike the Q and E keys, which snap to the step.

### ADR-134: Build in folding groups, and smaller tiles
**Status:** Accepted (2026-12-17)
- **Context:** Build was one long list (room fields, walls, all doors and windows, all construction items), and furniture cards were tall enough that only about two showed. The owner asked for Planner 5D's folding groups and at least two by two tiles in view.
- **Decision:**
  - Build has two groups that fold open and shut, both open at first:
    - **Create room:** Size and shape, Draw walls, Add a wall, and Walls inside once there are any;
    - **Construction:** Doors, Windows, Archways, Columns, Fireplaces and stoves, Partitions and Forms.
  - Each group is a grid of tiles (two across in the side panel, three on a phone). Draw walls and Add a wall act at once; the others open a page with a back button. Focus moves to the page's heading on the way in and back to its tile on the way out.
  - Door, window and archway tiles show our plan symbols; construction groups show the first item's thumbnail. Construction items are grouped by name, and anything unmatched goes to Forms.
  - The planner keeps the open page while the panel is closed and opened again, and the floor's ring opens Size and shape directly.
  - **Furniture cards** are smaller: a 4:3 picture, the name on up to two lines and the size on one line, cut short with its full text on hover. The accessible name ("Add Sofa 2.00 m × …") is unchanged.
  - Phase 13 to 15 entries (import a plan, the wizard, roofs, stairs, outdoors) are left out until those phases.
- **Consequences:** Finding a door takes one more press, as in Planner 5D. Search still finds every Build entry directly.

### ADR-135: A sky, stars, a moon and a ground grid in every 3D view
**Status:** Accepted (2026-12-17)
- **Context:** The orbit view drew the room on plain white, and the evening on plain dark blue. The owner asked for a blue sky by day, a dark sky with stars and a moon at night, and a faint grid of small squares on the ground, in 2D and 3D. They want it everywhere: PNG export, compare, thumbnails and the walkthrough.
- **Decision:**
  - **Sky:** a dome just inside the camera's far plane, centred on the camera, with a gradient shader: blue overhead (#3f86d6) to pale at the horizon by day, near-black blue to deep blue at night.
  - **Night only:** 900 stars from a fixed seed (the same sky every visit), and a moon. The moon is a camera-facing disc with a soft glow, ahead of the room's opening view and about 21° up.
  - **Ground:** a large plane centred under the camera, just below the floor. Its shader draws a 0.5 m grid with a stronger line every 2 m, anti-aliased from screen-space derivatives. Lines fade where they would shimmer, and the ground fades into the horizon with distance, so there is no edge.
  - Everything is procedural: no textures, images or new assets. The shaders convert to the screen's colour space like three.js's own materials.
  - **2D plan:** the plan's grid is a quarter-metre grid with stronger whole-metre lines (half and one metre on larger rooms).
  - It replaces ADR-123's walkthrough-only backdrop and shows in the orbit view, the walkthrough, compare, thumbnails and exports.
- **Consequences:** Four more draws per frame (dome, stars, moon and ground, all small); within the frame budget on the software renderer used in CI. The 3D view's background colour is now only what shows before the first frame.

### ADR-136: Three ways to start a project or a room
**Status:** Accepted (2026-12-17)
- **Context:** A project started only one way: a name and a type, then an empty 3 × 4 m room or an admin template. Planner 5D also offers a wizard and an uploaded floor plan, and the owner asked for both (PLAN §19).
- **Decision:** New project and a house's Add room offer three choices: **Start from scratch** (today's dialog), **Room wizard** (ADR-137) and **Trace a floor plan** (ADR-138). Build → Create room gets the Room wizard, held back in Phase 12; there it replaces the open room's shape, finishes and furniture after asking, as one undo step. The web and Android show the same choices.
- **Consequences:** Today's dialog becomes one of three, so existing users find it one click further in. The other two are full pages, not dialogs, because each has several steps.

### ADR-137: The room wizard places furniture with our own rules, on the device
**Status:** Accepted (2026-12-17)
- **Context:** Planner 5D's wizard sizes a room and furnishes it. The owner wants that, without the AI features, and photos never go to an outside AI service. Furniture placement has to be predictable and testable.
- **Decision:**
  - **Steps:** room type, shape and size, door and windows, a look (one of four curated sets of wall colour, floor and ceiling from our paints and floors), then Empty, Essentials or Fully furnished, beside a live 3D preview.
  - **Rules:** each room type has an ordered list of pieces (an anchor, companions, wall pieces and decor). Each piece has its catalogue items and a placement rule (longest free wall, opposite the door, a corner, centred, facing another piece).
  - **Clearances:**
    - door swings stay clear, with 900 mm inside the doorway;
    - 600 mm walkways in front of beds, sofas and wardrobes, and 750 mm in front of drawers and kitchen runs;
    - nothing taller than the sill in front of a window.
  - **Placement** reuses the engine's footprints, wall snapping and overlap checks. A piece that doesn't fit is left out, and the user is told which.
  - **Seeds:** choices between equal options come from a seed, so a seed always gives the same layout, and Try another layout changes it.
  - **Where it runs:** in `planner/engine` on the device. Create saves the project, room and first design in one request (`POST /projects` takes an optional first room with its scene; `POST /projects/{id}/rooms` takes an optional scene), checked by the existing room and scene validators.
- **Consequences:**
  - The wizard works offline until Create, and its results can be tested exactly.
  - It furnishes from rules, not from taste: the result is a reasonable start for the user to change.
  - New catalogue items appear in the wizard only once a rule names them or their category.

### ADR-138: Tracing an uploaded floor plan into several rooms
**Status:** Accepted (2026-12-17)
- **Context:** The owner chose tracing over automatic recognition, which comes in Phase 16 (2026-12-16). They also chose that a whole-house plan makes several rooms, keeping their positions for Phase 14 (2026-12-17).
- **Decision:**
  - **Upload:** JPEG, PNG, WebP or HEIC through the photo pipeline (ADR-010): magic bytes, limits, re-encoding to WebP with metadata stripped, random keys, signed URLs and the malware hook. Plans keep a long edge of up to 6000 px. **PDF is refused:** rendering it on the server would add an interpreter and a large attack surface for little gain, and the page explains how to save a plan page as an image.
  - **Scale:** two points and a typed length; it can be set again, and outlines follow it until created. The plan turns in 90° steps.
  - **Tracing:** click inside corners. Lines snap to right angles and 15° steps, and ends snap to other rooms' corners. Lengths show as you draw and can be typed afterwards; a keyboard crosshair and a phone magnifier are offered. Doors, windows and openings go on traced walls.
  - **Saving work:** drafts are saved on the server as the user works.
  - **Creating:** all traced rooms are created at once or none, with one ceiling height and floor level, each with its Current state design.
  - **Privacy:** a plan is personal information like a photo. It needs photo consent (notice version 3 names plans, so consent is asked again), and it is deleted with its project or the account.
- **Consequences:** Phase 16 can feed this page with suggested outlines for the user to correct. Users with a PDF plan take one extra step.
- **As built (2026-12-18):** drafts save a second after each change with `If-Match`; a conflict stops saving instead of overwriting, and leaving or reloading the page saves at once. The photo notice is version 3 and the privacy notice version 4. Details in PLAN §19.7.

### ADR-139: Floor plans in the data model, and room positions on a floor
**Status:** Accepted (2026-12-17)
- **Context:** Rooms are modelled on their own, in room-local millimetres. Traced rooms need to remember where they sit so Phase 14 can join them, without changing how a room's geometry, photos or designs work.
- **Decision:**
  - **`FloorPlan`:** owned, up to 10 per project. It holds the image keys and size, SHA-256, the sanitised file name, the scale (and the points and length it came from), the rotation, the floor level and `DraftJson` (at most 64 KB, validated).
  - **`Room`:** gains nullable `PlanXMm`, `PlanYMm` and `FloorPlanId`. Deleting a plan clears the link and keeps the position.
  - **Geometry:** each traced outline is moved to start near 0,0, so geometry stays room-local and no rotation is stored.
  - **Endpoints:** create, list, get, update and delete plans, and `POST /projects/{id}/rooms/batch`, which runs in one transaction within the project's room limit. Every endpoint is owner-checked, IDOR-tested and in the security matrix.
- **Consequences:** One migration adds a table and three columns. Existing rooms have no position until Phase 14 lets the user place them, and the API and the generated types gain the new fields.
- **As built (2026-12-18):** the batch request carries each room's ceiling height in its geometry rather than in a separate field. Unknown draft fields are dropped when saved, and missing lists are refused. The plan's owner filter is a second layer behind its soft-delete filter, which goes through the owner-filtered `Projects`.

### ADR-140: One house editor for building and furnishing
**Status:** Accepted (2026-12-18)
- **Context:** A house project is a list of rooms, each furnished in its own planner. The owner wants a whole house built and furnished in one place, as Planner 5D does (behaviour only, CLAUDE.md rule 8), and chose one editor over a separate house view (2026-12-18).
- **Decision:**
  - **One editor** for house projects, built from the planner's existing parts (tool rail, 2D plan, orbit and walkthrough, ring, side bar), working over every room and floor of the house. Room projects keep the single-room planner.
  - **Storage stays per room:** rooms keep their geometry, and each room's design holds its furniture and finishes. The editor loads them into one house document in memory.
  - **One undo history** over the house document. Adding a room, moving an item between rooms, a stair, a roof or painting across rooms is one step each.
  - **Saving:** autosave and Save send only what changed, in one request (ADR-145).
  - **The engine** gets the house logic (transforms, joining, items between rooms, floors, stairs, roofs) with no Angular or Three.js, so it is unit-tested like the rest of the engine.
- **Consequences:**
  - The scene and geometry formats, their validators and the single-room planner don't change.
  - The house document can be large (50 rooms), so history steps share unchanged parts, and 3D work is limited to what changed.
  - The house editor and the room planner share components, so changes to one are tested in both.

### ADR-141: Design versions for the whole house
**Status:** Accepted (2026-12-18)
- **Context:** Designs (Current state, Proposal A…) belong to a room today. The owner chose versions that cover the whole house (2026-12-18).
- **Decision:**
  - **`HouseVersion`** (owned): name, `IsCurrentState`, outside finishes (`FinishesJson`, versioned), duplicated-from, thumbnail, times and row version. Up to 20 per house.
  - **One design per room per version** (`Design.HouseVersionId`, unique per room). Room projects' designs have none.
  - **The structure is shared** by every version: rooms, shapes, positions, walls, openings, floors, stairs and roofs. Versions differ in furniture, finishes, the outside colour and roof materials. Structure per version is a future item.
  - **Duplicate, blank, rename, delete and compare** act on the whole house in one transaction. A new room gets a design in every version (the proposals copy its first scene); a deleted room loses them all.
  - **Room-level design endpoints** refuse rooms in a house with 409.
  - **Existing houses** are migrated: current-state designs make the Current state, and proposals with the same name (case and end spaces ignored) make one version, with a copy of the current state for rooms that lack one. A house left with more than 20 versions keeps them but can't add more until it has fewer.
- **Consequences:**
  - Every scene stays a room's scene, so the validators, thumbnails and differences list are reused, now grouped by room.
  - A proposal that knocks a wall through can't be modelled yet. The owner should know this before approving.
  - The data migration is tested on copies of each case before it runs.
- **As built (2026-12-18):** existing houses move over the first time the house opens, under the project's rooms lock, not in a migration; the cases are covered by integration tests, including two tabs opening at once. Room-level rename is refused for house rooms as well, and so is accepting rooms from photos into a new design (the photo review offers a house room only Replace furniture). A house changed back to a Room project (one room at most) gets its versions' designs back as the room's own designs, and its versions and layout go.

### ADR-142: Floors, placing rooms and shared walls
**Status:** Accepted (2026-12-18)
- **Context:** Rooms are modelled in room-local millimetres with walls built outwards from the inside outline. Traced rooms keep a position (ADR-139), and other rooms have none.
- **Decision:**
  - **Floors:** levels −2 to 9 with a name and a floor-to-floor height (default the highest ceiling plus a 250 mm slab, at least 2.6 m). A ceiling can't exceed its floor's height minus the slab.
  - **Placement:** a position (`PlanXMm`, `PlanYMm`) and a turn of 0, 90, 180 or 270° (`Room.PlanRotationDeg`). Rooms without a position are laid out in a row on their floor until moved.
  - **Joining is worked out, not stored:** facing, parallel, overlapping walls with a gap no larger than the thicker wall plus 20 mm are one wall over the overlapping stretch. With no gap (traced rooms snapped together) the wall is centred on the joint. Snapping a room against an outside wall leaves a gap of exactly the wall's thickness.
  - **Openings** belong to the room they were placed from and cut through the shared wall. Painting a shared wall paints the side clicked.
  - **Rooms on one floor can't overlap** (10 mm tolerance).
- **Consequences:**
  - Nothing to keep in step when a room moves, because shared walls are recomputed.
  - Traced rooms snapped together lose half a wall's thickness along the joint, as a real plan drawn on wall centres would.
  - Free angles between rooms wait for later.
- **As built (2026-12-18):** levels −5 to 100 (the existing room limits), at most 12 floors, 2.05 to 6.5 m from floor to floor. Overlaps are refused by the editor; the server checks rooms are on the house's floors and ceilings fit, not overlaps (PLAN §20.11). Shared walls are built once, in the plain wall colour, as slabs from floor to floor.

### ADR-143: Stairs
**Status:** Accepted (2026-12-18)
- **Context:** Floors need a way up, in 3D and in the walkthrough.
- **Decision:**
  - **Types:** straight, L (quarter landing), U (half landing) and spiral, placed in a room and turned in 90° steps (15° for spiral). Width 600 to 2000 mm, direction, landing side, handrails, material.
  - **Steps follow the floor height:** risers of 150 to 220 mm, treads of 220 to 300 mm, and 2 × rise + going between 550 and 700 mm. A stair that doesn't fit its room or has no room above to arrive in is refused with the reason.
  - **The hole** in the floor above and its railing are worked out from the stair.
  - **Stored** in the house layout, at most 20 per house. Furniture can't overlap a stair, and the walkthrough climbs it.
- **Consequences:** Stairs are structure, so they are the same in every version (ADR-141). Building-code checks beyond these comfort rules are not attempted.
- **As built (2026-12-18):** a new stair is turned to fit before it is refused, and with no room selected goes in the first room on the floor where it fits. Furniture on a stair or over its opening is flagged with the overlap warnings rather than refused, as overlaps are. Whether a stair fits is checked by the editor, not the server.

### ADR-144: Roofs as placed pieces, with Cover the house
**Status:** Accepted (2026-12-18)
- **Context:** A general roof over any outline needs a straight-skeleton algorithm, which is hard to make robust. Planner 5D places roof pieces the user sizes.
- **Decision:**
  - **Pieces:** flat, shed, gable, hip and pyramid. Each is a rectangle on top of a floor, turned in 90° steps, with pitch 0 to 60°, overhang 0 to 1000 mm, ridge direction, material and colour. At most 30 per house.
  - **Cover the house** splits a floor's outline into as few rectangles as possible (up to 8) and puts a piece on each. Non-right-angled outlines get their bounding rectangle.
  - **Gable ends** are filled in the outside colour. Floors above hide the roof beneath them.
  - **Materials:** colours and two or three CC0 textures, recorded in ASSETS.md.
- **Consequences:** Where two pieces meet, their slopes cross rather than forming a valley, which looks right from most views. A full roof generator can replace Cover the house later without changing how roofs are stored.
- **As built (2026-12-18):** one roof material and colour per version (tiles, metal, slate or plain, each a colour with its own roughness and metalness); CC0 roof textures are not added yet, so there is no ASSETS.md entry. With Roofs on, the roofs up to the edited floor show.

### ADR-145: One save for the house
**Status:** Accepted (2026-12-18)
- **Context:** One editor change can touch the layout, several rooms and several designs (moving a sofa between rooms, adding a room, painting a floor). Saving them one by one could leave a house half saved, and another tab could overwrite parts.
- **Decision:**
  - **`PUT /projects/{id}/house`** takes the layout, rooms created (with client keys), changed (geometry, position, floor, name) or deleted, and the open version's changed scenes and outside finishes. Each part carries the version it was read at.
  - **All or nothing:** one transaction; any version mismatch fails the whole save with 412 and names the parts. Room deletions use the existing deletion path (photos, textures and files through the outbox).
  - **Limits:** 8 MB per request, 50 rooms, and the existing part limits (geometry 64 KB, scene 256 KB, layout 128 KB).
  - **Access:** owner-checked; every id must belong to the project or the save is refused with 404. Every part has IDOR tests, and a parallel test shows two saves can't both win.
- **Consequences:** The editor's save is one code path to test, and conflicts read like today's (reload or keep mine). The per-room endpoints remain for room projects and the room page.
- **As built (2026-12-18):** as designed, plus outside finishes at most 4 KB. The scene `PUT /designs/{id}` still accepts a house room's design (owner-checked and version-checked), which the room page doesn't use.

### ADR-146: Outdoors: the plot and its ground shared, the garden per version
**Status:** Accepted (2026-12-18)
- **Context:** Phase 15 adds the land round a house (PLAN §21). The owner chose (2026-12-18) to treat the site as structure and what is built or planted on it as design, so garden proposals can be compared.
- **Decision:**
  - **Shared (in the house layout):** the plot's outline, the ground setting (flat or sloped), the height points and the natural ground cover.
  - **Per version:** the garden: surfaces, paths, fences with gates, walls, hedges, pools, and outdoor items.
  - **Where it's edited:** the house editor's new **Outdoor** rail panel, on the ground floor, with the same undo history and save. Houses only: a Room project has no outside.
- **Consequences:** Regrading the land is not a design option: a proposal can't change the heights. A proposal that needs that changes the current state's ground, which every version then shares, as with the house's walls.

### ADR-147: The plot as an outline round the house
**Status:** Accepted (2026-12-18)
- **Context:** A plot is usually a simple shape the user knows the size of, or can trace from a site plan.
- **Decision:**
  - **First outline:** a rectangle 5 m beyond the house on every side, made when the house first opens in Phase 15.
  - **Editing:** typed width and depth; corners dragged, added and deleted, snapping to right angles and 100 mm.
  - **Limits:** 3 to 64 corners, sides of at least 1 m, no crossing edges, within 500 × 500 m.
  - **Tracing:** optional, over the Phase 13 plan image at the place its rooms came from (ADR-139).
  - **Past the plot:** anything past the boundary is warned in red, not refused.
- **Consequences:** No new upload: tracing reuses the stored plan. A plot with curved sides is drawn with more corners.
- **As built (2026-12-19):** every house gets its first plot when it next opens (not only sloped ones), 5 m past the outside of its walls. Tracing uses the newest ground-floor plan with its scale set (PLAN §21.13).

### ADR-148: Flat ground by default, slopes on request
**Status:** Accepted (2026-12-18)
- **Context:** Most plots are flat, but the owner wants hilly, mountainous and rocky sites too, chosen when the project is made (2026-12-18). A full terrain editor is a large tool of its own.
- **Decision:**
  - **The choice:** a new house asks Flat or Sloped (default Flat), and it can be changed later. Switching to flat hides the heights rather than deleting them.
  - **Shape:** a sloped ground comes from at most 400 height points (−50 to +50 m), smoothed by the engine onto a grid of at most 128 × 128 cells, identically on the web and Android.
  - **Tools:** tilt, hill, hollow, flatten and smooth only add or move points, so every result can be adjusted point by point.
  - **Under the house:** the ground is levelled at the ground floor's base, with a retaining edge where the ground rises and a plinth where it falls.
  - **Level things:** pools and decks are level and cut into or stand above the ground.
  - **Natural cover:** grass, soil, sand or rock, with drawn areas.
- **Consequences:** Terraces and retaining walls between levels are made from walls and level decks, not a terrace tool. Contours and importing survey data are future items.
- **As built (2026-12-19):**
  - heights blend the 8 nearest points (modified Shepard), so far points don't pull on the ground by the house;
  - the pad is applied when a height is read, so the ground steps at its edge;
  - hills and hollows add an outer ring of points on the existing ground (PLAN §21.13).

### ADR-149: The garden document
**Status:** Accepted (2026-12-18)
- **Context:** Garden elements are partly shapes (lawns, paths, fences, pools) and partly models (trees, furniture). Models already have a proven item shape and catalogue checks.
- **Decision:**
  - **Shapes, with limits:**
    - surfaces (outline and material; at most 200);
    - paths (centre line and width; at most 100);
    - fence, wall and hedge lines with gates (at most 100);
    - pools and ponds (at most 10).
  - **Items:** the scene item shape in house coordinates (at most 400), checked against the catalogue like furniture.
  - **Inside and out:** any catalogue item may stand outside, and an outdoor item in a room. Dropping an item on the plot outside every room moves it into the garden, keeping its place in the house.
- **Consequences:** One place holds a version's garden, so compare, copy and thumbnails treat it as one part. Indoor and outdoor items share their tools.

### ADR-150: Storing and saving outdoors
**Status:** Accepted (2026-12-18)
- **Context:** The plot and ground belong with the shared layout, and the garden with each version (ADR-146). Both must go through the one all-or-nothing save (ADR-145).
- **Decision:**
  - **The layout:** schema version 2 adds `plot` (outline, ground setting, height points, natural cover). The limit grows to 256 KB, and schema 1 is read as having no plot.
  - **The garden:** `HouseVersion.GardenJson` (schema 1, at most 512 KB, nullable, so the migration is additive).
  - **The save:** `PUT /projects/{id}/house` takes `garden`, checked against the open version's own version like the outside finishes, inside the same transaction and 412.
  - **New houses:** `POST /projects` takes `ground` (`flat` or `sloped`) for House projects only.
  - **Validation:** server and engine validate the same rules from shared fixtures (ADR-080).
- **Consequences:** No new endpoint, file or upload; the new parts are reached only through owner-filtered rows. Old clients that send schema 1 layouts lose nothing, because a missing plot is filled in on open.

### ADR-151: Outdoor catalogue and ground textures
**Status:** Accepted (2026-12-18)
- **Context:** CLAUDE.md rule 8 allows only open-licence assets. Kenney's Nature Kit (CC0, 330 models) covers trees, rocks and plants, and ambientCG (CC0) covers ground textures, as it already does for the floors (ADR-088).
- **Decision:**
  - **Category:** a new catalogue category, **Outdoor**, with about 60 to 80 items in groups: trees, shrubs and flowers, rocks, garden furniture, play, structures, pool and water, lighting, and vehicles.
  - **Models:** from Kenney CC0 kits; generated low-poly shapes for what they lack; labelled boxes as the last resort (ADR-118).
  - **Textures:** ambientCG CC0 for grass, paving, gravel, soil, sand, rock, pool tiles and concrete, built like the floor textures.
  - **Recording:** every zip is SHA-256 checked by the build script, and every asset recorded in ASSETS.md.
- **Consequences:** Outdoor items join the same catalogue, admin tools and size checks as furniture. Admins can add more through the existing catalogue upload.
- **As built (2026-12-19):**
  - 77 items: 47 Kenney Nature Kit models and 30 generated shapes;
  - ambientCG grass, soil, sand, rock, gravel, three pavings and pool tiles;
  - decking and concrete reuse the floor textures;
  - Outdoor items are never offered for a photo detection.

### ADR-152: Rooms found on a floor plan are suggestions in the tracer
**Status:** Accepted (2026-12-19)
- **Context:** the owner asked for automatic floor-plan recognition after tracing (2026-12-16). The spike (`docs/PHASE16-SPIKE.md`) found 99 % of rooms on generated plans when the scale is known, but only some or none on rendered and historic real plans, and open-plan spaces always come out as one room. Phase 9 settled the same trade-off for photos with assisted mode.
- **Decision:** **Find rooms** on the trace page, available once the scale is set, adds what it finds as traced rooms marked **Suggested**. The user keeps, edits or deletes each one; Make the rooms waits until none is unchecked. Rooms already traced win over overlapping suggestions, and a new run replaces only unchecked suggestions.
- **Consequences:** a bad result costs a few clicks, never a wrong room. Plans the recognizer can't read are traced by hand as before. The owner wasn't asked: the choice follows the Phase 9 assisted-mode decision and is easy to change.

### ADR-153: One read-only endpoint, run on our server
**Status:** Accepted (2026-12-19)
- **Context:** plans can show an address or names (ADR-139). The recognizer needs a few seconds of CPU and a few hundred MB at most.
- **Decision:** `POST /floor-plans/{id}/find-rooms` reads the stored plan and its saved scale and returns suggestions without saving them; the client saves the draft through the existing `PUT` with `If-Match`. The image is read with the hardened Magick.NET reader and handed to OpenCV as pixels, so no OpenCV decoder sees file bytes. Limits: owner-only (404), 409 without a scale, 20 runs an hour per user, 2 at once on the server (waited for up to 10 s, then 429), answers bounded by the draft's own limits.
- **Consequences:** no new table, file or job; the review happens before anything is stored; one write path keeps the 412 protection between tabs.

### ADR-154: A classical recognizer, no trained model
**Status:** Accepted (2026-12-19)
- **Context:** no open-licence floor-plan model or dataset we can ship was found (the best-known dataset, CubiCasa5k, is for non-commercial use), and training our own needs labelled plans. OpenCvSharp is already shipped (Phase 9).
- **Decision:** the spike's method in `PlanRecognizer`: ink runs for wall thickness within 60–400 mm of the user's scale, solid and double-line readings, gaps bridged along wall lines, enclosed free spaces as rooms, openings typed by swing arcs and frame lines. Thresholds are pinned by tests on generated plans drawn in the test project.
- **Consequences:** fast (about a second on the server CPU), explainable and deterministic. It reads plans drawn for building well and coloured sales plans poorly. A trained model could replace it behind the same endpoint later.

### ADR-155: Suggested rooms in the draft
**Status:** Accepted (2026-12-19)
- **Context:** suggestions have to survive a reload and another device until checked, like any traced room (ADR-139).
- **Decision:** `TracedRoomDraft` gains an optional `suggested` flag (false by default). The draft stays at schema version 1 because the field is additive and old drafts read unchanged. The engine's `mergeSuggestions`, `keepSuggestion`, `keepAllSuggestions`, `removeSuggestions` and `uncheckedSuggestions` hold the rules; the server only validates the flag's type.
- **Consequences:** the existing autosave, 412 handling and batch room creation work unchanged; the batch endpoint never sees the flag.
- **As built (2026-12-19):** the API always sends the flag; the stored draft's serializer leaves it out when false, so older drafts store unchanged. The tracer has no general undo, so a run gets its own one-step Undo Find rooms (PLAN 22.8).

### ADR-156: Finding rooms is a change to the photo notice
**Status:** Accepted (2026-12-19)
- **Context:** photo notice version 3 covers floor plans and says nothing reads or analyses them. Find rooms reads a stored plan on our server when the user presses it. ADR-116 settled the same question for rooms from photos: analysis is something the photo notice must describe, and changing what it promises means asking again.
- **Decision:** photo notice 4 and privacy notice 5 describe Find rooms (only when pressed, on our own server, open-licence software, never sent to an outside AI service or used to train AI, nothing saved until the suggestions are kept). `POST /floor-plans/{id}/find-rooms` requires current photo consent after the ownership check (403 `photo_consent_required`), and the apps ask with a plan-reading wording in the existing consent dialog and sheet.
- **Consequences:** everyone is asked once to agree again before their next upload, photo job or Find rooms, and signed-in users are asked to read the notice again (ADR-104). The new wording joins the lawyer review with the rest of the notice.

### ADR-157: The house editor's panels are tiles, its toolbar one bar with menus, and everything can be removed
**Status:** Accepted (2026-12-24)
- **Context:** the owner added a door and a window in the house editor and found no way to remove them. On the plan they couldn't be selected at all, Delete ignored them in every view, and the Remove button was at the bottom of a long side bar. They also found Build "just a list" and too much on screen at once, and asked for picture tiles, clear spacing between categories and a panel that expands, as in Planner 5D (behaviour only; CLAUDE.md section 0 rule 8), while keeping the floor, roof and wall controls.
- **Decision:**
  - **Removing.** Doors and windows are buttons on the plan, by pointer, touch and keyboard. "Remove door" (or window, or doorway) is the first thing in the side bar and in the action ring, and Delete or Backspace removes the selected opening, stair, roof, room (after its question) or garden object. The plot can't be deleted, and Walk ignores the key. (Walls couldn't be either; ADR-163 changed that.)
  - **Tiles.** Build, Outdoor, Furnish, Finishes and My items share one tile look (`panel-tiles.scss`). A room shape is added with one press; its name and lengths are on an Exact size page or in the side bar afterwards. Doors, windows, stairs, roofs and construction items are in Build, and a door goes in the selected wall, else the selected room, else the floor's only room. Outdoor is a home of tiles, each opening a page. The drawings are our own SVG; doors and windows are drawn from the front, because on the plan the windows all look the same.
  - **Widen the panel**, as the room planner already had.
  - **One toolbar.** The floors bar is gone. Floors (tabs, add, height, remove), Show (walls, roofs, floors above, evening light), Versions (open, new, compare, rename, delete) and More (export, units) are menus, the same on a phone.
- **Consequences:** less on screen, and one more press to change floor or hide the roofs. A menu stays open while its switches are used, and closes with Escape or a press outside it.

### ADR-158: Walls drawn inside a house's rooms belong to one room, and the wizard's preview only looks
**Status:** Accepted (2026-12-24)
- **Context:** the owner couldn't find Draw walls. The single-room planner has it (ADR-130), but the house editor, which opens every house room since Phase 14, never did, and its plan didn't show such walls. In the room wizard, pressing on furniture started a drag the wizard ignores, so the preview often wouldn't turn.
- **Decision:** the house editor draws walls on the plan as the room's own interior walls, so the saved format and the server don't change. The wall's room is the one the line sets off into; a line that leaves it is refused with a message, as is a drag or a length that would. Each wall is one undo step. The 3D view gets a look-only mode, used by the wizard, where every drag orbits, with turn buttons and arrow keys as well.
- **Consequences:** a wall across two rooms is drawn as two. Splitting a room into two named rooms is still done by adding a room, not by drawing a wall. In 3D an inside wall can be selected but not dragged; it moves on the plan.

### ADR-159: Existing projects open in the editor, and the room page is only a step of creating one
**Status:** Accepted (2026-12-24)
- **Context:** the owner asked for the room page to go from the way into an existing project, to stay only while creating one, and to lose its designs and photos.
- **Decision:** a room on the project page links to its editor (the house on that room, or a single room's current design). The room page follows creating a single-room project or a house's first room, and shows only the floor, the name and the three ways to start. A single room's designs moved to its project page. Photos moved to `/rooms/:id/photos` behind each room's camera button, with the same upload, consent, wall tags and delete.
- **Consequences:** photos are personal information that people must be able to see and delete one at a time (CLAUDE.md section 7), also when rooms from photos is switched off, so they keep a page of their own rather than living only in that flow. Old links to `/app/rooms/:id` still work. The API doesn't change.

### ADR-160: The web app signs out after 10 minutes without activity
**Status:** Accepted (2026-12-24)
- **Context:** the owner noticed that a session never ends and asked for 10 minutes of inactivity, or something better. The web app refreshed its session on a timer, so an open page stayed signed in for up to 30 days, and a closed one for 14. The projects hold photos of people's homes, and the web app may be open on a shared computer.
- **Decision:**
  - **10 minutes, with a warning at 9.** The warning counts down and offers Stay signed in and Sign out now. While it shows, only Stay signed in or Escape keeps the session; moving the mouse does not.
  - **What counts as activity:** pointer, wheel, touch, keys and typing, in any tab. API calls, polling, autosave and refreshes do not. The clock is the computer's own, so a page that slept past its limit signs out as soon as it wakes, and the click that woke it does nothing.
  - **Tabs share one limit** through a BroadcastChannel that carries times and outcomes only. Signing out in one tab, by any route, signs out the others.
  - **Signing out** saves the open page (at most 5 s), revokes the session on the server (at most 3 s), and goes to sign-in with a way back to the same page. The page stays covered meanwhile, and "Leave without saving?" is not asked, because nobody is there to answer. What could not be saved is said in the warning and on the sign-in page.
  - **The server enforces its own limit.** A web refresh token lasts 15 minutes without use (`Auth:WebRefreshSlidingMinutes`, 15 to 60), also for tokens issued under the old 14 days. The page refreshes on activity once its session is 4 minutes old, so refreshes of someone who is active or answers the warning are at most 14 minutes apart (4 + 10). The timer refresh is gone on the web.
  - **Android is unchanged:** 14 days, on a personal device behind its own lock screen.
- **Consequences:** someone who reads or watches for 10 minutes without touching anything has to answer the warning. Uploads hold the sign-out off (added 2026-12-25 on the owner's answer): while a photo or floor plan is being sent the limit moves on, for at most 30 minutes after the person last did something, so an upload that hangs can't keep a session. A computer that slept past the limit signs out all the same. Other work still running at the limit stops. Closing the browser and coming back within 15 minutes of the last refresh still finds the session. An active page refreshes about every 4 minutes instead of 9, so a refresh whose answer is lost on a bad connection, which signs the device out (ADR-013), is a little more likely.

### ADR-161: The path is a bar joined to the header, drawn as rooms and doors
**Status:** Accepted (2026-12-24)
- **Context:** the owner disliked the gap between the header and the path to the project, and found that part of the page bland. The path was a small line of grey text, repeated in each page's own markup.
- **Decision:**
  - **One component** (`sc-path-bar`), directly under the header on the project, room, photos, plan, design, house and compare pages. Each step is a room with an icon, and between the steps is a floor plan's door symbol. The current page is the lit room, in the heading typeface with a sage line under it.
  - **Motion:** a door swings open only for a step that is new since the previous page, and not at all with `prefers-reduced-motion`.
  - **The header is full width,** so the wordmark lines up with the path and the editors. The active link has the same sage line, and Projects is marked on every page inside a project (`aria-current="page"` on the list itself, `"true"` inside).
  - **The editors use the space gained:** the canvas height comes from `--sc-editor-offset`, which the web sets and Android leaves at its default.
- **Consequences:** a new page inside a project passes its steps to the bar instead of writing its own path. On a phone the first step is only an icon, and the middle names shorten before the current one does.

### ADR-162: A stair finds its own floor, room and place, and messages show over the view
**Status:** Accepted (2026-12-25); amended by ADR-167
- **Context:** the owner added a second floor, pressed a stair and nothing happened. Adding a floor moves to it, and there the stair tiles were disabled, because nothing was above. Elsewhere a stair was tried only in the middle of one room, and the refusal was written under the view, below the fold.
- **Decision:**
  - **Which floor.** A stair starts on the edited floor. On the top floor, or on one with no rooms, it starts on the floor below and comes up to it. The editor then shows the floor the stair stands on and says so.
  - **Where.** The selected room is tried first, then the others, in every quarter turn and at stops across the room, nearest the middle first. A place clear of furniture on both floors wins.
  - **What is missing.** The tiles are always enabled. If the stair can't be added, a message says why and has a button for the one step that would do it: a room above (with its floor if needed) and the stair together, another type of stair that fits, or a first room on the floor. The room and the stair are one undo step.
  - **Messages** lie over the top of the view in the house editor and the room planner. They take no height, so the view doesn't move under the pointer, and they stay below the page header when it scrolls.
- **Consequences:** a room added for a stair copies the outline of the one below and is called Landing, to be resized or renamed. A message covers a strip at the top of the view until it is closed or the next edit is made. The saved format and the server don't change.

### ADR-163: One of a room's own walls can be removed, and is stored as an opening as big as the wall
**Status:** Accepted (2026-12-25); amends ADR-157; amended by ADR-165, which makes one room of two when the wall between them goes
- **Context:** the owner couldn't delete walls, nor doors and windows in some places. ADR-157 left a room's own walls out, because a room is a closed outline: its floor, its area, the furniture's limits and shared walls all come from it.
- **Decision:**
  - **The outline stays and the wall goes.** A removed wall is a plain doorway as wide as the wall and as high as the ceiling. The saved format and the server's checks already accept that, so nothing is migrated. It is drawn as a dashed line on the plan and a flat strip on the floor in 3D, and nothing is built there.
  - **Put the wall back** removes that opening. The wall's doors and windows went with it, and only Undo brings those back.
  - **It stays removed.** Resizing the room, moving a corner, changing the ceiling, and splitting or joining the wall keep it open from end to end and to the ceiling.
  - **Between two rooms** (only where they can't become one, ADR-165) the stretch they share opens for both, and the neighbour's doors and windows in it go too, in one undo step. Furniture is dragged through without catching on it and may stand across the line without a warning, and Walk goes through.
  - **Remove is the same everywhere:** in the side bar, the action ring and the Delete key, in Plan and 3D, in the house editor, the room planner and the floor-plan editor. A selected room lists its doors, windows and removed walls, because 3D hides the walls nearest the camera. In Walk the key only says where to go.
  - **A door or window just added is selected**, in the room planner as in the house editor. The wall used to stay selected there, so Delete would have taken the wall instead of the new window.
- **Consequences:** someone who makes a plain doorway exactly as big as its wall gets a removed wall.  A room project's only room is deleted with its project, and the planner says so.

### ADR-164: What is dragged stays under the pointer
**Status:** Accepted (2026-12-25)
- **Context:** the owner found that things "drag a little" when moved. Several causes added up: the side bar opened at the press and re-framed the view; the item moved across the floor's plane although it was grabbed higher up; walls held it from 150 mm away; the first 6 pixels were swallowed and then jumped; a release outside the canvas was missed; and every step rebuilt more than the item.
- **Decision:**
  - **The side bar waits.** It never opens or closes while a button or finger is down in the view, and doesn't open for an item just dragged, on a phone either, where it would cover the item. A click or tap on the item opens it. The action ring shows after the drag.
  - **The grabbed spot stays under the pointer:** the item moves across a level plane at the height where it was grabbed, or at its own height when the view is nearly level. Outdoors that plane follows the ground.
  - **Walls hold less.** While dragging, a wall takes an item 60 mm away inside the room, still 150 mm past the wall. An item turned by a wall it only passes gets its own turn back.
  - **A drag starts after 3 pixels with a mouse**, 6 with a finger, and the canvas captures the pointer. A drag that is cancelled or loses its button ends once, where it last was.
  - **A step redraws only what changed.** Other rooms, the garden and their warnings keep what they had.
- **Consequences:** a new item's sizes are one click further away after dragging it. Snapping by hand needs a slightly closer aim; dropping from the catalogue and pushing an item into a wall still use 150 mm.

### ADR-165: Removing the wall between two rooms makes them one room
**Status:** Accepted (2026-12-25); amends ADR-163
- **Context:** ADR-163 left two rooms with an opening between them. Asked, the owner chose one room.
- **Decision:**
  - **The bigger room stays** (the selected one if they are the same size), with its id, name, floor, ceiling and position. A room that is already saved is never merged into a new one, whatever their sizes, because its photos need a room the server knows.
  - **The other joins it:** outline, doors and windows (except those in the wall that went), inside walls, wall paint, furniture and dimension lines, all where they stood. The new room has the higher of the two ceilings. The strip where the wall stood becomes floor. The part of a longer wall that the rooms didn't share stays.
  - **Other walls the two rooms shared become walls inside the room.** A wall with two rooms along its other side makes one room of all three, and the wall between those two stands inside it.
  - **When it can't be done, the wall is opened as in ADR-163 and the message says why:** another shared wall has a door or window (a wall inside a room can't hold one), one room would have more than 200 items, or the outlines don't meet cleanly.
  - **One undo step**, also after a save. Undo then saves the room that had gone as a new room.
  - **The save carries what the editor doesn't hold.** `PUT /projects/{id}/house` takes `merges`: which room went into which, how it was turned and moved, and what its walls are called now. In the same transaction the server moves its photos, wall tags and wall photos, and its furniture and paint in every other version. If a version would have too many items the whole save is refused (409 `rooms_do_not_merge`).
  - **Photo files stay where they are**, under the room they were uploaded to, so deleting a room now goes by its photos as well as its folder.
- **Consequences:** other versions show the merged room too, because every version shares the rooms (ADR-141). After an undo that follows a save, the photos stay with the room that stayed, the room that came back has the open version's furniture in every version, and other versions keep the furniture that was moved. The merged room keeps one floor finish. Deleting a room, saving and undoing used to fail, because the editor sent the old id as the new room's key; it now sends a short one.

### ADR-166: Deleting a project is for good
**Status:** Accepted (2026-12-25); amends ADR-073 and ADR-074
- **Context:** the owner doesn't want a "Recently deleted" list: once a project is deleted it should be gone.
- **Decision:**
  - `DELETE /projects/{id}` removes the project and everything under it in one transaction, and queues the deletion of its files. The apps ask once first and say it can't be undone.
  - The restore endpoint, the `deleted` filter, `deletedAt` in the response, and Undo and "Recently deleted" in both apps are gone.
  - Projects that were already marked as deleted are erased by the daily purge job on its next run, whatever their age. The owner chose this for every account. The column and its query filter stay, so such a row never shows before the job reaches it.
- **Consequences:** a mistaken delete can't be taken back in the app, only from a database backup. Personal data goes at once instead of within 30 days (POPIA). Files go when the outbox next runs, normally within a minute.

### ADR-167: A stair goes in any room, and brings its landing
**Status:** Accepted (2026-12-25); amends ADR-162
- **Context:** the owner still couldn't join the ground floor to the first floor, or turn a stair. The house had one room upstairs, over one of three rooms below, so a stair fitted in that room only. A quarter turn was refused whenever the turned stair crossed a wall where it stood.
- **Decision:**
  - **A landing comes with the stair.** Where nothing is above the chosen room, the stair is added with a room called Landing over it: a copy of the room below, or a smaller rectangle round the opening if other rooms upstairs are in the way. The floor is added too if there is none. It is all one undo step, and a message says what was added.
  - **Turning finds room.** Turn (side bar, ring, Q and E) goes to the next quarter turn that fits, moved to the nearest place where it does.
  - **Dragging works in Plan and 3D.** The stair follows the pointer freely. On release it goes to the nearest place that fits, in any room, with a landing if needed; if there is none it goes back and a message says why.
  - **The plan shows the way up** with an arrow, so a stair turned right round (all that fits in a narrow hall) looks turned.
- **Consequences:** a stair can add a room the user didn't draw. It is an ordinary room, to be resized, renamed or removed. The saved format and the server don't change.

### ADR-168: Projects are exported on the user's device, as PDF, Word or images
**Status:** Accepted (2026-12-25)
- **Context:** the owner wants to hand a finished project to others: 3D views of the outside and of three or four standout rooms, and plans an architect can use.
- **Decision:**
  - **Made on the device.** Nothing is sent to the server, so no new endpoint, storage or personal data. The PDF writer (jsPDF), the Word writer (docx), ZIP (fflate) and Three.js each load only when an export needs them, and `check-initial-bundle.mjs` fails the build if one reaches the first page.
  - **One drawing, every format.** The planner engine lays each plan out as a sheet: polygons, lines and text in paper millimetres. The PDF writes it as vectors and real text. Word and the images draw it on a canvas.
  - **Plans are to scale.** The largest standard scale that fits is used (1:20 to 1:2500; 1:24, 1:48, 1:96 and so on in feet and inches). The PDF has them on A3 and Word on A4 (the owner's choice). Walls are cut and filled, doors show their swing, stairs their direction, and there are wall lengths, room sizes and areas, numbered doors and windows, overall sizes, a scale bar and a title block. A house with a plot has a site plan. A list of all rooms, doors and windows follows.
  - **Pictures.** The outside from two corners, each floor from above, and the four most furnished or largest rooms, each from the corner with the best view. The user can tick others. They are taken on a canvas of their own, so the editor's view doesn't move.
  - **Images** are PNG: one alone, several in a ZIP.
  - **Fonts.** The PDF embeds Inter and Fraunces (OFL). A page with a name in a script they lack is drawn as an image with the device's fonts.
  - jsPDF's optional HTML features (html2canvas, dompurify, canvg) are never used, so both apps' builds mark them external and don't ship them.
- **Consequences:** an export shows the version as it is on screen, saved or not. A slow phone takes longer, and a device without WebGL gets the plans only, with a message. The drawings show what the user measured, not a survey, and say so in the title block. Word can't hold the plans as vectors in every version, so there they are pictures of about 280 dots per inch.
- **Also:** on a flat plot the background ground was drawn over a pool's water in every 3D view. A pool's opening is now marked in the stencil buffer and the ground leaves it out.
