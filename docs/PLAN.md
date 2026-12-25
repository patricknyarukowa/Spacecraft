# Spacecraft: Project Plan

> Status: **Phase 12 (planner tool rail, Build and Furnish menus, interior walls, wall and room selection) built and verified, awaiting the owner's approval.** Written 2026-11-30, updated 2026-12-16. Plan approved 2026-12-01.
> This plan refines `CLAUDE.md`, which remains the brief. Decisions referenced as **ADR-nnn** are recorded in [`DECISIONS.md`](DECISIONS.md).

---

## 1. Vision

You stand in an empty bedroom of the house you just bought. You take six photos on your phone, one per wall plus two corners. That evening, on your laptop, you trace the room: four walls, 3.62 m by 4.10 m, a 2.7 m ceiling, a door on the south wall and a window on the east. The photos sit in a strip beside the plan, each tagged with the wall it shows. Spacecraft extrudes the room into 3D. You place a bed, wardrobe and desk from the catalogue so the model matches the photos, and save it as **"Current state."** Then you duplicate it as **"Proposal A,"** paint the feature wall sage, swap the carpet for oak, and move the bed under the window. Pressing **Compare** shows the two side by side with their cameras moving together. You export a PNG and send it to your partner.

The product should feel like a premium interiors studio. It is quiet and confident, with generous whitespace, editorial serif headings and one muted sage accent. The UI steps back so the user's rooms and paint colours carry the visual weight.

### Guiding principles

1. **The room is the hero.** Chrome is minimal, neutral and collapsible. Colour in the UI is rare, so paint colours read clearly.
2. **Real dimensions first.** All geometry is in millimetres and set by the user. Photos are references, not sources of truth (ADR-018).
3. **One geometry contract.** Every reconstruction method produces the same `RoomGeometry`, so the planner never knows where geometry came from.
4. **Secure by construction.** Deny by default, ownership enforced in the data layer, and nothing from the user is trusted, especially files.
5. **Shared engine, native shells.** Planner logic is pure TypeScript shared by both apps. Each app keeps platform-appropriate screens (ADR-024).
6. **Fast on a mid-range phone.** Render on demand, use compressed assets, lazy-load Three.js, and dispose everything.

---

## 2. Architecture overview

```mermaid
flowchart LR
  subgraph Clients
    W["Web app<br/>Angular 22 (zoneless, signals)"]
    M["Android app<br/>Ionic 9 + Capacitor 8"]
  end
  subgraph Platform["Azure (prod) / Docker + local disk (dev)"]
    API["Spacecraft.Api<br/>ASP.NET Core 10<br/>(also serves the web SPA in prod)"]
    SQL[("SQL Server 2025 / Azure SQL")]
    BLOB[("Blob Storage<br/>local disk in dev")]
    KV["Key Vault<br/>user-secrets in dev"]
    MAIL["Email: Azure Communication Services<br/>Mailpit in dev"]
  end
  HIBP["HIBP range API<br/>(fixed host, allow-listed)"]

  W -- "same origin · Bearer + HttpOnly refresh cookie" --> API
  M -- "HTTPS · CORS · Bearer + refresh token in body" --> API
  API --> SQL
  API --> BLOB
  API --> KV
  API --> MAIL
  API -- "5-char SHA-1 prefix only" --> HIBP
  W -. "short-lived signed URL" .-> BLOB
  M -. "short-lived signed URL" .-> BLOB
```

**Key topology decisions**

- **Same-origin web hosting (ADR-011).** In production the API serves the built Angular app from `wwwroot`. In development the Angular dev server proxies `/api`, `/media` and `/health` to Kestrel. The browser therefore only ever talks to one origin, so the refresh cookie can be `SameSite=Strict`, CSRF uses the standard Angular/ASP.NET Core XSRF pair, and a per-request CSP nonce can be injected into `index.html`.
- **CORS is only for the Android app.** The allow-list is `https://localhost` and `capacitor://localhost` (reserved for future iOS), and **no credentials are allowed**. Mobile never uses cookies.
- **Files are never served by path.** Clients receive short-lived signed URLs: an HMAC-signed `/media/...` URL locally, or a user-delegation SAS on Azure (ADR-019).

---

## 3. Repository layout

```
/apps
  /web                    Angular web app (landing, auth, dashboard, projects, planner, admin)
  /web-e2e                Playwright E2E
  /mobile                 Ionic Angular + Capacitor (Android); /mobile/android is the native project
/libs
  /shared
    /ui                   design tokens (CSS custom properties), base styles, Ionic theme map,
                          primitives: button, field, card, dialog, sheet, toast, badge, table, empty-state
    /models               generated API types (openapi-typescript) + RoomGeometry/SceneDocument schema types
    /data-access          ApiClient, AuthService, TokenStore (web/mobile impls), interceptors, guards
    /util                 units (mm ⇄ imperial), formatting, ids, small pure helpers
  /projects/state         headless SignalStores for projects/rooms/photos/designs (shared by both apps)
  /admin/state            headless stores for the admin console (web only)
  /planner
    /engine               framework-agnostic TS: geometry, snapping, units, collision, undo history (static imports)
    /three                Three.js room builder and scene host (dynamic imports only, ADR-083)
    /feature              Angular planner UI: canvas host, toolbars, panels, catalogue, paint, floors, 2D plan
    /floorplan            Angular 2D floor-plan editor (SVG), photo reference panel, wall textures, 3D preview
/fixtures
  /room-geometry          cases.json: shared validator cases read by the C# and TS test suites (ADR-080)
/server
  Spacecraft.slnx
  Directory.Build.props, Directory.Packages.props   (global.json and .editorconfig live at the repo root)
  /src
    Spacecraft.Api              endpoints (feature folders), middleware, DI composition, static SPA hosting
    Spacecraft.Application      use-case handlers, validators, DTOs, ports (IFileStorage, IImageProcessor…)
    Spacecraft.Domain           entities, value objects, enums, invariants, geometry/scene schema records
    Spacecraft.Infrastructure   EF Core, Identity, JWT, storage, Magick.NET pipeline, email, HIBP, jobs
  /tests
    Spacecraft.Domain.Tests
    Spacecraft.Application.Tests
    Spacecraft.Api.IntegrationTests   WebApplicationFactory + Testcontainers SQL Server
  /seed                        catalogue GLBs/thumbnails + room templates (processed, open licence)
  project.json                 Nx wrapper targets: build, test, lint, serve (ADR-006)
/assets-src                    raw downloaded assets + gltf-transform pipeline script (not shipped)
/docs                          PLAN, DECISIONS, SECURITY, API, PRODUCTION, ANDROID-RELEASE
/scripts                       dev-up.ps1, dev-down.ps1, seed-admin.ps1, gen-api-types.ps1,
                               process-assets.ps1, reset-db.ps1
/.github                       workflows/ci.yml, dependabot.yml, CODEOWNERS
docker-compose.yml             sqlserver, azurite (optional profile), mailpit
ASSETS.md                      licence + attribution for every third-party asset
```

**Nx module-boundary tags** (enforced by `@nx/enforce-module-boundaries`):

| Tag | May depend on |
|---|---|
| `type:app` | anything below |
| `type:feature` | `state`, `data-access`, `ui`, `engine`, `models`, `util` |
| `type:state` | `data-access`, `models`, `util` |
| `type:data-access` | `models`, `util` |
| `type:engine` | `models`, `util` (**no Angular**) |
| `type:ui` | `util` |
| `type:models`, `type:util` | nothing internal |
| `scope:admin` | only imported by `apps/web` |

This rule set, combined with lazy routes, guarantees Three.js never enters the landing or auth bundles.

---

## 4. Backend design

### 4.1 Layers

| Project | Contains | References |
|---|---|---|
| **Domain** | Entities (`Project`, `Room`, `Photo`, `WallTexture`, `Design`, `CatalogueItem`, `RoomTemplate`, `AuditLog`), value objects (`RoomGeometry`, `SceneDocument`, `Dimensions`, `HexColour`), enums, invariants (for example "a room has exactly one current-state design" and "geometry polygon is simple and closed") | nothing |
| **Application** | One handler class per use case (`CreateProjectHandler`, `UploadPhotoHandler`…), FluentValidation validators, request/response DTOs, ports (`IAppDbContext`, `ICurrentUser`, `IFileStorage`, `IImageProcessor`, `IGlbValidator`, `IEmailSender`, `IBreachedPasswordChecker`, `IAuditLogger`, `IRoomReconstructionProvider`; time comes from the built-in `TimeProvider` (ADR-041)), a small `Result<T>`/`Error` type | Domain |
| **Infrastructure** | `AppDbContext` (Identity + entities + configurations + migrations), `JwtTokenService`, `RefreshTokenService`, `LocalFileStorage`/`AzureBlobFileStorage`, `MagickImageProcessor`, `GlbValidator`, `SmtpEmailSender`/`AcsEmailSender`, `HibpBreachedPasswordChecker`, background jobs | Application |
| **Api** | Minimal-API endpoint groups per feature, endpoint filters (validation, antiforgery-when-cookie), exception→ProblemDetails, security headers + CSP nonce middleware, rate-limiter policies, Serilog, OpenAPI + Scalar (dev only), SPA static hosting | Application, Infrastructure (composition only) |

There is no MediatR and no AutoMapper, because both are now commercially licensed (ADR-008). Endpoints inject their handler directly. Mapping is explicit code. Handlers return `Result<T>`, and one helper maps errors to `ProblemDetails`: `NotFound`→404, `Validation`→400, `Conflict`→409, `Forbidden`→403, `PreconditionFailed`→412.

### 4.2 Request pipeline (order matters)

1. `UseForwardedHeaders` (known proxies only, prod)
2. Exception handler → RFC 9457 ProblemDetails (no stack traces outside Development)
3. HSTS + HTTPS redirection (outside Development only; ADR-060)
4. Security headers + CSP nonce generation (§4.8)
5. Serilog request logging (path template, status and elapsed time only; no query strings for `/media`)
6. Static assets (SPA, prod) with `MapStaticAssets`
7. CORS (Capacitor origins, no credentials)
8. Authentication (JWT bearer) → `OnTokenValidated` checks the user's status and security stamp (ADR-015)
9. Rate limiter (after authentication, so per-user partitions see the user; ADR-057)
10. Authorization: **fallback policy = authenticated full-session user** (deny by default). Public endpoints opt out with `.AllowAnonymous()`. `/api/v1/admin/*` requires the `Admin` policy.
11. Antiforgery (validated only where the refresh cookie is the credential)
12. Endpoints → `MapFallbackToFile("index.html")` for SPA routes (prod)

### 4.3 Authentication and sessions

**Identity** runs on `AddIdentityCore<AppUser>()` with Guid keys, roles, PBKDF2 (Identity v3 defaults, 100k+ iterations, HMAC-SHA512), email confirmation required, and unique email. We issue our own tokens rather than using `MapIdentityApi`, because its opaque bearer tokens don't give us rotation-chain reuse detection (ADR-012).

| Token | Details |
|---|---|
| **Access token** | JWT, HS256 with a ≥256-bit key from secrets (key-id header to allow rotation). Lifetime 10 min. Claims: `sub`, `jti`, `role`, `sstamp` (hash of the security stamp), `sid` (refresh family id), `iss`, `aud`, `iat`, `nbf`, `exp`. No email or name. Validation covers issuer, audience, lifetime (30 s clock skew), signing key and algorithm pinning. |
| **Refresh token** | 32 random bytes, base64url, stored as **SHA-256 hash** only. Sliding 14 days (web: 15 minutes since ADR-160), absolute 30 days per family. Rotated on every use (`ReplacedById` chain). **Reuse of a rotated token revokes the entire family**, writes an audit entry and logs a security warning. No grace window (ADR-013). |
| **Password-change token** | When `MustChangePassword` is set, login returns no session. It returns a 5-minute JWT with `scope=pwd-change`, accepted only by `POST /auth/change-password`. |

**Web flow.** The access token lives only in a signal in memory. The refresh token is a cookie named `__Secure-sc_rt` with `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth`. At bootstrap the app calls `GET /auth/csrf`, which sets the antiforgery cookie plus a readable `XSRF-TOKEN` cookie, then `POST /auth/refresh` to restore the session silently. Angular's built-in XSRF support sends `X-XSRF-TOKEN`, and the server validates antiforgery on `refresh` and `logout`. Concurrent refreshes across tabs are serialised with the **Web Locks API** so a strict no-grace rotation never logs the user out by accident.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (Angular)
  participant A as API
  participant D as SQL
  B->>A: POST /api/v1/auth/login {email, password, client:"web"}
  A->>D: verify password, lockout, status, email confirmed
  A->>D: insert RefreshToken(hash, familyId)
  A-->>B: 200 {accessToken, expiresIn, user} + Set-Cookie __Secure-sc_rt (HttpOnly, Strict, Path=/api/v1/auth)
  Note over B: access token held in memory only
  B->>A: GET /api/v1/projects (Authorization: Bearer …)
  A-->>B: 200
  Note over B: ~60 s before expiry, or on 401
  B->>A: POST /api/v1/auth/refresh (cookie + X-XSRF-TOKEN)
  A->>D: find by hash → valid? rotate (revoke old, insert new, ReplacedById)
  alt token already rotated (reuse)
    A->>D: revoke whole family + audit
    A-->>B: 401 (session ended)
  else ok
    A-->>B: 200 {accessToken} + new cookie
  end
```

**Mobile flow.** Login is sent with `client:"mobile"`, and the response body carries the refresh token. It is stored with `@aparajita/capacitor-secure-storage`, which uses the Android Keystore (never Preferences or localStorage). Refresh sends the token in the body. Because there are no cookies there is no CSRF surface and no CORS credentials.

**Deactivation is effective immediately.** It revokes all refresh tokens and rotates the security stamp. Access tokens carry `sstamp`, and `OnTokenValidated` compares it with the current value through a 30-second memory cache, which is evicted locally on change. Any outstanding access token therefore dies within about 30 s worst case, and immediately on the same instance.

**Lockout.** Identity locks the account after 5 failures. A custom escalation doubles the lockout duration for each consecutive lockout (15 min → 30 → 60…, capped at 24 h) and resets after a successful login. Every auth failure returns the same generic message with similar timing. Unknown emails still run a dummy hash so timing doesn't leak whether an account exists.

**Password policy.** Minimum 12 characters, maximum 128, no composition rules. A custom `IPasswordValidator` checks breaches with the HIBP k-anonymity range API (with `Add-Padding: true`) and falls back to a bundled common-password list (SecLists, 12+ character entries) if HIBP is unreachable (ADR-031, ADR-056).

**Admin seeding.** On startup, if `Seed:Admin:Email` and `Seed:Admin:Password` are configured and no active admin exists, the seeder creates the admin with a confirmed email and `MustChangePassword = true`. The step is idempotent. `scripts/seed-admin.ps1` writes the values to user-secrets.

**Admin invariants** (Domain plus a serializable transaction): an admin can't deactivate or demote themselves, and an operation that would leave zero active admins is rejected.

### 4.4 Ownership enforcement (IDOR defence)

- Every user-owned entity carries a denormalised **`OwnerId`** (`Project`, `Room`, `Photo`, `WallTexture`, `Design`), set from the parent when it's created and never from client input.
- EF Core 10 **named query filters**: `"Owner"` (`e.OwnerId == currentUser.Id`) and `"SoftDelete"` (`DeletedAt == null`). Admin and job code must opt out explicitly with `IgnoreQueryFilters(["Owner"])`, which is easy to grep in review.
- Handlers still load the parent through the filtered set before creating children, so a foreign `projectId` yields **404, never 403** and doesn't reveal that the resource exists.
- Integration tests cover every user-owned endpoint with "user B attempts it on user A's resource" and expect 404 with no side effects. Every admin endpoint is tested as a normal user (expect 403) and anonymously (expect 401).

### 4.5 File upload pipeline (photos)

One file per request. The client uploads up to 3 in parallel with progress. Processing is synchronous (ADR-020).

1. **Limits.** The endpoint's request body limit is 16 MB, the file limit is 15 MB, and the multipart section count is limited. The rate limit is 60 uploads/min/user. Consent must be recorded (see §4.10).
2. **Magic-byte sniff** of the first 32 bytes:
   - JPEG: `FF D8 FF`
   - PNG: `89 50 4E 47 0D 0A 1A 0A`
   - WebP: `RIFF????WEBP`
   - HEIC/HEIF: `ftyp` with brand `heic|heix|heim|heis|mif1|msf1`

   Extension and Content-Type are ignored except for logging mismatches.
3. **Malware hook.** `IMalwareScanner.ScanAsync(stream)`. A no-op in dev. The production options (quarantine container + Defender for Storage) are documented in SECURITY.md.
4. **Ping before decode.** Magick.NET reads only the header for dimensions. The file is rejected if either side is over 12,000 px or the total is over 50 MP (decompression-bomb guard).
5. **Hardened decode** (ADR-010):
   - The coder is set **explicitly** from the sniffed type (`MagickReadSettings.Format`), never auto-detected.
   - A global `policy.xml` allow-lists only the JPEG, PNG, WEBP and HEIC coders.
   - `ResourceLimits` cap memory, area, width, height and time, and set disk to 0.
6. **Normalise.** Auto-orient from EXIF, convert to sRGB, **strip all profiles and metadata** (EXIF, GPS, XMP, IPTC) and downscale the long edge to 4096 px.
7. **Re-encode.** The main image is WebP q82 and the thumbnail is WebP q75 at 480 px long edge. Each output gets a SHA-256 hash.
8. **Store** under a generated key, `users/{owner}/projects/{project}/rooms/{room}/photos/{photoId}/{main|thumb}.webp` (ADR-071). Deleting a photo, room, project or account is one prefix deletion. The user's filename is never part of a path. The original filename is sanitised (strip path and control characters, NFC, max 100 chars) and kept for display only.
9. **Persist** the `Photo` row. Write a structured log (user id, detected type, byte size, dimensions, outcome). Rejections are logged with a reason code and no filename.

**Serving.** `GET /photos/{id}` checks ownership through the query filter and returns metadata plus signed URLs with a 5-minute TTL. The `/media/{key}?exp=&sig=` endpoint is anonymous but checks an HMAC-SHA256 signature over (key, variant, exp) with a constant-time compare. It responds with `X-Content-Type-Options: nosniff`, `Content-Disposition: inline; filename*=UTF-8''…`, `Cache-Control: private, max-age=300` and the stored content type. In Azure the URL is a user-delegation SAS with read-only access, a 5-minute expiry and the response headers pinned.

**Admin GLB uploads.** These are capped at 25 MB. Validation checks the `glTF` magic, version 2 and that the declared length matches. The JSON chunk is parsed with `System.Text.Json` (depth-limited), external or `data:` URIs are rejected, and extensions must be on an allow-list (`KHR_draco_mesh_compression`, `KHR_texture_basisu`, `KHR_mesh_quantization`, `EXT_meshopt_compression`, `KHR_materials_*`). Files are served as `model/gltf-binary`. Catalogue assets go to content-hashed keys that are public, read-only and immutable-cached (ADR-019). They contain no personal data and are open-licensed.

**Wall textures (Phase 5).** The user picks the 4 corners of a wall in a photo. The server applies a Magick.NET perspective distort to produce a rectified texture with a 2048 px long-edge cap, stored as a `WallTexture` linked to the photo and room (ADR-034). This is the same pipeline with the same limits, and it never re-reads anything the user supplied beyond the stored, already re-encoded photo.

### 4.6 Storage abstraction

```csharp
public interface IFileStorage
{
    Task PutAsync(string key, Stream content, string contentType, CancellationToken ct);
    Task<StoredFile?> OpenReadAsync(string key, CancellationToken ct);      // null when missing
    Task DeleteAsync(string key, CancellationToken ct);                     // idempotent
    Task<int> DeletePrefixAsync(string prefix, CancellationToken ct);
    Task<string> GetReadUrlAsync(string key, TimeSpan lifetime, CancellationToken ct); // private: signed / SAS
    string GetPublicUrl(string key);                                         // public: /media/{key} (ADR-063)
}
```

As built in Phase 3. Read URLs are async because user-delegation SAS needs a delegation key (ADR-062).

- **Local:** a root folder outside the web root (`.data/storage`, git-ignored). Keys are validated against `^[a-z0-9/_\-.]+$` with no `..`, and the resolved path must stay under the root.
- **Azure:** separate private containers (`user-content`, `catalogue`). Uses managed identity and user-delegation SAS.

### 4.7 Background jobs

These are `BackgroundService` instances with a `PeriodicTimer`. Each run takes a SQL Server application lock (`sp_getapplock`), so only one instance runs a job when the app is scaled out (ADR-021).

| Job | Interval | Work |
|---|---|---|
| `StorageDeletionWorker` | 1 min | Drain the `StorageDeletion` outbox (keys and prefixes) with retry and backoff. Guarantees erasure even if storage was down during account deletion. |
| `OrphanBlobSweep` | daily | Delete files under `users/`, `catalogue/` and `templates/` that no row references and that are older than 24 h. Stops without deleting if more than 1,000 files (or more than half of 20+) look orphaned (ADR-074). |
| `SoftDeletePurge` | daily | Erase any project still marked as deleted from before ADR-166, and enqueue its files (batches of 50). |
| `TokenCleanup` | daily | Remove refresh tokens that expired more than 30 days ago (a revoked token expires within 30 days of issue). |
| `AuditRetention` | daily | Null the IP addresses on audit rows older than 12 months (POPIA minimisation). |

As built in Phase 4, the four daily jobs run in one `MaintenanceWorker` (first run 10 minutes after start-up, then every 24 h; `Maintenance:IntervalMinutes = 0` disables it). Each job holds a session-owned application lock named `spacecraft:job:{name}` while it runs.

**Account deletion** (`DELETE /account`) requires the current password. In one transaction it deletes the user and cascades to all owned data, writes an audit entry (actor id only), revokes tokens and enqueues `users/{id}/` for prefix deletion. It returns 202.

### 4.8 Security headers and CSP

The CSP is applied to HTML responses. Its nonce is generated per request and injected into `index.html` by replacing the `ngCspNonce="__CSP_NONCE__"` placeholder.

```
default-src 'self';
script-src 'self' 'nonce-{n}' 'wasm-unsafe-eval';   # Draco/Basis WASM decoders; no 'strict-dynamic' (ADR-042)
style-src 'self' 'nonce-{n}';
img-src 'self' data: blob: https://{storage-host};
connect-src 'self' blob: https://{storage-host};
worker-src 'self' blob:;
font-src 'self';
object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none';   # base-uri 'self' for Angular's <base href>
upgrade-insecure-requests
```

All responses also carry `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`, `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Resource-Policy: same-origin` (except `/media`). The Draco and Basis transcoders are self-hosted from `three/examples/jsm/libs` and copied into the build, so no CDN is involved.

### 4.9 Configuration and secrets

Options classes are validated with `ValidateDataAnnotations().ValidateOnStart()`: `JwtOptions`, `RefreshTokenOptions`, `StorageOptions`, `EmailOptions`, `SeedAdminOptions`, `MediaSigningOptions`, `RateLimitOptions`, `CorsOptions`. In dev they come from `dotnet user-secrets`. In prod they come from App Service settings that reference Key Vault. `appsettings.Example.json` holds placeholders only. Data Protection keys (used by antiforgery) are persisted to Blob and wrapped with a Key Vault key in prod (ADR-030).

### 4.10 Privacy (POPIA)

- **Photo consent** is recorded on the user as `PhotoConsentVersion` and `PhotoConsentAt`. The upload UI shows the notice before the first upload and again whenever the notice version changes. The upload endpoint rejects requests from users without current consent (ADR-037).
- A privacy notice page (public route) and a storage notice that lists only what is actually used. There are no analytics cookies, so no cookie banner is needed beyond a short notice about the session cookie.
- Data minimisation: no profile photo, no phone number, IP only in the audit log with 12-month retention, no full names in logs.
- **Data residency.** The recommended production region is **South Africa North** (documented in PRODUCTION.md).

### 4.11 Logging

Serilog writes to the console in compact JSON (prod) or text (dev), plus a rolling file. A destructuring policy and log filters cover `password`, `token`, `refreshToken`, `authorization`, `cookie` and `email` (emails are logged as a hashed or masked form, `p***@g***.com`). Every log entry carries a `traceId`. The structured events are `AuthLoginSucceeded/Failed/LockedOut`, `RefreshReuseDetected`, `AccessDenied` (403 plus 404 on owned-resource miss, at debug level), `UploadRejected` and `AdminAction`.

---

## 5. Data model

### 5.1 ERD

```mermaid
erDiagram
  USER ||--o{ USER_ROLE : has
  ROLE ||--o{ USER_ROLE : grants
  USER ||--o{ REFRESH_TOKEN : "signs in with"
  USER ||--o{ PROJECT : owns
  PROJECT ||--o{ ROOM : contains
  ROOM ||--o{ PHOTO : "documented by"
  ROOM ||--o{ DESIGN : "has versions"
  ROOM ||--o{ WALL_TEXTURE : has
  PHOTO ||--o{ WALL_TEXTURE : "source of"
  ROOM_TEMPLATE |o--o{ ROOM : "created from"
  REFRESH_TOKEN |o--o| REFRESH_TOKEN : "replaced by"
  DESIGN |o--o{ DESIGN : "duplicated from"
  DESIGN ||--o| DESIGN_THUMBNAIL : "rendered as"

  USER {
    uuid Id PK
    string Email UK
    string DisplayName
    string Status "Active|Deactivated"
    bool MustChangePassword
    int ConsecutiveLockouts "escalating backoff"
    int PhotoConsentVersion "nullable"
    datetimeoffset PhotoConsentAt "nullable"
    datetimeoffset CreatedAt
    datetimeoffset LastLoginAt "nullable"
  }
  ROLE {
    uuid Id PK
    string Name "User|Admin"
  }
  USER_ROLE {
    uuid UserId PK, FK
    uuid RoleId PK, FK
  }
  REFRESH_TOKEN {
    uuid Id PK
    uuid UserId FK
    binary TokenHash UK "SHA-256"
    uuid FamilyId "rotation chain"
    string ClientType "web|mobile"
    string DeviceInfo "UA summary, 200 chars"
    datetimeoffset CreatedAt
    datetimeoffset ExpiresAt
    datetimeoffset FamilyExpiresAt "absolute cap"
    datetimeoffset RevokedAt "nullable"
    string RevokedReason "Rotated|Reuse|Logout|Deactivated|PasswordChanged"
    uuid ReplacedById FK "nullable"
  }
  PROJECT {
    uuid Id PK
    uuid OwnerId FK
    string Name
    string Type "Room|House"
    string Description
    string RecentColoursJson "up to 16 #RRGGBB (ADR-090)"
    datetimeoffset CreatedAt
    datetimeoffset UpdatedAt
    datetimeoffset DeletedAt "soft delete"
    rowversion RowVersion
  }
  ROOM {
    uuid Id PK
    uuid ProjectId FK
    uuid OwnerId "denormalised"
    string Name
    int FloorLevel
    int SortOrder
    string GeometryJson "RoomGeometry v1"
    int GeometrySchemaVersion
    uuid TemplateId FK "nullable"
    datetimeoffset CreatedAt
    datetimeoffset UpdatedAt
    rowversion RowVersion
  }
  PHOTO {
    uuid Id PK
    uuid RoomId FK
    uuid OwnerId "denormalised"
    string StorageKey
    string ThumbnailKey
    string OriginalFileName "sanitised, display only"
    string ContentType "image/webp"
    long SizeBytes
    int Width
    int Height
    string WallTag "geometry wall id, nullable"
    binary Sha256
    datetimeoffset UploadedAt
  }
  WALL_TEXTURE {
    uuid Id PK
    uuid RoomId FK
    uuid PhotoId FK
    uuid OwnerId "denormalised"
    string WallId "unique per room"
    string StorageKey
    string CornersJson "4 points, normalised"
    int Width
    int Height
    datetimeoffset CreatedAt
  }
  DESIGN {
    uuid Id PK
    uuid RoomId FK
    uuid OwnerId "denormalised"
    string Name
    bool IsCurrentState "unique per room (filtered index)"
    string SceneJson "SceneDocument v1"
    int SceneSchemaVersion
    uuid DuplicatedFromId "nullable, no FK (ADR-096)"
    datetimeoffset CreatedAt
    datetimeoffset UpdatedAt
    rowversion RowVersion
  }
  DESIGN_THUMBNAIL {
    uuid DesignId PK, FK
    uuid OwnerId "denormalised"
    string StorageKey "hash-named, in the design's prefix"
    int Width
    int Height
    datetimeoffset RenderedAt
  }
  CATALOGUE_ITEM {
    uuid Id PK
    string Name
    string Category "Bedroom|Living|Kitchen|Bathroom|Office|Decor"
    int WidthMm
    int DepthMm
    int HeightMm
    decimal MinScale
    decimal MaxScale
    string ModelKey "nullable → placeholder box"
    string ThumbnailKey
    string VariantsJson
    string Licence "CC0-1.0|CC-BY-4.0|..."
    string Attribution
    string SourceUrl
    bool IsActive
    datetimeoffset CreatedAt
    datetimeoffset UpdatedAt
    rowversion RowVersion
  }
  ROOM_TEMPLATE {
    uuid Id PK
    string Name
    string Description
    string GeometryJson
    string ThumbnailKey
    bool IsBuiltIn
    bool IsActive
    datetimeoffset CreatedAt
    datetimeoffset UpdatedAt
  }
  AUDIT_LOG {
    uuid Id PK
    uuid ActorUserId "no FK; survives user deletion"
    string Action "e.g. Admin.User.Deactivate"
    string TargetType
    string TargetId
    string Outcome "Success|Denied|Failed"
    string IpAddress "nulled after 12 months"
    string DetailsJson "never secrets"
    datetimeoffset OccurredAt
  }
  STORAGE_DELETION {
    uuid Id PK
    string Key
    bool IsPrefix
    string Reason
    int Attempts
    string LastError
    datetimeoffset EnqueuedAt
    datetimeoffset NextAttemptAt
  }
```

**Notes**

- All primary keys are **Guid v7** (`Guid.CreateVersion7()`), so they are unguessable for public use but still insert in near order into the clustered index (ADR-016). No integer IDs are exposed anywhere.
- Identity's standard tables (`AspNetUserClaims`, `AspNetUserLogins`, `AspNetUserTokens`, `AspNetRoleClaims`) exist but are unused in the MVP. They are ready for Google sign-in and TOTP. `USER_ROLE` is a real many-to-many, so promoting a user to admin later is just a row (future role UI).
- `Design.SceneJson` references catalogue items **by id without a foreign key**. Retired items keep their rows (`IsActive = false`) so old scenes still render. Hard-deleting a catalogue item is not offered.
- Cascades: User → Projects → Rooms → Photos, WallTextures and Designs (DB cascade), plus outbox entries for the blobs. Every entity's `CreatedAt` and `UpdatedAt` are set by a `SaveChanges` interceptor using `TimeProvider`.
- **Optimistic concurrency.** `Room` (geometry) and `Design` (scene) expose `RowVersion` as an `ETag`. Writes require `If-Match` and get **412** on mismatch, which lets the client resolve conflicts between autosave and other devices.
- Ceiling height lives **inside** `GeometryJson` (single source of truth). The Room DTO surfaces it as a top-level field.
- Indexes: `(OwnerId, DeletedAt, UpdatedAt DESC)` on Project; `(ProjectId, SortOrder)` on Room; `(RoomId)` on Photo and Design; `(RoomId) WHERE IsCurrentState = 1` unique; `(TokenHash)` unique and `(UserId, FamilyId)` on RefreshToken; `(OccurredAt DESC)` and `(ActorUserId, OccurredAt)` on AuditLog; `(Category, IsActive)` on CatalogueItem.

### 5.2 `RoomGeometry` v1 (the reconstruction contract)

All lengths are **integer millimetres**. Plan coordinates are `x` (east) and `y` (north) in mm, and the polygon describes the **interior face** of the walls (the user's tape-measure dimensions). Walls extrude outward by `thicknessMm`.

```json
{
  "schemaVersion": 1,
  "source": { "provider": "manual", "providerVersion": 1 },
  "ceilingHeightMm": 2700,
  "corners": [
    { "id": "c1", "x": 0,    "y": 0 },
    { "id": "c2", "x": 3620, "y": 0 },
    { "id": "c3", "x": 3620, "y": 4100 },
    { "id": "c4", "x": 0,    "y": 4100 }
  ],
  "walls": [
    { "id": "w1", "from": "c1", "to": "c2", "thicknessMm": 110 },
    { "id": "w2", "from": "c2", "to": "c3", "thicknessMm": 110 },
    { "id": "w3", "from": "c3", "to": "c4", "thicknessMm": 110 },
    { "id": "w4", "from": "c4", "to": "c1", "thicknessMm": 110 }
  ],
  "openings": [
    { "id": "o1", "wallId": "w1", "type": "door",   "offsetMm": 400,  "widthMm": 820,  "heightMm": 2040, "sillMm": 0,
      "door": { "hinge": "left", "swing": "in" } },
    { "id": "o2", "wallId": "w2", "type": "window", "offsetMm": 1100, "widthMm": 1500, "heightMm": 1200, "sillMm": 900 }
  ]
}
```

**Validation** runs in both the server's Domain and the engine:

- 3–64 corners
- the polygon is simple (no self-intersections) and closed by the walls in order, normalised to counter-clockwise
- wall length ≥ 100 mm
- ceiling height 1800–6000 mm
- openings fit within their wall and below the ceiling, and don't overlap each other on the same wall
- ids are unique, ≤ 16 chars, `[a-z0-9]`
- the JSON is ≤ 64 KB

`IRoomReconstructionProvider.ReconstructAsync(input) → RoomGeometry` is implemented in the MVP by `ManualReconstructionProvider`, which validates and normalises user-entered geometry. Future providers (depth estimation, ARCore) return the same contract with `source.provider` set and optional per-element `confidence`.

### 5.3 `SceneDocument` v1 (stored in `Design.SceneJson`)

```json
{
  "schemaVersion": 1,
  "finishes": {
    "wallDefault": { "kind": "paint", "colour": "#F2EEE8", "sheen": "matte" },
    "walls": {
      "w2": { "kind": "paint", "colour": "#7A8F7B", "sheen": "satin" },
      "w3": { "kind": "photo", "wallTextureId": "0193…", "fallbackColour": "#E8E2D9" }
    },
    "floor":   { "materialId": "oak-natural", "rotationDeg": 0, "scale": 1.0 },
    "ceiling": { "colour": "#FFFFFF" }
  },
  "items": [
    { "id": "i1", "catalogueItemId": "0193…", "variantId": "linen",
      "position": { "x": 1810, "y": 2600, "elevationMm": 0 },
      "rotationDeg": 90, "dimensionsMm": { "w": 1600, "d": 2100, "h": 1100 }, "locked": false }
  ],
  "lighting": { "mode": "day" },
  "view": { "camera": { "mode": "orbit", "target": [1810, 2050, 1000], "position": [5200, -1800, 4200] } }
}
```

**Validation:**

- ≤ 200 items
- colours are `#RRGGBB`
- sheen is `matte|satin|gloss` (roughness 0.9 / 0.55 / 0.25)
- material ids are on the allow-list
- dimensions fall within the catalogue item's `MinScale`–`MaxScale` of its base size
- wall ids that no longer exist in the geometry are ignored at render time
- the JSON is ≤ 256 KB

The server validates structure and bounds. Positional rules (inside walls, overlaps) are UX warnings computed client-side and are not rejected.

Both schemas ship as C# records in Domain and TS types in `libs/shared/models`. A shared set of JSON fixtures under `/fixtures` (`room-geometry/cases.json` since Phase 5) is consumed by **both** test suites, so the two implementations can't drift. Each `schemaVersion` bump adds a migrator `vN → vN+1` on both sides.

---

## 6. API surface (`/api/v1`)

Conventions:
- JSON is camelCase. Errors use ProblemDetails (RFC 9457) with an `errors` map for validation and a `traceId`.
- List endpoints return `{ items, page, pageSize, totalCount }`, with `pageSize` capped at 100.
- The `sort` parameter takes allow-listed field names only.
- Rows marked **Anon** are public. Everything else needs a full-session user unless marked **Admin**.
- RL means rate limited.

| Method & route | Auth | Notes |
|---|---|---|
| `GET /health/live`, `GET /health/ready` | Anon | Outside `/api`. `ready` checks SQL. Body is `{status}` only. |
| `GET /legal/privacy-contacts` | Anon | The responsible party and Information Officer from configuration, and whether they are filled in (ADR-104). |
| **Auth** `/auth` | | |
| `GET /auth/csrf` | Anon | Issues antiforgery cookie and readable `XSRF-TOKEN` (web). |
| `POST /auth/register` | Anon, RL | Always 202 with a generic message. Sends the confirmation email, or a "you already have an account" email if the address exists, so the response doesn't enumerate accounts. |
| `POST /auth/confirm-email` | Anon | `{userId, token}` |
| `POST /auth/resend-confirmation` | Anon, RL | Always 202. |
| `POST /auth/login` | Anon, RL | `{email, password, client}` → `{session}`, `{passwordChange}` (forced change), or `{twoFactor: {challengeToken}}` when two-step verification is on (ADR-105). |
| `POST /auth/login/two-factor` | `2fa` scope only, RL | `{code, client}`: an authenticator code or a recovery code → `{session}` or `{passwordChange}`, both marked `amr=mfa`. Wrong codes count towards the lockout. |
| `POST /auth/refresh` | Anon (cookie+XSRF / body) | Rotation with reuse detection. |
| `POST /auth/logout` | Anon (cookie+XSRF / body) | Revokes the current family. Idempotent. |
| `POST /auth/forgot-password` | Anon, RL | Always 202. |
| `POST /auth/reset-password` | Anon, RL | `{email, token, newPassword}`. Revokes all sessions. |
| `POST /auth/change-password` | User or `pwd-change` scope | Revokes the user's other sessions and audits the change. |
| **Account** `/account` | | |
| `GET /account` / `PUT /account` | User | Profile (display name). |
| `POST /account/photo-consent` · `DELETE …` | User | `{version}` records consent; DELETE withdraws it (stored photos kept, ADR-104). |
| `POST /account/privacy-notice` | User | `{version}`: acknowledges the current privacy notice (ADR-104). |
| `GET /account/two-factor` | Admin (no 2FA needed) | `{enabled, recoveryCodesLeft, required, sessionVerified}` (ADR-105). |
| `POST /account/two-factor/setup` · `…/enable` | Admin (no 2FA needed) | Setup returns the key and otpauth URI; enable `{code, client}` returns 10 recovery codes and a fresh verified session, ending all others. |
| `POST /account/two-factor/disable` · `…/recovery-codes` | Admin (no 2FA needed) | Disable `{password, code}`; recovery-codes `{code}` replaces the set. |
| `POST /account/logout-everywhere` | User | Revokes all families. |
| `DELETE /account` | User, RL | `{password}` → 202. Full erasure (§4.7). |
| **Projects** | | |
| `GET /projects` | User | `search`, `type`, `sort`, `page`, `pageSize`. |
| `POST /projects` | User | `{name, type, description, templateId}`. A single-room project is created with its room. 100 per user. |
| `GET / PUT / DELETE /projects/{id}` | Owner | PUT honours `If-Match` (412 when stale). DELETE is soft. |
| `PUT /projects/{id}/recent-colours` | Owner | `{colours}`: at most 16 `#RRGGBB`, last write wins (ADR-090). Projects return `recentColours`. |
| **Rooms** | | |
| `GET /projects/{projectId}/rooms` · `POST …` | Owner | POST takes an optional `templateId` (active templates only), otherwise a 3×4 m rectangle. 50 per house, 1 per single-room project. |
| `PUT /projects/{projectId}/rooms/order` | Owner | `{roomIds}`: every room of the project exactly once. |
| `GET / PATCH / DELETE /rooms/{id}` | Owner | PATCH: name, floor level. |
| `PUT /rooms/{id}/geometry` | Owner | `If-Match` required (428 without it, 412 if stale). Goes through `IRoomReconstructionProvider`. Removed walls lose their photo tags and textures (ADR-081). |
| **Photos** | | |
| `GET /rooms/{roomId}/photos` · `POST …` | Owner, RL | Multipart, single file, consent required (403 `photo_consent_required`). 60 per room. |
| `GET / PATCH / DELETE /photos/{id}` | Owner | PATCH: `wallTag`. GET returns signed URLs. |
| `POST /photos/{id}/wall-textures` | Owner, RL | `{wallId, corners[4]}` → `WallTexture`. |
| `GET /rooms/{roomId}/wall-textures` · `DELETE /wall-textures/{id}` | Owner | |
| `GET /media/{**key}?v=&exp=&sig=` | Signed (Anon) | Local storage only. |
| **Designs** | | |
| `GET /rooms/{roomId}/designs` · `POST …` | Owner | GET lists summaries (item count, render URL, where a copy came from). POST `{name}` creates a blank proposal; at most 20 designs per room, 409 `design_limit_reached` (ADR-096). |
| `GET /designs/{id}` | Owner | The scene, an `ETag`, and the catalogue entries the scene places, retired ones included (ADR-089). |
| `PATCH / DELETE /designs/{id}` | Owner | PATCH `{name}` renames, optional `If-Match` (412). The current-state design can't be deleted (409); deleting a proposal removes its renders. |
| `PUT /designs/{id}/scene` | Owner | `If-Match` required (428/412); validated against `SceneDocument` v1 and the placed items' size limits (autosave target, ADR-092). |
| `PUT /designs/{id}/room` | Owner | `{geometry, roomVersion, scene}`: the room's shape and this design's scene in one transaction; `If-Match` for the design (428/412) and `roomVersion` for the room (412). Goes through `IRoomReconstructionProvider`; removed walls lose tags and textures (ADR-121). |
| `POST /designs/{id}/duplicate` | Owner | `{name}`: a copy of the design's scene, same limit as POST (ADR-096). |
| `PUT /designs/{id}/thumbnail` | Owner, RL | Multipart PNG/WebP render (≤ 4 MB) through the image pipeline, stored as 512 px WebP; doesn't change the design's version (ADR-095). |
| **Catalogue (read)** | | |
| `GET /catalogue/items` | User | `category`, `search`, `maxWidthMm`, `maxDepthMm`, paging |
| `GET /catalogue/items/{id}` | User | |
| `GET /room-templates` | User | |
| **Admin** `/admin` | Admin | Every mutation is audited. With `TwoFactor:RequiredForAdmins` the session must also carry `amr=mfa` (ADR-105). |
| `GET /admin/users` | Admin | `search` (name/email), `status`, `role`, `sort` (name, email, createdAt, lastLoginAt), paging |
| `GET /admin/users/{id}` | Admin | |
| `POST /admin/users/{id}/deactivate` · `…/activate` | Admin | Self-protection and last-admin checks. |
| `POST /admin/users/{id}/password-reset-email` | Admin, RL | Option A. |
| `POST /admin/users/{id}/two-factor/disable` | Admin, RL | For someone who lost their phone and recovery codes: turns 2FA off, ends their sessions, emails them (ADR-105). Not on yourself. |
| `POST /admin/users/{id}/temporary-password` | Admin, RL | Option B: `{temporaryPassword}` policy-checked, sets `MustChangePassword`, revokes sessions. The password never appears in a response or log. |
| `GET /admin/audit-logs` | Admin | `actor`, `action`, `targetType`, `from`, `to`, paging |
| `GET / POST /admin/catalogue/items` · `PUT /admin/catalogue/items/{id}` | Admin | |
| `PUT /admin/catalogue/items/{id}/model` · `…/thumbnail` | Admin, RL | GLB / image pipeline. |
| `POST /admin/catalogue/items/{id}/retire` · `…/restore` | Admin | |
| `GET / POST /admin/room-templates` · `PUT …/{id}` · `PUT …/{id}/thumbnail` · `POST …/{id}/retire` · `…/restore` | Admin | |

**Initial rate limits.** These are configurable. Partitions are by IP for anonymous endpoints and by user id when authenticated.
- login: 10/min/IP and 5/min per normalised email
- register: 5/h/IP
- forgot and resend: 3/h/IP+email
- uploads: 60/min/user
- account delete: 3/h/user
- default authenticated: 300/min/user

The OpenAPI document is generated at build time (`Microsoft.Extensions.ApiDescription.Server`) and turned into TS types (`openapi-typescript`) by `scripts/gen-api-types.ps1`. The output is committed, and CI fails on drift (ADR-023). Scalar UI is available at `/scalar` in Development only.

---

## 7. Frontend design

### 7.1 Apps

| | **Web** (`apps/web`) | **Mobile** (`apps/mobile`) |
|---|---|---|
| Shell | Plain Angular + `libs/shared/ui` + Angular CDK | Ionic 9 (`ion-*`), themed from the same tokens |
| Screens | Landing, auth, dashboard, project, room, floor-plan editor, planner, compare, account, privacy, admin console | Auth, projects, project, room (camera/gallery), floor-plan editor, planner, compare, account, privacy |
| Shared | `projects/state`, `shared/data-access`, `shared/models`, `planner/*`, `shared/ui` tokens | same |
| Auth storage | Access token in memory, refresh token in HttpOnly cookie | Access token in memory, refresh token in Keystore secure storage |
| Admin | Yes (lazy, `scope:admin`) | No (ADR-024) |

Both apps use standalone components, signals, `OnPush` everywhere and **zoneless change detection** (Angular's default). Ionic's zoneless compatibility is verified in Phase 1, with `provideZoneChangeDetection` as a documented fallback for the mobile app only.

### 7.2 State and data access

- **`ApiClient`**: thin typed wrappers over `HttpClient`, using the generated types.
- **Interceptors** (functional):
  - `authInterceptor` attaches the bearer token to `/api` only.
  - `refreshInterceptor` handles a 401 with a single-flight refresh, then retries once.
  - `problemDetailsInterceptor` normalises errors.
  - Antiforgery uses Angular's built-in `withXsrfConfiguration`.
- **`TokenStore`** is an injection token with two implementations: `WebTokenStore` (memory + cookie refresh + Web Locks) and `MobileTokenStore` (memory + secure storage).
- **Guards:** `authGuard`, `guestGuard`, `adminGuard` (the server is still the authority, so the guard is cosmetic) and `passwordChangeGuard`.
- **Stores:** `@ngrx/signals` SignalStores in `libs/projects/state` (projects, rooms, photos, designs) hold the lists, loading and error state and optimistic updates. Views are dumb.
- **Autosave:** the planner writes `PUT /designs/{id}/scene` 2 s after the last change and on route leave or `visibilitychange`, sending `If-Match`. A 412 opens a dialog: "This design changed elsewhere — reload theirs / keep mine (overwrite)". The save state shown in the top bar is *Saved · Saving… · Offline — retrying · Conflict*.

### 7.3 Routing and bundle budgets

```
/                      landing (eager, tiny)
/privacy               static
/auth/*                lazy: login, register, check-email, confirm, forgot, reset, change-password
/app                   lazy shell (authGuard)
  /projects            dashboard
  /projects/:id        project / house view
  /rooms/:id           room: photos, designs
  /rooms/:id/plan      floor-plan editor        ← lazy, loads planner/floorplan
  /designs/:id         planner                  ← lazy, loads planner/feature + three
  /compare?a=&b=       compare                  ← lazy, same chunk as planner
  /account             profile, password, sessions, delete
/admin                 lazy (adminGuard, scope:admin): users, audit log, catalogue, templates
```

Build budgets (raw, uncompressed): web initial ≤ 400 kB (warn) / 600 kB (error); mobile 600 kB / 900 kB. Phase 1 web initial is about 297 kB raw; end of Phase 5, 338 kB. `scripts/check-initial-bundle.mjs` fails CI if any initial file contains Three.js or `@lucide/angular` (ADR-085).

### 7.4 Design system (`libs/shared/ui`)

Tokens are CSS custom properties. They are semantic, so dark mode is just an override block.

| Token | Value | Use |
|---|---|---|
| `--sc-color-bg` | `#FAF8F5` | page background |
| `--sc-color-surface` | `#FFFFFF` | cards, panels |
| `--sc-color-surface-sunken` | `#F3F0EB` | inputs, table stripes |
| `--sc-color-border` | `#E6E1D9` | 1px borders |
| `--sc-color-border-strong` | `#D3CCC1` | dividers, input borders |
| `--sc-color-text` | `#1E1E1E` | body text (≈15.7:1 on bg) |
| `--sc-color-text-muted` | `#6B655D` | secondary text (≈5.4:1 on bg) |
| `--sc-color-accent` | `#7A8F7B` | sage: decorative, large text, icons (≈3.3:1, non-text only) |
| `--sc-color-accent-strong` | `#4F6250` | primary buttons, links, focus ring (≈6.2:1 on bg, 6.6:1 under white text) |
| `--sc-color-accent-soft` | `#E7ECE6` | selected rows, chips |
| `--sc-color-danger` / `-warning` / `-success` | muted earthy tones, each ≥ 4.5:1 | status badges |
| `--sc-radius-sm/md/lg/pill` | 8 / 12 / 16 / 999 px | |
| `--sc-shadow-sm/md` | soft, warm-tinted, low-opacity | |
| `--sc-space-*` | 4 px base scale (4…96) | |
| `--sc-font-display` | Fraunces Variable (opsz, SOFT axes) | headings |
| `--sc-font-sans` | Inter Variable | UI, body |
| Type scale | 56/64, 40/48, 32/40, 24/32, 18/28, 16/26, 14/22, 12/18 | relaxed line heights |
| `--sc-motion-fast/base/slow` | 150 / 200 / 250 ms, `cubic-bezier(0.2, 0.8, 0.2, 1)` | 0 ms under `prefers-reduced-motion` |
| Breakpoints | 360 / 600 / 900 / 1200 / 1600 | |

Fonts are self-hosted through `@fontsource-variable/*` (OFL) and bundled. Icons come from **Lucide** (ISC) via `@lucide/angular` at 1.5 px stroke. `ionic-theme.scss` maps `--ion-color-primary*`, `--ion-background-color`, `--ion-text-color`, `--ion-font-family`, `--ion-border-color` and the other Ionic variables to the tokens, so the two apps read as one product. The Android app also loads the class-based primitives (utilities, button, form, dialog) without the web reset, so shared feature libraries look the same in both (ADR-086). Accessible primitives (dialog, menu, listbox and focus trap) are built on the Angular CDK. Angular Material and Tailwind are not used (ADR-025).

### 7.5 Planner engine (`libs/planner/engine`, framework-agnostic)

```mermaid
flowchart TB
  subgraph Doc["Document model (pure TS, immutable)"]
    G["RoomGeometry"] --> SD["SceneDocument"]
    CS["CommandStack<br/>do / undo / redo / merge"] --> SD
  end
  subgraph Logic["Pure logic (unit-tested in Node)"]
    GEO["geometry: polygon, offsets, openings"]
    SNAP["snapping: grid, 90°/45°, wall-flush, 15° rotate"]
    COL["collision: OBB SAT + containment"]
    MEAS["measure: nearest-wall distances"]
    UNITS["units: mm ⇄ m / ft-in"]
  end
  subgraph View3D["Three.js view"]
    HOST["SceneHost: renderer, render-on-demand loop, resize, dispose registry"]
    RB["RoomBuilder: floor, ceiling, walls (ExtrudeGeometry with opening holes)"]
    FM["FurnitureManager: GLTF + Draco + KTX2 loaders, model cache, placeholder boxes"]
    MAT["MaterialLibrary: paint sheens, floor PBR sets, photo wall textures"]
    CTRL["Controls: orbit · first-person (WASD / joystick) · top-down"]
    PICK["Picking + gizmos: raycast, drag on floor plane, rotate handle"]
  end
  subgraph View2D["SVG plan view (Angular, libs/planner/floorplan)"]
    PLAN["walls, openings, dimensions, furniture footprints"]
  end
  SD -- "reconcile by id" --> View3D
  SD -- "reconcile by id" --> View2D
  View3D -- "user intent → commands" --> CS
  View2D -- "user intent → commands" --> CS
```

- **A single source of truth.** Every edit is a pure function from one immutable `SceneDocument` to the next, recorded in a snapshot history (`libs/planner/engine/src/lib/history.ts`; a scene is a few kB). Both the 3D and SVG views *reconcile* from the document, diffing by item id much as React does. That gives undo and redo for free and keeps 2D and 3D in sync. Continuous drags merge into one step, so undo returns the item to where the drag started.
- **Geometry:**
  - Each wall is a 2D shape in wall-local coordinates with its openings as holes, extruded by the wall thickness. There is no CSG dependency.
  - The floor and ceiling are `ShapeGeometry` from the polygon.
  - Units are **1 Three.js unit = 1 m** (mm ÷ 1000 at the boundary).
- **Placement:**
  - Dragging raycasts onto the floor plane.
  - Footprints are oriented bounding boxes. Separating-axis tests flag overlap (warning outline, not blocking).
  - Items outside the walls get the same warning outline; nothing is blocked (ADR-093).
  - Within 150 mm of a wall, the item snaps flush and aligns to the wall's angle, then into a corner.
  - The plan view shows the selected item's distance to the nearest wall on each side, live while it is dragged.
  - A pressed catalogue item goes to the nearest free spot (`freeSpot`).
- **Rendering performance:**
  - Render on demand: frames run only on change or while controls are active. Walkthrough runs a continuous loop.
  - `setPixelRatio(min(dpr, 2))`, lower on touch devices (`lowPower`).
  - One shadow-casting directional light (PCF soft; 1024 px map on touch devices, 2048 px on desktop), a hemisphere light and the procedural `RoomEnvironment` (ADR-091).
  - Repeated items share geometry and materials (instancing only where it measurably helps).
  - Draco, meshopt and KTX2 are supported and used where they pay off; the seed models are small untextured GLBs and floors are WebP (ADR-088).
  - Every created GPU resource registers with a disposer.
- **2D:** all plan rendering is SVG, both the floor-plan editor and the planner's top-down plan. It gives crisp lines and dimension labels, simple hit-testing and accessible markup, and stays fast at ≤ 30 items.
- **Compare:** one `WebGLRenderer` with two scissor viewports and linked cameras (toggle mode swaps documents in a single viewport). This avoids running two WebGL contexts on phones.
- **Export:** renders an offscreen frame at 2× and calls `canvas.toBlob('image/png')`. The web app downloads it. The mobile app uses Filesystem plus the share sheet.
- **Touch:**
  - One finger orbits, or drags the selected item.
  - Pinch zooms and two fingers pan.
  - A rotate handle appears on the selected item.
  - A virtual joystick drives walkthrough.

### 7.6 Floor-plan editor (`libs/planner/floorplan`)

- SVG canvas with pan, zoom (wheel, pinch, buttons) and a grid (100 mm minor, 1 m major). Drags snap to a neighbour corner's x or y, then to 15° angles, then to a 50 mm grid (ADR-084).
- Interactions:
  - Draw a new outline: click or tap to place corners, finish on the first corner or with Enter.
  - Drag corners; drag doors and windows along their wall. Corners and openings also move with the arrow keys.
  - Select a wall (or its dimension label) to type an exact length in the inspector; the wall's end corner moves.
  - Split a wall (adds a corner) and remove corners.
  - Toggle between metric and imperial.
- Start from templates (the active room templates, built-in and admin-made).
- Openings: door, window and passage, added to the selected wall, with an inspector for width, height, sill, position, hinge and swing.
- Photo reference panel (a side strip, or a bottom sheet on mobile): enlarge a photo, tag it with a wall by clicking the wall, and create a wall texture with a 4-corner picker.
- Inline validation messages (self-intersection, opening too wide) before saving.
- A 3D view extrudes the room (walls with opening holes, wall textures) and loads Three.js only when opened.
- Undo/redo (one drag is one step), save with conflict handling, and a warning before leaving with unsaved changes.

### 7.7 Design planner (`libs/planner/feature`)

- `DesignPlannerStore` holds the design, its room, the catalogue and the project's recent colours. Edits go through the engine; autosave and conflicts follow ADR-092.
- `DesignPlanner` page: toolbar (undo/redo, 3D / Walk / Plan, day/evening, units, save state and Save), tools panel (Furniture, Paint, Floor, Ceiling), canvas, and the selected item's properties. Below 1100 px the panels are bottom sheets (ADR-094).
- 3D view (`DesignView3d`): imports `@spacecraft/planner/three` when it first renders; orbit, walkthrough with an on-screen pad, drag and rotate on furniture, drop from the catalogue; a message instead of a crash without WebGL.
- Plan view (`DesignPlanView`): SVG, north up; walls with lengths, openings, footprints (rugs underneath, wall-mounted items dashed), drag, rotate handle, wall clearances. Items are focusable buttons.
- Keyboard: Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y, Ctrl+S, Ctrl+D duplicate, Delete, Q/E turn 15°, L lock, arrows nudge 10 mm (Shift: 100 mm), Esc deselects. Walk mode keeps arrows and WASD for walking.
- Routes: `/app/designs/:id` (web) and `designs/:id` (Android), reached from a room's "Furnish and decorate". Leaving saves pending edits first.

---

## 8. Screen list

**Public:** Landing (hero render, value proposition, *Capture → Model → Redesign*, personas, footer) · Privacy notice · 404.

**Auth:** Login · Register · Check your email · Confirm email (result) · Forgot password · Reset password · Forced password change.

**App:**

| Screen | Content |
|---|---|
| Dashboard | Masonry grid of project cards (thumbnail = latest design render), search, filter (Room/House), prominent *New project* |
| New project | Dialog with name, type and description |
| Project / House | Header, rooms grouped by floor level (cards with thumbnail, photo count, design count), add room (from template), reorder |
| Room | Tabs: **Photos** (gallery, drag-and-drop upload, camera on mobile, wall tags, consent notice), **Model** (open floor-plan editor), **Designs** (cards; Current state pinned, duplicate, rename, delete, compare) |
| Floor-plan editor | See §7.6 |
| Planner | Slim top bar (name, undo/redo, view switcher Orbit/Walk/Plan, day/evening, save state, export). Collapsible left panel: Catalogue · Paint · Floors · Ceiling. Contextual right panel: selected item (dimensions, rotation, variant, lock, duplicate, delete). Bottom sheet on mobile. |
| Compare | Two designs side by side (or toggle), linked cameras, design pickers |
| Account | Profile · Change password · Sign out everywhere · Delete account (typed confirmation + password) |

**Admin (web):** Users (data-dense table, search, status/role filters, sortable columns, pagination, row actions: activate/deactivate, send reset email, set temporary password, all through confirm dialogs) · Audit log (filterable table, expandable details) · Catalogue (table + edit drawer with GLB/thumbnail upload, 3D preview, licence fields, retire/restore) · Room templates (list + editor reusing the floor-plan editor).

---

## 9. Testing strategy

| Layer | Tooling | What |
|---|---|---|
| Domain | xUnit v3 + AwesomeAssertions | Invariants, geometry validation, scene validation, admin rules, schema migrators. Shared JSON fixtures. |
| Application | xUnit v3 + NSubstitute | Handlers with fakes, validators, refresh rotation and reuse logic, lockout escalation. **≥ 80 % line coverage gate** (Domain + Application). |
| API integration | `WebApplicationFactory` + Testcontainers SQL Server 2025 (one container per assembly, Respawn between tests) | Every endpoint: happy path, validation, **401/403/404 matrix**, **IDOR (user B → user A)**, **vertical escalation (user → admin)**, upload pipeline with crafted files (polyglots, wrong magic, oversized dimensions, EXIF GPS stripped, SVG/MVG rejected), refresh reuse, cookie flags, security headers, rate limits. |
| Frontend unit | Vitest (Angular's runner) | Services, interceptors (single-flight refresh), guards, stores, **engine**: geometry, snapping, OBB collision, containment, command stack, unit conversion, schema validators against the shared fixtures. |
| Component | Vitest + Angular testing utilities | Auth forms, dashboard, admin users table, planner toolbar keyboard operation. |
| E2E | Playwright (Chromium + mobile viewport 360×800) | register → confirm (Mailpit API) → create project → add room → place furniture → paint wall → save → reload shows same scene. Admin: deactivate user → user can't log in; temporary password → forced change. Axe accessibility scan on key pages. |
| Mobile | Manual checklist + `assembleDebug` in CI | Camera/gallery upload, secure storage, back button, touch gestures. |

---

## 10. Tooling and CI

- **Exact pins everywhere.**
  - npm: `save-exact=true` in `.npmrc`, `package-lock.json` committed, CI runs `npm ci`.
  - NuGet: Central Package Management (`Directory.Packages.props`), `RestorePackagesWithLockFile`, CI runs `--locked-mode`.
  - `global.json` pins the SDK and `.nvmrc` pins Node.
- **Backend quality.** `TreatWarningsAsErrors`, `AnalysisLevel=latest-recommended`, nullable enabled, `NuGetAudit` set to error on moderate or higher, and `dotnet format --verify-no-changes`.
- **Frontend quality.** ESLint 10 (flat config) + angular-eslint + typescript-eslint, Prettier, Nx module boundaries, and a custom lint rule banning `bypassSecurityTrust*` and `innerHTML` bindings without review.
- **GitHub Actions** (`ci.yml`) runs on PRs and on main:
  1. `secrets`: gitleaks over the full history.
  2. `frontend`: `npm ci`, `nx affected -t lint test build`, bundle-budget and "no three in initial chunk" check, `npm audit --audit-level=high`.
  3. `backend`: restore `--locked-mode`, `dotnet format` check, build `-warnaserror`, tests with coverage gate (Testcontainers on the Ubuntu runner), and `dotnet list package --vulnerable --include-transitive`, failing on High or Critical.
  4. `api-types`: regenerate the OpenAPI document and TS types, and fail on diff.
  5. `e2e`: SQL service container + API + built web, then Playwright. Traces are uploaded on failure.
  6. `android`: `cap sync` + Gradle `assembleDebug` (JDK 21).
- **Dependabot** covers npm, NuGet, GitHub Actions, Gradle and Docker, grouped weekly. Third-party actions are pinned by commit SHA.
- **Local scripts (PowerShell):**
  - `dev-up.ps1` starts the containers, waits for SQL health, applies migrations, seeds the admin and catalogue, then starts the API and web.
  - `dev-down.ps1` and `reset-db.ps1` stop the environment and reset the database.
  - `seed-admin.ps1` prompts for credentials and writes them to user-secrets.
  - `gen-api-types.ps1` regenerates the API types.
  - `node scripts/catalogue/build-catalogue.mjs <kit.zip>` and `node scripts/catalogue/build-floors.mjs <folder>` rebuild the seed catalogue and floor textures from checked downloads (ADR-087).

---

## 11. Pinned versions (checked 2026-11-30)

| Area | Package / tool | Version | Note |
|---|---|---|---|
| Runtime | .NET SDK / runtime | **10.0.405 / 10.0.16** | LTS. .NET 11.0.0 (STS) is out but not LTS (ADR-002). 10.0.16 (2026-12-08) fixes CVE-2026-136581 and CVE-2026-128145 (denial of service). |
| | Node.js | **26.14.0** | Active LTS "Lithium" (ADR-003, ADR-048). npm 11 bundled. |
| | JDK | 21 (Temurin) | Required by Capacitor 8 / AGP |
| Frontend | Angular (core, cli, build, cdk) | **22.3.0** | |
| | TypeScript | **6.0.3** | Angular 22 requires `>=6.0 <6.1`. TS 7.0.2 is incompatible (ADR-004). |
| | Nx (+ @nx/angular, @nx/playwright, @nx/eslint) | **24.1.0** | Supports Angular `<23` |
| | Ionic (`@ionic/angular`) / ionicons | **9.0.14** / **8.1.1** | |
| | Capacitor core / cli / android | **8.6.3** | 9.0.0 released 2026-11-30. The upgrade is a separate chore (ADR-005, ADR-077). |
| | @capacitor/camera · filesystem · app · keyboard · status-bar · splash-screen | 8.2.7 · 8.1.6 · 8.1.2 · 8.0.6 · 8.0.4 · 8.0.2 | |
| | @aparajita/capacitor-secure-storage | **8.0.1** | Keystore-backed |
| | three / @types/three | **0.187.0** | |
| | @ngrx/signals | **22.0.1** | |
| | rxjs | 7.8.2 | |
| | @lucide/angular | 1.85.0 | ISC. The legacy `lucide-angular` caps at Angular 21. |
| | @fontsource-variable/fraunces, /inter | 5.3.0 | OFL |
| | vitest / @vitest/coverage-v8 / jsdom | **4.1.12** / 4.1.12 / 31.0.1 | Vitest 5 not yet supported by Nx 24.1 (ADR-039) |
| | @analogjs/vitest-angular, vite-plugin-angular / vite | 3.0.1 / 8.4.0 | Library unit tests (ADR-039) |
| | @axe-core/playwright | 4.14.1 | E2E accessibility scans (MPL-2.0, dev only) |
| | @playwright/test | **1.65.1** | |
| | eslint / angular-eslint / typescript-eslint / prettier | 10.16.0 / 22.8.0 / 8.74.0 / 3.10.1 | |
| | openapi-typescript | 7.13.0 | |
| | @gltf-transform/cli | 4.5.1 | asset pipeline (dev only) |
| Backend | Microsoft.AspNetCore.* / EF Core (SqlServer, Design) / Identity.EFCore / JwtBearer / OpenApi / Mvc.Testing / ApiDescription.Server / HealthChecks.EFCore | **10.0.16** | aligned to LTS runtime; transitive pins Microsoft.Bcl.Cryptography 10.0.16 and System.Text.Json 11.0.1 for the same advisories |
| | Scalar.AspNetCore | 3.4.0 | dev only |
| | Serilog.AspNetCore / Serilog.Settings.Configuration / Serilog.Sinks.File | 11.0.0 / 11.0.0 / 7.0.0 | 11.x targets net10.0 |
| | FluentValidation (+ DI extensions) | 12.2.0 | |
| | Magick.NET-Q8-AnyCPU | **15.1.1** | Apache-2.0, HEIC capable (ADR-010) |
| | Azure.Storage.Blobs / Azure.Identity | 12.30.2 / 1.21.0 | |
| | Azure.Extensions.AspNetCore.DataProtection.Blobs / .Keys | 1.5.5 / 1.6.5 | |
| | MailKit / Azure.Communication.Email | 5.0.0 / 1.1.0 | |
| Tests | xunit.v3 / Microsoft.Testing.Extensions.CodeCoverage / .TrxReport | 4.0.3 / 18.12.0 / 2.5.3 | Microsoft Testing Platform runner (ADR-040) |
| | AwesomeAssertions | **9.6.0** | Apache-2.0 fork of FluentAssertions 7 (ADR-009) |
| | Testcontainers.MsSql / Testcontainers.XunitV3 | 4.17.0 | |
| | NSubstitute / Respawn | 6.2.0 / 7.0.0 | |
| Containers | SQL Server | `mcr.microsoft.com/mssql/server:2025-CU9-GDR1-ubuntu-24.04` | Developer edition locally |
| | Azurite | `mcr.microsoft.com/azure-storage/azurite:3.38.0` | optional profile |
| | Mailpit | `axllent/mailpit:v1.34.1` | dev SMTP + UI |
| CI tools | gitleaks | 8.30.1 | |
| Assets | KTX-Software (`toktx`) | 4.4.2 | only for `process-assets.ps1` |

Versions are re-checked at the start of each phase. Patch bumps arrive through Dependabot, and minor or major bumps get an ADR entry.

---

## 12. Phase checklist

Each phase ends with the Definition of Done from CLAUDE.md §11, a summary, and a stop for approval.

- [x] **Phase 0: Plan.** This document, DECISIONS.md, pinned versions.
- [x] **Phase 1: Foundations.** (approved 2026-12-02)
  - [x] Prerequisites verified (§13). `docker-compose.yml` with SQL Server, Mailpit and Azurite (profile).
  - [x] .NET solution (4 projects + 3 test projects), CPM, lock files, analyzers, `global.json`, Serilog, ProblemDetails, security headers, health checks.
  - [x] EF Core `AppDbContext` with Identity schema and the first migration. Integration test harness (Testcontainers + Respawn).
  - [x] Nx workspace, `apps/web`, `apps/mobile` (Capacitor Android platform added), the libs skeleton with tags and boundaries.
  - [x] `libs/shared/ui`: tokens, fonts, base styles, Ionic theme map, base layout (header/footer/shell), button/card/status-badge primitives (form fields move to Phase 2 with the first forms).
  - [x] Health wired end to end: the web footer status badge and the mobile home screen call `/health/ready` through the proxy or CORS.
  - [x] Dev proxy, CSP nonce injection, SPA hosting from the API (prod config).
  - [x] CI pipeline (written; runs on first push to GitHub), Dependabot, `scripts/dev-up.ps1` and `dev-down.ps1`, README, SECURITY.md skeleton, ASSETS.md.
- [x] **Phase 2: Auth & accounts.** (approved 2026-12-02)
  - [x] Identity on `AddIdentityCore` (PBKDF2 210k iterations, unique email, confirmation required); escalating lockout; HIBP range check with bundled fallback; generic errors with dummy hashing.
  - [x] JWT access tokens (10 min) bound to the security stamp; refresh-token families with rotation, channel binding, atomic reuse detection (ADR-013, ADR-052); forced-password-change scoped token.
  - [x] Every auth and account endpoint, rate limits, Origin + antiforgery on cookie endpoints, background email outbox with templates (Mailpit in dev), audit entries for sensitive actions, admin seeding from secrets (`scripts/seed-admin.ps1`), delete-account erasure with storage-deletion outbox.
  - [x] `libs/shared/data-access`: token stores (web cookie + Web Locks, mobile Keystore), single-flight refresh, interceptors, guards, safe return URLs. `libs/shared/ui`: accessible form primitives.
  - [x] Web auth and account screens; mobile auth and account screens (Ionic) with Keystore storage.
  - [x] Tests: 169 server (Domain 100%, Application 98.6% coverage), 52 data-access, 13 UI, 24 web, 19 mobile, 30 Playwright E2E against real SQL Server, Mailpit and HIBP.
  - [ ] Gap: no emulator or device on the dev machine, so the Keystore adapter and the zoneless Ionic app are verified in unit tests, a browser preview against the real API, and a successful `assembleDebug`, but not on Android itself.
- [x] **Phase 3: Admin console.** (approved 2026-12-03)
  - [x] Domain: `RoomGeometry` v1 with validation and normalisation, parametric `RoomShapes`, catalogue items and room templates (four built-ins seeded read-only), storage keys and the deletion outbox entity.
  - [x] Admin API: users (search, filter, sort, page; deactivate and activate with self-protection and a serializable last-admin check; reset email; temporary password with forced change), audit log with filters, catalogue and template CRUD with `If-Match` concurrency, retire and restore, uploads. Rate limits for uploads and admin password actions.
  - [x] Files: hardened Magick.NET image pipeline (ADR-010), `GlbInspector`, `IMalwareScanner` hook, `IFileStorage` (local + Azure Blob with user-delegation SAS), `/media` endpoint with HMAC-signed private URLs, deletion outbox worker (ADR-062, ADR-063, ADR-064).
  - [x] Web admin console: users, audit log, catalogue list and editor (GLB and thumbnail uploads), template list and parametric editor with a live plan preview. `libs/admin/state` (SignalStores), shared dialog, pagination and table styles.
  - [x] Fixes found by the Phase 3 E2E run: lost-update race in sign-in bookkeeping and lockout counting (overlapping sign-ins returned 500; parallel wrong guesses escaped lockout; ADR-066), fonts hidden by `/media` (ADR-067), a reset-email crash in the users table, phone overflow on table pages.
  - [x] Tests: 356 server (Domain 94.3%, Application 95.9% coverage; including Azurite storage tests and a route-discovered vertical-escalation matrix), 52 data-access, 32 util, 20 UI, 25 admin-state, 43 web, 19 mobile, 45 Playwright E2E (two consecutive green runs).
  - [ ] Gap: the admin console is web-only, as planned (ADR-024). The 3D template preview waits for the Phase 6 engine (ADR-061).
- [x] **Phase 4: Projects, rooms & photos.** (approved 2026-12-03)
  - [x] Domain and API: projects (single room or house), rooms by floor with ordering and templates, photos with wall tags. Ownership as EF Core named query filters (ADR-070), soft delete with a 30-day restore (ADR-073; since ADR-166 a project is deleted for good), quotas held exact by application locks (ADR-072), hierarchical storage keys deleted by prefix (ADR-071).
  - [x] Photos through the Phase 3 pipeline: consent gate, magic bytes, size and dimension checks (oversized PNG headers now report "too large"), re-encode with metadata stripped, thumbnails, signed URLs.
  - [x] Jobs: soft-delete purge, token cleanup, audit IP retention and the orphan sweep with a safety stop (ADR-074).
  - [x] Fix found while testing: account deletion counted wrong passwords with a racy read-modify-write. Now one shared atomic counter (ADR-075). Photo consent is atomic and audited.
  - [x] Web: dashboard (search, type filter, sort, recently deleted with undo and restore until ADR-166), new-project dialog, project page (rooms by floor, add, rename, reorder, delete), room page (drag-and-drop and file picker, upload queue with progress, cancel and retry, gallery, wall tags, viewer, delete), consent dialog, privacy notice photo and retention sections.
  - [x] Android: project list, project and room pages, camera and gallery through `@capacitor/camera` 8.2.7 with no extra permissions (ADR-077), consent sheet.
  - [x] Shared `projects-state` library (ADR-076).
  - [x] Tests: route-discovered IDOR matrix (another user gets 404 with no side effects, anonymous callers get 401, queries without a user see no rows), quota races proven to fail without the lock, hostile-file theory, maintenance jobs, domain and validator tests. Store, web and mobile component tests. Playwright flows. Totals: 445 server (Domain 95.3%, Application 96.6% coverage), 52 data-access, 32 util, 20 UI, 25 admin-state, 20 projects-state, 56 web, 28 mobile, 53 Playwright E2E (two consecutive green runs).
  - [ ] Gaps: HEIC decoding has no automated test: Magick.NET reads HEIC but can't write it (no HEVC encoder), so tests can't generate a fixture. A small, openly licensed sample file is a Phase 8 item (it needs a licence entry in ASSETS.md). Capacitor 9 upgrade pending (ADR-077).
- [x] **Phase 5: Room modelling.** (approved 2026-12-03) RoomGeometry v1 (C# + TS + shared fixtures), `IRoomReconstructionProvider` + manual provider, SVG floor-plan editor (snapping, typed lengths, units), templates, openings, ceiling height, photo reference panel, wall-texture rectification, 3D extrusion preview.
  - [x] One geometry rule set in C# and TS, checked against `fixtures/room-geometry/cases.json`. Passage openings. Fix found while testing: normalising a clockwise outline renumbered the walls, so the stored document failed validation when loaded again; both suites now re-validate normalised output (ADR-080).
  - [x] `PUT /rooms/{id}/geometry` with required `If-Match` (428/412) through `RoomReconstruction` and the manual provider; removed walls clear tags and textures (ADR-081). Wall textures: create (rectified, one per wall), list, delete (ADR-082).
  - [x] `planner-engine`, `planner-three` (dynamic only) and `planner-floorplan` libraries (ADR-083). Editor: draw, drag, snap, zoom, keyboard control, typed metric/imperial lengths, openings, ceiling height, templates, undo/redo, conflict handling, unsaved-changes guard (ADR-084). Photo panel with click-to-tag, texture picker, lazy 3D view. Web and Android routes.
  - [x] Found while verifying: the web initial bundle was already 412 kB at the end of Phase 4 (over the 400 kB warning budget) because `@lucide/angular` was eagerly imported; now 338 kB with a CI check (ADR-085). The Android app lacked the shared primitive styles that the floorplan library uses (ADR-086).
  - [x] Tests: 509 server (Domain 96.9%, Application 96.9% coverage), 89 engine, 6 three, 17 floorplan, 21 projects-state, 18 admin-state, 52 data-access, 32 util, 20 UI, 56 web, 28 mobile, 59 Playwright E2E (two consecutive green runs). Android debug build; phone-sized check of the Android preview (plan, save, 3D, dialog).
  - [ ] Gaps: the Android preview check is a manual script, not CI. Wall textures are shown in the 3D view only (the plan stays schematic).
- [x] **Phase 6: Planner.** (approved 2026-12-03) Asset pipeline and seeded catalogue (ASSETS.md), SceneDocument v1, command stack, placement, move/rotate/resize/duplicate/delete/lock, snapping and collision warnings, measurements, paint/floors/ceiling, recent colours, orbit + walkthrough + plan views, lighting toggle, touch gestures, autosave with ETags, performance budget checks.
  - [x] Catalogue: 71 CC0 Kenney models sized to real dimensions with colour variants, thumbnails and mounting heights, built by a checked script and seeded at startup through the upload pipeline (ADR-087). Eight CC0 floor materials as WebP (ADR-088).
  - [x] `SceneDocument` v1 in C# and TS with shared fixtures; designs keep retired items, and responses carry the catalogue entries they place (ADR-089). `PUT /designs/{id}/scene` with `If-Match`; recent colours per project (ADR-090).
  - [x] Engine: editing operations, snapshot history with merged gestures, wall and corner snapping, 15° turns, overlap and outside-the-walls warnings with height ranges and floor coverings, wall clearances, free-spot placement (ADR-093).
  - [x] Three.js: furniture layer (model cache, variants, placeholders, selection box, rotate ring), finishes (paint sheens, PBR floors, photo walls), day/evening lighting with `RoomEnvironment` (ADR-091), orbit with sphere-fit framing, walkthrough with collision and an on-screen pad, picking, drag and rotate.
  - [x] `planner-feature` library: store with autosave, conflicts and validation (ADR-092); 3D and plan views; catalogue, paint, floor, ceiling and item panels; keyboard control; bottom sheets on phones (ADR-094). Web and Android routes, "Furnish and decorate" on room pages, leave-page flush.
  - [x] Found while verifying: items pressed in from the catalogue stacked at the centre (now `freeSpot`); walk mode was ignored when the view opened in it; the room was framed too small; SVG plan text vanished under a CSS `font` shorthand; the Android preview showed the walk pad behind the tools sheet, wall labels crossing walls and the item sheet hiding the selection.
  - [x] Tests: 562 server (Domain 97.3%, Application 97.2% coverage), 157 engine, 14 three, 28 planner-feature, 17 floorplan, 21 projects-state, 18 admin-state, 52 data-access, 32 util, 20 UI, 2 models, 56 web, 28 mobile, 66 Playwright E2E (two consecutive green runs). Android debug build; phone-sized check of the Android planner (3D, catalogue, item sheet, paint, plan, walk, autosave).
  - [ ] Gaps: no device, so the 3 s load and frame-rate targets are measured on a phone in Phase 8 (E2E checks load timing with software WebGL: design shown in about 0.7 s, every model in about 4.4 s; ADR-094). The planner is checked by touch emulation, not real gestures on a device.
- [x] **Phase 7: Designs & export.** (approved 2026-12-03) Multiple designs, duplicate, rename, delete, compare (side-by-side and toggle), PNG export (web download, mobile share), design thumbnails, house overview by floor.
  - [x] Server: blank and copied proposals as separate endpoints, rename with optional `If-Match`, delete with the outbox, 20 designs per room under an application lock (ADR-096); renders in a `DesignThumbnail` table through the image pipeline, preferred as room and project covers (ADR-095).
  - [x] 3D: `DesignStage` and `CompareView`, two designs drawn by one renderer and one camera with scissor viewports (ADR-097); PNG export at 2× and WebP renders, both without editing marks.
  - [x] Planner: Export image (3D or plan), renders after saves and on leaving (ADR-099); compare page with pickers, swap, 3D or plan, side by side or one at a time, and a "What differs" table; read-only plan view; plan-only fallback without WebGL (ADR-100).
  - [x] Web: designs on the room page (cards with renders, new from a copy or the empty room, rename, copy, compare, delete), `/app/compare`, design counts on room cards. Android: designs list with action sheets and alerts, compare page, room covers and counts, exports to the share sheet (ADR-098, ADR-101).
  - [x] Found while verifying: exports and renders showed the selection ring, handle, wall guides and warning outlines; plan exports set inline styles that the production CSP blocks (dev servers send no CSP, so only the production-like E2E saw it); the compare table called default walls "photo of the wall" in rooms without photos; a server test compared signed URLs whose expiry ticks each second; WebGL specs running side by side starved the E2E machine (ADR-102). Also: Phase 6 had shipped with a failing spec type-check step that a truncated log hid, fixed at the start of this phase.
  - [x] Tests: 571 server (Domain 97.4%, Application 97.3% coverage), 157 engine, 23 three, 42 planner-feature, 17 floorplan, 25 projects-state, 18 admin-state, 52 data-access, 32 util, 20 UI, 2 models, 58 web, 33 mobile, 72 Playwright E2E (two consecutive green runs). Android debug build (no new permissions); phone-sized check of the Android preview (designs list, renders, planner export, copy via action sheet and alert, compare).
  - [ ] Gaps: the share sheet is checked in the browser preview (download) and by unit tests, not on a device. Narrowing the Android FileProvider paths and the Capacitor 9 upgrade are Phase 8 items. A house view arranging rooms on one plan remains a stretch goal; the project page lists rooms by floor with their renders and design counts.
- [x] **Phase 8: Hardening & release.** (approved 2026-12-04) OWASP Top 10 / ASVS L2 re-audit with fixes, dependency review, privacy follow-ups, admin TOTP 2FA, accessibility pass, signed Android release, production guide.
  - [x] Dependencies: patch updates across the stack; Capacitor stays on 8 (secure-storage plugin peers on ^8, ADR-103). `npm audit` and the NuGet check clean.
  - [x] Privacy (owner's 2026-12-03 decisions): notice v2 acknowledged at registration with version and time, photo consent withdrawal, POPIA s18 details from `Legal:*` configuration with a production start-up check (ADR-104). **The owner fills in the details and has the notice reviewed by a lawyer before launch.**
  - [x] Admin two-step verification: TOTP with QR enrolment, single-use codes, recovery codes, required for the admin console when enabled, audited, counted towards lockout, admin reset, sign-in on web and Android (ADR-105).
  - [x] Re-audit fixes: Data Protection key ring in Blob wrapped by Key Vault (ADR-030 was never wired); `X-Forwarded-For` trusted only from configured or platform proxies (empty lists meant "trust all", a per-IP rate-limit bypass; ADR-107); CSP extra sources validated; Android `FileProvider` narrowed to exports; mobile CSP origin check in CI and before release builds; client aborts no longer logged as errors; HEIC upload test with a self-made fixture.
  - [x] Accessibility: axe on every non-3D page and the main dialogs at both viewports, keyboard-only E2E; fixed the skip link on deep pages and scoped single-letter planner shortcuts to view focus (WCAG 2.1.4, ADR-106). docs/ACCESSIBILITY.md lists the manual checks.
  - [x] Release: signing and version from environment variables, `mobile:android-release` (release check, build, sync, AAB + APK), verified with a throwaway key; brand launcher icons and splash; docs/RELEASE.md. Performance targets and the device procedure in docs/PERFORMANCE.md. Production on Azure South Africa North in docs/PRODUCTION.md (EF migration bundle verified).
  - [x] Tests: 654 server (Domain 97.5%, Application 97.5% coverage), 157 engine, 23 three, 42 planner-feature, 17 floorplan, 25 projects-state, 18 admin-state, 59 data-access, 32 util, 20 UI, 2 models, 74 web, 37 mobile, 85 Playwright E2E (two consecutive green runs); every CI step green locally with real exit codes; gitleaks full history clean; Android debug build; 360 px smoke.
  - [ ] Owner actions (can't be done here): the on-device performance pass and share-sheet/camera check (no Android device on the build machine), the TalkBack and NVDA checks, the s18 details and legal review, the final application id, the production deployment.
- [ ] **Phase 9: Rooms from photos.** (proposed 2026-12-08, assisted mode chosen 2026-12-10; design in §15, ADR-108 to ADR-116) The room's furniture, doors and windows found in photos on our own server and placed in a design, a photo-taking tutorial for web and Android, and a photo check with advice before building.
  - [x] 9a Spike: pipeline on synthetic renders and the owner's three rooms; native binaries; timings and memory. Detection and the photo check work; the automatic floor plan does not ([PHASE9-SPIKE.md](PHASE9-SPIKE.md)). The owner chose assisted mode.
  - [x] Server: `Reconstruction` jobs (atomic claim, leases, limits, expiry), `IRoomVision` (OWLv2 on ONNX Runtime, OpenCvSharp statistics, fake for Development and Testing), photo check with advice codes, placement by wall with noise rules (ADR-111), catalogue matching, openings, `PhotoReconstructionProvider`, endpoints, model manifest with hash checks. Privacy notice v3 **and photo notice v2**, with consent checked when a job starts or builds (ADR-116).
  - [x] Apps: tutorial (own SVG illustrations, web and Android versions), room size, photo-to-wall assignment (guided capture on Android), check results with Retake (Android) or Change photos (web) and Build anyway, progress, review, accept into a design, open in 3D; the room page shows a running or waiting job.
  - [x] Tests: 739 server (Domain 97.8%, Application 97.0% coverage), 158 engine, 23 three, 42 planner-feature, 17 floorplan, 25 projects-state, 13 reconstruction, 18 admin-state, 59 data-access, 32 util, 20 UI, 2 models, 74 web, 40 mobile, 87 Playwright E2E (the photo flow green twice in a row, at 1280 px and 360 px, with axe at every step). Real-model test on the owner's bedroom, kitchen (Kitchen3 flagged blurry) and bathroom photos, locally. gitleaks clean on the phase's commits; npm audit and the NuGet check clean at high/critical; `gen-api-types -Check` and `dotnet format` clean; Android debug build.
  - [ ] Gaps: no Android device, so guided capture is checked by unit tests and the browser fallback, not a real camera. The web's photo check offers "Change photos" (back to choosing, choices kept, add photos there) rather than a per-photo Replace button. Detection still proposes some wrong items (a bed in a kitchen, bathroom fittings seen through a door); low scores start unticked and the review is where they're removed. Real job timings on App Service are measured at the first production jobs (PRODUCTION.md §2).
  - *Exit:* a user can go from photos to an editable 3D room with movable furniture on web and Android; the photo check gives specific advice; the §15.2 assisted-mode target holds on the owner's rooms; every Definition of Done item holds.
- [x] **Phase 10: Owner feedback from first use.** (requested 2026-12-11; design in §16, ADR-117 to ADR-120) Password guidance, about 150 catalogue items with matching detection labels and labelled boxes for anything unmatched, and right-angled room shapes in the photo flow.
  - [x] Password guidance (web, Android, server messages).
  - [x] Room shapes: rectangle, L-shape and custom with recesses and box-outs; N-wall photos and capture; placement inside the polygon.
  - [x] Labelled boxes and scene schema v2.
  - [x] Catalogue inventory, about 80 new low-poly items, ASSETS.md (81 added: 41 from the kit, 40 generated; 153 in all).
  - [x] Detection labels, query re-export, per-label thresholds, real-model test (66 labels; results in ADR-118).
  - [x] Tests and full gate (run with Phase 11's, 2026-12-16; results under Phase 11).
  - *Exit:* every new-password screen says what makes a good password; an L-shaped or boxed-out room can be built from photos and nothing lands outside it; everything found in the owner's photos becomes a catalogue item or a labelled box; every Definition of Done item holds.
  - *Note (2026-12-16):* the owner tested this build and moved on to Phase 11, so the Phase 10 tests and full gate run together with Phase 11's.
- [x] **Phase 11: Resize rooms, real doors and windows, stricter detection.** (requested and approved 2026-12-16; design in §17, ADR-121 to ADR-126)
  - [x] Engine and schemas: wall drag, room size, furniture follows and stays inside, door and window styles, dimension lines in the scene.
  - [x] Server: `PUT /designs/{id}/room`, stricter doors, measured windows, collapsed duplicates, real-model run.
  - [x] 3D and 2D: door frames and leaves, see-through framed windows, backdrop, plan symbols.
  - [x] Floor-plan editor and design planner: drag walls, room size panel, opening handles and styles, Move inside, Tidy duplicates, dimension lines, gaps to furniture.
  - [x] Review: photo crops, tappable plan preview, tick or untick all (web and Android).
  - [x] Tests and the full gate (with Phase 10's), 2026-12-16: 825 server tests (coverage 98.6% Domain, 98.4% Application), every front-end project's lint, tests and build, two consecutive full E2E runs (90/90 each, no retries), gitleaks over 152 commits, npm and NuGet audits clean, API types current, debug APK built. Bugs found while checking in a real browser are fixed (wall drag going the wrong way when the item panel closed, cut-off tool tabs, an `aria-controls` pointing at a closed panel on phones, a strict-template type error only the Android build caught).
  - [ ] Gaps: no Android device, so the review crops, the plan taps and the Room tab are checked in the Pixel 7 emulation and unit tests, not on a phone. Dragging walls in 3D is checked by hand in a desktop browser, with no E2E test. The 30-item load budget test passes, but its room has no doors or windows, so the opening meshes weren't timed. The owner's crowded room and its re-run from photos need the owner's own data (the spike rooms' photos aren't on this machine; ADR-124 has the results for the rooms that are).
  - *Exit:* the owner's crowded room can be made bigger from the planner without changing any item's size; rebuilt from the same photos it has no doors on cupboards and one item per real object; windows are see-through with frames and doors have a frame and leaf in 3D; every Definition of Done item holds.
  - *Approved:* Phases 10 and 11 approved by the owner on 2026-12-16 (moving on to the Planner 5D-style phases).
- [ ] **Phase 12: Planner tool rail, Build and Furnish menus, interior walls, wall and room selection.** (requested 2026-12-16 after watching Planner 5D's editor; design in §18, ADR-127 to ADR-132)
  - [x] Docs: §18, ADRs, CLAUDE.md.
  - [x] Engine and schemas: interior walls, wall length, room shapes on an existing room, entry and garage doors, arched doorways (C#, TS, fixtures).
  - [x] Server: catalogue lists (favourites and recent) with tests; the Construction category; the new build items in the seed.
  - [x] Catalogue: columns, fireplaces, a partition screen and five forms, drawn by our script; room photos with licences in ASSETS.md.
  - [x] 3D and 2D: interior walls, entry and garage doors, arches; hide a wall (the ceiling already hides itself in the orbit view and shows in the walkthrough).
  - [x] Planner: tool rail and panels, Furnish by room, My items, Build panel, draw walls, wall, opening and room bars, Measure on the toolbar. Web and Android.
  - *As built (2026-12-17):* a wall, a door or window, or the room is selected by a click in the plan or a tap in 3D. A selected wall drags in both views with Build closed (any wall drags with Build open, as in Phase 11), inside walls drag in 3D too, and arrow keys move the selected wall or opening wherever the focus is. While a wall is dragged the plan's lengths beside each wall and the wall bar's inside and outside lengths update live; the 3D view shows them in the wall bar rather than in the scene. Doors and windows slide along their wall in the plan; in 3D they are selected and edited from their bar but not dragged.
  - [x] Tests and the full gate, 2026-12-17: 844 server tests (coverage 98.6% Domain, 98.4% Application), 260 engine, 72 planner-feature, 43 three, 24 floorplan, 75 web, 43 mobile and the other libraries' tests; every front-end project's lint, tests and build; two consecutive full E2E runs (96/96 each, no retries); gitleaks over 168 commits; npm audit and the NuGet check clean at high/critical; API types current; `dotnet format` clean; debug APK built. Found while checking: selects showed their first option instead of the saved choice (a door's style, a photo's wall tag and three more), a double-click didn't stop drawing walls in Chrome, an axe contrast failure that was a mid-fade colour, and the planner's stylesheet over its warning budget (ADR-127).
  - [ ] Gaps: no Android device. In the phone emulation the 3D view shows a large light rectangle while a bottom sheet is open (WebGL output, not a page element; it also happens with the item sheet, so it predates Phase 12), which needs a look on a real phone. Doors and windows slide along their wall in the plan but not in 3D. npm audit lists 13 moderate or low advisories in the Nx dev tools (no change to the lock file since 3 December).
  - [x] Finishing (owner's requests after trying it, 2026-12-17; §18.8, ADR-133 to ADR-135): an action ring round whatever is selected, Build in folding groups with smaller tiles, and a sky with stars, a moon and a ground grid in every 3D view.
    - **Gate, 2026-12-17:**
      - **Server:** 844 tests; coverage 98.6% Domain, 98.4% Application.
      - **Front end:** 88 planner-feature, 49 three, 24 floorplan, 260 engine, 75 web, 43 mobile and the other libraries' tests; every project's lint, tests and build.
      - **E2E:** two consecutive full runs, 96/96 each, no retries.
      - **Other checks:** gitleaks over 176 commits; npm audit and the NuGet check clean at high/critical; API types current; `dotnet format` clean; debug APK built.
      - **Screenshots:** desktop and phone, day and night, low views of the horizon, and an exported PNG.
    - **Found while checking:**
      - the sky and ground shaders showed colours darker than chosen (no colour-space conversion), so the day grid looked like dark tiles;
      - the moon sat behind the opening view;
      - on a phone the item sheet covered half the ring;
      - "back" in Build focused the wrong element;
      - Turn 90° snapped to multiples of 90°.
  - [x] Rooms from photos (owner, after trying it, 2026-12-17; §15.1 step 3): no tick box before choosing a photo's wall on the web, and Delete on the photo list on the web and Android.
  - [x] Closing the ring (owner, after trying it, 2026-12-17; ADR-133 amended): a Close button in every ring, and a press anywhere outside the view closes it too, keeping the selection; a click in the view away from the selection deselects.
    - **Gate:** every front-end project's lint, tests and build (88 planner-feature tests); spec types and the bundle check; E2E 96/96 in two consecutive runs with no retries. The server was unchanged.
    - **Found while checking:** on the phone project with four workers, two of four runs timed out waiting 5 s for the address of a page that opens 3D, although the app had navigated within a second. Software rendering held the page, as the planner tests already allow for. Those waits now allow 20 s, as the planner and photo tests do.
  - *Exit:* every Build and Furnish entry the owner listed (except outdoor, stairs and roofs, which are Phases 14 and 15) can be found from the rail and placed; a wall or the room can be selected and edited in 2D and 3D; favourites follow the user between the web and Android; every Definition of Done item holds.
- [x] **Phase 13: New-project choices, smart wizard and tracing a floor plan** (§19, ADR-136 to ADR-139; the owner chose several rooms per traced plan, 2026-12-17).
  - [x] Engine: the wizard's furnishing rules and looks; tracing helpers (scale, snapping, outlines to rooms).
  - [x] Server: floor plans (upload pipeline, scale, drafts), batch rooms with positions, a project or room created with its first scene, photo notice version 3, deletion.
  - [x] Web: the three choices, the wizard, the trace page, Build → Room wizard.
  - [x] Android: the same.
  - [x] Gate (2026-12-18; approved the same day): every front-end project's lint, tests and build; spec types, catalogue, bundle and Android release checks; server 885/885 tests (Domain 98.1%, Application 97.9% coverage); E2E 100/100 in two consecutive runs with no retries; gitleaks over 204 commits clean. As built in §19.7.
    - **Found while checking:** tracing lost the last second of edits on reload; the plan was off-screen on phones when tracing started; focus was lost after choosing a way to start; hidden headings showed; the tracer never measured its real size (labels, handles and the snap radius were half size on phones); the scale length showed "0".
    - **Not checked:** the Android camera and gallery flow on a real phone (unit tests, build and release check only).
  - *Exit:* a furnished room can be made with the wizard and a two-room plan traced into two rooms with the right sizes and positions, on the web and Android; every Definition of Done item holds.
- [x] **Phase 14: A whole house: floors, joined rooms, stairs and roofs** (§20, ADR-140 to ADR-145). Includes adding and changing rooms while staying in the 3D view (asked for on 2026-12-17). The owner chose one house editor for building and furnishing, and whole-house versions (2026-12-18).
  - [x] Engine: house transforms and auto-layout; joining and shared walls; items between rooms; floors; stairs; roofs; the house document and undo.
  - [x] Server: `HouseLayout`, `HouseVersion`, room turns and designs per version; existing houses move over on first open, not in a migration (§20.11); the house endpoints and the one save.
  - [x] 3D: the house builder (shared walls, stairs, holes, railings, roofs), floor visibility, cut-away walls, walkthrough across rooms and floors. Instancing was not built: the house budget held without it (§20.11).
  - [x] Web: the house editor, rooms in 2D and 3D, stairs and roofs, house versions, compare and export.
  - [x] Android: the same.
  - [x] Gate (2026-12-18; approved the same day): every front-end project's lint, tests and build; spec types, catalogue, bundle and Android release checks; server 967/967 tests (Domain 97.8%, Application 98.6% coverage); E2E green in two consecutive runs with no retries (desktop, phone and both 3D groups); gitleaks over 237 commits clean. As built in §20.11.
    - **Found while checking:** a furniture drag across rooms on a phone never ended (autosave waited for good); the roof over the edited floor stayed hidden; the walkthrough started in mid-air over a stair's opening; walls between rooms took the outside colour; furniture on a stair wasn't flagged; a ceiling raised on the room page blocked every later house save; the coverage script failed in Windows PowerShell 5.1.
    - **AppSec review (2026-12-18):** no security findings; its variant search found that accepting rooms from photos into a new design still made a design of its own for a house room, now refused like the design endpoints (server 968/968).
    - **Not checked:** the Android house editor on a real phone (unit tests, build and release check only).
  - *Exit:* a traced two-room house opens joined; rooms can be added and changed in 2D and 3D; furniture moves between rooms; a second floor with stairs and a roof saves and reloads; Proposal A covers the whole house and compares with the current state; the house budget holds; every Definition of Done item holds.
- [x] **Phase 15: Outdoors: plot, paths, lawns, fences, trees, pools and garden** (§21, ADR-146 to ADR-151). The owner chose (2026-12-18): the plot and its ground shared by every version and the garden per version; flat ground by default with slopes (hills, mountains, rocky ground) chosen when the house is made or later; houses only; the plot typed or dragged, or traced over the uploaded plan.
  - [x] Engine: the plot, the ground (height points, tools, levelling round the house), the garden document and its rules, layout schema 2, what lies where, compare's Outside list, shared fixtures.
  - [x] Server: layout schema 2, `HouseVersion.GardenJson`, the garden in the one save, the ground option on new houses, the Outdoor category and its items.
  - [x] Assets: outdoor models and ground textures (CC0), recorded in ASSETS.md.
  - [x] 3D: the ground, surfaces, paths, fences and hedges, pools and decks, instancing, the house on a slope, the walkthrough outdoors.
  - [x] Web: the Outdoor panel, plot and ground editing, tracing the plot, the garden in 2D and 3D, the ground choice, compare.
  - [x] Android: the same (the shared house editor, and the ground choice on a new house).
  - [x] Gate (2026-12-19; approved the same day): every front-end project's lint, tests and build; spec types, catalogue, bundle and Android release checks; server 1047/1047 tests (Domain 97.7%, Application 98.6% coverage); E2E 112/112 in two consecutive runs with no retries; gitleaks over 264 commits clean. As built in §21.13.
    - **Found while checking:** pressing an item opened the side bar and re-framed the plan, so drags carried items metres off; the ring round a selection didn't follow a resized house plan (and a phone page could scroll sideways); a far slope or hill lifted the ground by the house; the ground ramped across a cell at the house's pad instead of stepping; two spec type errors; a mobile test that spent its time budget importing the planner.
    - **AppSec review (2026-12-19):** one Low finding, fixed before Phase 16. A null entry in a request list (the garden's surfaces, paths and pools, the layout's floors, and the Phase 14 save's `created`, `rooms`, `scenes` and `deleted`) reached code that read its fields and gave a 500. Every API request now refuses a null list entry as the JSON is read (400), and the layout and garden checks in the engine and the server refuse one with a shared message.
    - **Not checked:** frame rates (including 30 fps on a mid-range Android phone) and the outdoor tools by touch on a real phone.
  - *Exit:* a sloped house's plot traced and shaped; a lawn, a path, a fence with a gate, a pool and trees placed and saved; a chair moved from a room to the garden; Proposal A with a pool compares with the current state; the budget holds; the AppSec review is reported; every Definition of Done item holds.
- [ ] **Phase 16: Finding rooms on a floor plan** (§22, ADR-152 to ADR-156). The spike is done (`docs/PHASE16-SPIKE.md`): suggestions in the tracer after the scale is set, checked by the user.
  - [x] Spike (2026-12-19): 99 % of rooms on generated plans with the scale; clean real drawings mostly right, rendered and historic ones partly or not at all.
  - [x] Server: the draft's `suggested` field, the recognizer, `POST /floor-plans/{id}/find-rooms`, limits, tests.
  - [x] Engine: merging, keeping and removing suggestions.
  - [x] Web and Android: Find rooms and the review in the tracer. As built in §22.8.
  - [x] Gate (2026-12-19): server 1,087 passed (2 explicit measuring tests skipped), Domain 97.7 % and Application 98.6 % coverage; front end 1,164 tests (libraries 1,019, web 89, mobile 56), lint, spec types, builds and the bundle check; E2E 114 of 114 twice in a row with no retries; Android debug build; npm and NuGet audits with no high or critical; gitleaks over 280 commits clean; API types up to date. The gate found one server bug, fixed: see §22.8.
  - [ ] AppSec review of the whole application: report given to the owner; fixes wait for the owner's choice.
  - *Exit:* on a plan we draw, Find rooms suggests both rooms and the door; kept and made into rooms, their sizes are within 50 mm; another user's plan is 404; nothing is stored until the user saves; every Definition of Done item holds.
- [ ] **Phase 17: Rooms from video.** (owner's choice, 2026-12-16; moved after Phases 12 to 16 the same day) Not designed yet. Planned with a spike, as Phase 9 was.

---

## 13. Prerequisites, risks and open questions

### Prerequisites on this machine (found during Phase 0)

| Item | Found | Needed |
|---|---|---|
| .NET SDK | 10.0.402, 10.0.403 → **10.0.404 installed** | **10.0.404** (pinned in `global.json`) |
| Node.js | 24.22.1 → **26.14.0 installed** | **26.14.0 LTS** |
| Docker Desktop | **installed (29.10.1)**, WSL 2 backend | Needed for SQL Server, Mailpit and Testcontainers |
| Android SDK | present (platform 36); **`ANDROID_HOME` set** | Debug APK builds locally |
| JDK | Temurin 21.0.12 ✓ | 21 |
| Git identity | **set for this repo** | |

### Risks

| Risk | Mitigation |
|---|---|
| **Realistic CC0 furniture is scarce.** Kenney and Quaternius models are stylised and can clash with the premium aesthetic. | Prefer Poly Haven models for hero items, use a consistent neutral re-material pass in the asset pipeline, and give placeholder boxes a refined look (soft-edged, labelled) rather than an obviously unfinished one. |
| WebGL performance on low-end Android WebViews | Render on demand, lower DPR and shadow maps on touch devices, small assets (ADR-088), load marks for remote profiling (ADR-094). No device was available in Phase 6, so the device test is in Phase 8. |
| Ionic 9 + Angular 22 zoneless compatibility | Verify in Phase 1. Fallback is zone-based change detection in the mobile app only. |
| Capacitor 9 just shipped | Stay on 8.3.x. Reassess in Phase 8 once secure storage and camera support 9. |
| HEIC decoding relies on libheif/libde265 inside Magick.NET native binaries (HEVC patent and LGPL questions) | Server-side SaaS use only, never distributed. Noted for legal review. HEIC can be disabled by configuration without code changes. |
| Strict refresh rotation (no grace) may log users out after a dropped network response | Accepted as a security trade-off. The client retries with backoff before giving up, and the UI explains "session ended". Revisit with real telemetry. |
| ImageMagick's history of CVEs | Explicit coder, policy allow-list, resource limits, Dependabot on Magick.NET, and re-encoding before storage. Raw input is never served. |
| **Phase 9: photos don't give accurate floor plans.** Confirmed by the spike: single-photo depth isn't consistent and free-form photos can't be joined. | Assisted mode (§15): the user gives the size and assigns photos to walls; positions are proposals the user adjusts; a metric-depth model is tested later as a second provider version. |
| Phase 9: CPU cost of the models on App Service | Background jobs, one at a time per instance, fixed input sizes, per-user limits; measured in the spike and sized in PRODUCTION.md. A separate worker (Container Apps job) is the next step if needed. |

### Decisions taken that you may want to override at review

Each is recorded as an ADR with its rationale. Changing any of them now is cheap.

1. **Minimal APIs** (feature endpoint groups) instead of MVC controllers (ADR-007).
2. **Sage `#7A8F7B`** as the single accent, plus `#4F6250` for text-level contrast (ADR-025).
3. **API serves the SPA** in production for same-origin cookies and CSP (ADR-011).
4. **Capacitor 8.3.7**, not 9.0.0 (ADR-005).
5. **AwesomeAssertions** instead of FluentAssertions, which is commercially licensed since v8 (ADR-009). CLAUDE.md has been updated.
6. **Magick.NET** instead of ImageSharp, for HEIC support and licensing (ADR-010). CLAUDE.md has been updated.
7. **Admin console is web-only**. The mobile app has no admin screens (ADR-024).

---

## 14. Future (document only)

ARCore measurement (`ArCoreMeasurementProvider` via a Capacitor plugin; Phase 9 finds furniture in photos, §15), an automatic floor plan from photos (a metric-depth model such as MoGe-2, with guided capture from one spot; PHASE9-SPIKE.md), capturing a room by video (Phase 17), photo-textured cut-outs of real furniture, iOS build (Capacitor platform code is already isolated, and `capacitor://localhost` is reserved in CORS), multi-room house-plan stitching, view-only share links for clients, Google sign-in (Identity external logins), role-management UI (the roles table already supports it), furniture shopping links, dark mode (the tokens are ready), static prerendering of the landing page. From Planner 5D's public pages (Phase 11 review): AI design from a text or voice description, tracing an uploaded floor-plan image, auto-furnishing a room from its size and type, stairs.

---

## 15. Phase 9 design: rooms from photos (revised 2026-12-10: assisted mode)

The owner asked, after launch prep, for four things: build the 3D room from photos of its walls, make the furniture in the photos movable, teach people which photos to take, and check the photos before building. Owner decisions (2026-12-08):
- detected furniture becomes the **closest catalogue model**;
- the analysis runs **on our own server** with open-licence models, so photos never go to an outside AI service;
- the user supplies the room's real size.

The 9a spike ([PHASE9-SPIKE.md](PHASE9-SPIKE.md)) found two things:
- furniture, door and window detection and the photo check work;
- an automatic floor plan from single photos does not. Depth from one photo isn't consistent enough, and photos taken from different spots can't be joined.

On 2026-12-10 the owner chose **assisted mode**:
- the user gives the room's **length and width** (or keeps the floor plan they drew);
- tags each photo with the wall it shows;
- the server finds the furniture, doors and windows and proposes where they go;
- the user reviews the proposal and accepts it.

A metric-depth model (MoGe-2) can be tested later as a second provider version, but only if it meets the original targets. ADR-108 to ADR-115 record the design.

### 15.1 What the user does

The room page's Photos tab gets **Create 3D room from photos** (web and Android). It opens a short flow:

1. **How to take photos.** A tutorial of illustrated steps (§15.5). It opens by itself the first time, and "How to take photos" keeps it one tap away.
2. **Room size.** Two choices, plus an optional ceiling height that defaults to the room's current one:
   - **Rectangle:** length and width in the user's units, pre-filled when the current plan is a rectangle.
   - **Keep my floor plan:** offered when the room has a plan drawn in the editor, of any shape.
3. **Photos and walls.** A mini plan labels the walls. Every photo is assigned to the wall it mainly shows.
   - **Android:** a guided camera sequence. The user taps the wall they face first and takes the photo; "Turn right" moves to the next wall automatically until every wall has a photo, then come optional close-ups of the door and windows.
   - **Web:** each photo in the room (new uploads or photos already there) has a wall list. Choosing a wall uses the photo, and leaving "Which wall?" leaves it out; there is no tick box first (owner's request, 2026-12-17). Wall tags already on the photos pre-fill the list.
   - **Deleting:** a photo uploaded or taken by mistake can be deleted from this list, on the web and Android, after a confirmation. It is deleted from the room too. On Android, the wall whose photo was deleted waits for a new photo or Skip.
   - Uploads go through the existing pipeline and consent gate (§4.5, §4.10).
4. **Photo check** (§15.3). Photos that pass go straight on. Otherwise the user sees specific advice, such as "Photo 3 is blurry: retake it" or "No photo shows wall C", with:
   - **Retake** on Android, which opens the camera for that wall;
   - **Replace** and **Add photo** on the web;
   - **Build anyway** with a warning, except when no photo is usable.

   Changing the photos starts a new check.
5. **Finding furniture.** A background job with a progress bar ("Looking at photo 3 of 8"). The user can leave; the room page shows the status and the result when it is ready.
6. **Review.** The room plan with the proposed items and openings drawn on it, and a list of what was found. Each entry shows:
   - a crop of the user's own photo (CSS cropping of the photo's signed thumbnail URL from the room's photo list; no canvas);
   - the catalogue item chosen, with up to two alternatives;
   - **Keep**, **Swap** or **Remove**, and how sure the detection was.

   Doors and windows can be kept or removed. Objects seen through a doorway are listed as "probably in another room" and start unticked. Objects with no catalogue equivalent (a fan, say) are listed as "not in the catalogue". Fine positioning happens in the planner after accepting, with its full set of tools.
7. **Accept.** In one transaction:
   - the room's geometry is replaced when a new rectangle was chosen or openings were added (with the room's `If-Match`, through `IRoomReconstructionProvider`);
   - each photo is tagged with its wall;
   - the kept items are placed in the **Current state** design if it has no items. Otherwise the user chooses between replacing its items and a new design called "From photos", subject to the 20-design limit.

   The planner then opens in the 3D view. Orbit, walkthrough and every editing tool work as for any room, because the result is ordinary `RoomGeometry` v1 and `SceneDocument` v1.

If the room already has a drawn floor plan and the user chose a rectangle, the accept step warns that the plan will be replaced. Existing designs keep their items, and the planner's outside-the-walls warnings flag any that no longer fit.

### 15.2 Pipeline (server)

`PhotoReconstructionProvider` implements `IRoomReconstructionProvider` and stamps `source.provider = "photo"`.
- **Input** (`PhotoReconstructionInput`): the target geometry, the photo-to-wall assignments, and the openings and items the user kept.
- **Vision** sits behind `IRoomVision` in Infrastructure: OWLv2 on ONNX Runtime, plus image statistics from OpenCvSharp.
- **Application** holds the check rules, placement and catalogue matching, which are testable without models.

Each photo is read from the stored, already re-encoded WebP, never the upload, and decoded by the hardened Magick.NET pipeline (ADR-010) at the size each step needs.

1. **Quality.** On a copy with a 1024 px long edge:
   - sharpness (variance of the Laplacian);
   - the number of long straight lines (OpenCV line segment detector, segments longer than 3 % of the image);
   - mean brightness and clipped shadows and highlights;
   - tilt (the median lean of near-vertical lines).
2. **Objects.** OWLv2 on a 960 × 960 padded copy. Its text queries are precomputed at export, one set per label: about 30 furniture labels plus "door" and "window". It returns boxes with scores, with non-maximum suppression per label.

Placement for a photo assigned to wall *W* (interior face from corner *A* to *B*, length *L*). Seen from inside the room, *B* is at the photo's left and *A* at its right.

3. **Along the wall.** The box's horizontal centre *f* (0–1 across the photo) gives a point at (1 − *f*) · *L* from *A*, clamped so the item stays on the wall.
4. **Away from the wall.** Items that normally stand against a wall (wardrobes, beds, fridges, stoves, counters, cabinets, toilets, basins, baths, showers, bookcases, TV units, desks, washing machines) sit with their back to it, 20 mm off.
   Free-standing items (tables, coffee tables, chairs, armchairs, rugs, plants, lamps) are moved into the room by an amount that grows as the bottom of the box gets nearer the bottom of the photo (nearer the camera). This is capped at half the room's depth.
   Every item faces into the room. Wall-mounted items (mirrors, wall cabinets, televisions, monitors) take their catalogue height above the floor.
5. **Another room.** A box mostly inside a door's box in the same photo is marked "probably in another room".
6. **Merging.** The same label seen in two photos within the larger of the item's width and depth (typically an item in a corner, seen from both walls) is merged, keeping the stronger detection.
7. **Catalogue match** (ADR-111). Each label maps to active catalogue items through a fixed list of name words, so an admin-added "King bed" still matches "bed" while "Bedside table" is excluded. The estimated width (the box's share of the wall) and the box's proportions choose between candidates, such as single or double bed, or sofa or corner sofa. Items keep their catalogue size, since widths from a photo are estimates, and up to two alternatives are offered.
8. **Openings.** Door and window boxes become openings on their wall:
   - **Doors:** width from the box, clamped to 700–1000 mm (otherwise 820 mm), height 2040 mm.
   - **Windows:** width from the box, height 1200 mm, sill 900 mm.

   Openings that overlap or don't fit are dropped. The result passes `RoomGeometryValidator`.
9. **Result.** The target geometry, proposed openings and items, each with its source photo, box, score and flags, and "not in the catalogue" sightings. These live in the job's result, not in the geometry or scene documents, so both schemas stay at version 1.

**Accuracy (assisted mode).** On the owner's three rooms, at least 80 % of large items (beds, sofas, tables, wardrobes, fridges, stoves, baths, showers, toilets) should be found with the right label and placed against the right wall. Positions are a starting point for the user to adjust, not measurements, and the review copy says so. A real-model regression test on the spike photos records the detections, so model or threshold changes show up (§15.8).

### 15.3 Photo check

The check is the job's first, fast stage (well under a second per photo). It returns advice as codes with parameters (photo ids, wall ids); the apps turn each code into a sentence and an action. The thresholds come from the spike photos ([PHASE9-SPIKE.md](PHASE9-SPIKE.md)).

| Check | Code | Kind |
|---|---|---|
| Blurry: sharpness < 40 **and** fewer than 60 long lines (sharpness alone misfires on plain walls) | `photo_blurry` | per photo, warning |
| Mean brightness < 60 or more than 20 % clipped shadows / > 200 or more than 20 % clipped highlights | `photo_too_dark` / `photo_too_bright` | per photo, warning |
| Long edge under 1600 px after re-encoding (sent through a messaging app, or a screenshot) | `photo_too_small` | per photo, warning |
| Leaning more than 8° (median of near-vertical lines) | `photo_tilted` | per photo, warning |
| A wall with no usable photo | `wall_without_photo {wallId}` | set, warning |
| No usable photo at all (every photo blurry, too dark or too bright) | `no_usable_photos` | set, blocks building |

The verdict is one of three:
- **ready:** building starts at once;
- **usable with warnings:** the user may build anyway;
- **not enough:** building is blocked, with the advice to add or retake photos.

A photo with a warning is still analysed when the user builds anyway. "No door found" can only be known after detection, so it appears as a note in the review. ADR-112.

### 15.4 Jobs, API and data

- **`Reconstruction` table:** owned (`OwnerId`, named query filters) and deleted with the room. It holds:
  - the status: `Queued`, `Checking`, `NeedsAttention`, `BuildQueued`, `Building`, `Proposed`, `Accepted`, `Failed`, `Cancelled` or `Expired`;
  - progress (step, done, total), the input, the check result and the proposal (JSON, versioned);
  - an error code, attempts, the lease, timestamps and a row version.

  `Photo` is unchanged: no EXIF value is kept (ADR-114 withdrawn).
- **`ReconstructionWorker`** (a hosted service):
  - **Claiming:** one atomic `UPDATE TOP (1) … WITH (UPDLOCK, READPAST) … OUTPUT` (raw SQL with parameters, justified in a comment) claims a job and sets a lease, so scaled-out instances never take the same job.
  - **Retries:** a job whose lease expired (its instance crashed) is retried once, then fails with `worker_lost`.
  - **Time limits:** one job runs at a time per instance by default (`Reconstruction:MaxConcurrentJobs`), with a time limit per photo and a deadline for the whole job.
  - **Saving:** results are written with the row version, so a job cancelled meanwhile stays cancelled.
- **Limits:**
  - one job per room in `Queued`, `Checking`, `BuildQueued` or `Building`; starting a new one replaces any older job of that room waiting in `NeedsAttention` or `Proposed`;
  - two such jobs per user;
  - 20 jobs started per user per rolling 24 hours, counted in the database under an application lock (exact across instances);
  - 1–30 photos per job, every one belonging to the room (404 otherwise), each assigned to a wall of the target geometry.

  Proposals and checks not acted on within 7 days expire. The maintenance worker clears their results and deletes finished jobs after 30 days.
- **Endpoints** (all Owner):
  - `GET /reconstructions/capabilities`: whether the feature is on (models present and verified), so the apps hide it otherwise.
  - `POST /rooms/{roomId}/reconstructions` `{shape: {kind: rectangle, lengthMm, widthMm} | {kind: current}, ceilingHeightMm?, photos: [{photoId, wallId}]}`: returns 202 with the job.
  - `GET /rooms/{roomId}/reconstructions`: the room's recent jobs (the room page's status).
  - `GET /reconstructions/{id}`: status, progress, check advice, the proposal when ready, and the catalogue items it uses. Crops use the room's photo list, so the job holds no signed URLs.
  - `POST /reconstructions/{id}/build`: continue after a check with warnings.
  - `POST /reconstructions/{id}/accept` `{items: [{id, catalogueItemId}], openingIds: [], target: current | new-design | replace-current}`: applies in one transaction. The room version recorded when the job started is compared with the room's, so a room changed since returns 412 (`room_changed`); `current` returns 409 (`design_not_empty`) when the current state already has furniture.
  - `POST /reconstructions/{id}/cancel`.
- The route-discovered IDOR and escalation matrices pick these up automatically.

### 15.5 Tutorial

The steps are drawn for Spacecraft as SVG line drawings in the design tokens (no third-party images, ADR-115). Each has one or two sentences and alt text. The content is shared data in the new library; each app shows it in its own shell (web dialog, Ionic modal), with Back, Next, step dots and keyboard support.

- **Android (taking photos):**
  - lights on and curtains open;
  - hold the phone sideways at chest height and level;
  - stand with your back to the opposite wall (in a small room, stand in the doorway or a corner and use the 0.5× lens) and photograph the whole wall with the floor and ceiling in the picture;
  - don't let the bed or a table fill the bottom of the photo;
  - turn right for the next wall until every wall has a photo;
  - then the door and any window;
  - finally measure the room's length and width.
- **Web (choosing photos):** good and poor examples side by side:
  - whole walls with floor and ceiling, not close-ups;
  - original files, not ones sent through messaging apps (they are shrunk);
  - no filters, no panoramas;
  - all from the same visit;
  - then assign each photo to its wall and enter the measurements.
- The tutorial opens by itself until the user has built one room or ticks "Don't show this again". That is a non-sensitive preference in `localStorage` (the WebView's own storage on Android), behind one reviewed helper in the shared library, listed in the storage notice (privacy notice version 3).

### 15.6 Security and privacy

- **No new upload surface.** Jobs take ids of photos the user already uploaded through the hardened pipeline. The vision code reads only stored, re-encoded files and decodes them with the hardened Magick.NET settings. The upload path is unchanged.
- **Models are trusted code** (ADR-113):
  - ONNX files are exported once from pinned upstream revisions with a pinned Python toolchain (`tools/model-export/`, run by `scripts/export-models.ps1`).
  - Each file is recorded with its SHA-256 in the committed `models/manifest.json`. The files live in a git-ignored folder in development and a private `models` blob container in production.
  - The API verifies every hash before loading and refuses files not in the manifest. Models are never user-supplied.
  - Production start-up fails if the feature is on and a hash doesn't match.
- **Denial of service.** Bounded queue, per-room, per-user and daily limits, a fixed model input size, a time limit per photo and a job deadline.
- **Privacy.**
  - Processing stays in our region and is used only to build the user's room; nothing trains models.
  - Proposals describe the inside of a home, so they are owned data: deleted with the room or account, and expired after 7 days.
  - The privacy notice gets a version 3 paragraph on automated analysis, acknowledged through the ADR-104 prompt. This goes into the owner's lawyer review.
  - Logs record timings, counts and outcome codes only.
- **Licences.** OWLv2 is Apache-2.0, OpenCV and OpenCvSharp are Apache-2.0, ONNX Runtime is MIT. Depth Anything V2 Small (Apache-2.0) was tested in the spike and isn't shipped.
  Rejected for licensing: the larger Depth Anything V2 weights (non-commercial), the metric indoor checkpoints (no licence stated), Ultralytics YOLO (AGPL), SegFormer (NVIDIA non-commercial). ASSETS.md gets a models section.

### 15.7 Order of work

1. **Spike (9a): done** ([PHASE9-SPIKE.md](PHASE9-SPIKE.md)); the owner chose assisted mode on 2026-12-10.
2. **Server:**
   - domain and table;
   - vision behind `IRoomVision` (with a fake for Development and Testing only);
   - check rules, placement, matching;
   - the worker and endpoints;
   - privacy notice v3;
   - configuration and start-up checks, the model manifest and the export script.
3. **Shared library** `libs/projects/reconstruction`: API store, tutorial content, check-advice texts, review model.
4. **Web and Android:** the flows, tutorial, guided capture, review screen and accept.
5. **Docs:** SECURITY.md (new rows), PRODUCTION.md (App Service size, model container), ASSETS.md, README, ACCESSIBILITY.md.

### 15.8 Testing

- **Unit:**
  - check rules at the thresholds;
  - placement (each wall direction, both corner ends, free-standing offsets, clamping);
  - another-room flags and merging;
  - catalogue matching and alternatives;
  - opening mapping and conflict dropping;
  - the job state machine.
- **Real-model test** (local, `scripts/test-vision.ps1`, needs the exported models): the spike photos through the real pipeline, asserting the furniture found per room and the photo-check result (Kitchen3 blurry, the others not).
  The photos are personal data and are never committed, so CI runs the rest of the suite against the fake vision, and this test is a release-gate step recorded in the phase summary.
- **Integration (Testcontainers):**
  - every endpoint for the happy path, validation, 401/403/404 and IDOR;
  - photo ids from another room or user;
  - the room, user and daily limits under concurrent requests, shown to fail without the guard;
  - two workers racing for one job;
  - lease expiry and retry;
  - expiry and cleanup;
  - accept with a stale room version (412), and cancel during a build.

  The fake `IRoomVision` is allowed only in Development and Testing (start-up check).
- **E2E (Playwright, production-like build, fake vision):**
  - the full flow: tutorial → room size → photos and walls → check with advice → replace a photo → build → review → accept → 3D view → move a detected item → reload;
  - Build anyway;
  - axe on the tutorial, check and review screens at both viewports;
  - keyboard-only wall assignment.
- **Android:** guided capture in the browser preview. The real camera and on-device timing are owner checks, as before.

### 15.9 Pins

| Package / model | Version | Licence | Note |
|---|---|---|---|
| Microsoft.ML.OnnxRuntime | 1.32.0 | MIT | CPU; native files for win-x64 and linux-x64 in the package |
| OpenCvSharp4 + OpenCvSharp4.runtime.win + OpenCvSharp4.official.runtime.linux-x64 | 4.14.0.20261127 | Apache-2.0 | line detection, Laplacian, statistics |
| OWLv2 base patch16 ensemble (`google/owlv2-base-patch16-ensemble`) | commit pinned in `tools/model-export/export.py` | Apache-2.0 | image head exported to ONNX with precomputed text queries, 960 × 960 input; about 9 s per photo on a 12-thread CPU |

## 16. Phase 10 design: owner feedback from first use (2026-12-11)

The owner tried the running app on 2026-12-11 and asked for three changes. They chose every recommended option (ADR-117 to ADR-120):
- **Password guidance:** say what makes a good password, not only why one was refused. Capitals, numbers and symbols are suggested, never required (NIST 800-63B; CLAUDE.md section 3 is unchanged).
- **More furniture and decor**, so more of what is in a photo becomes an item. Same low-poly style as the current 71 models, about 150 items in total. Anything found that still has no model becomes a **labelled box** instead of being dropped.
- **Room shapes that aren't rectangles** inside the photo flow: right-angled corners, any wall length. The owner's own rooms have a boxed-out wall section in the kitchen and a recessed doorway in the bedroom.

### 16.1 Password guidance (ADR-117)

- A shared password-guidance block under every new-password field: sign-up, reset password, change password and the forced change at first sign-in, on web and Android.
  - **Rules, checked as you type:** at least 12 characters (with a count), at most 128, and not your email address or name. The breach check runs on the server when you continue, and the block says so.
  - **Tips (never errors):** "Three or four unrelated words make a strong password you can remember." "Adding a capital letter, a number or a symbol makes it stronger." "Don't reuse a password from another site."
- **Server messages say what to do instead:**
  - breached: "This password has appeared in a data breach, so attackers try it early. Choose a different one, such as three or four unrelated words.";
  - too short: the minimum, and how many more characters are needed;
  - name or email: the existing wording plus a suggestion.

  The client shows these server texts instead of a generic error.
- **Accessibility:** the rules are linked to the field with `aria-describedby`. Their state is shown by text and icon, not colour alone. A polite live region announces only changes in whether the rules are met, not every keystroke.
- **Shared logic:** `passwordChecks(password, { email, displayName })` in `libs/shared/util`, mirroring the server's context-word rule and tested against the same cases (a fixture in `fixtures/`, read by both the C# and TS tests).

### 16.2 More furniture, decor and detection labels (ADR-118, ADR-119)

- **Inventory first.** List the low-poly CC0 models available: the rest of the Kenney Furniture Kit (about 140 models, 71 used), other Kenney kits, and Quaternius furniture and interior packs. Check each licence file and record the archive SHA-256s in ASSETS.md before anything is used.
  - Simple shapes with no suitable model are drawn by our build script in the same style: picture frame, curtain panel, wall shelf, towel rail, blind.
- **Catalogue, about 150 items.** New groups:
  - storage: chest of drawers, dressing table, side table, TV stand, wall shelf, shoe rack;
  - seating: bench, stool, bean bag, dining set variants;
  - kitchen: dishwasher, built-in oven, kettle, toaster, coffee machine, countertop oven, kitchen island;
  - laundry: laundry basket, ironing board;
  - bathroom: towel rail, toilet-roll holder, shower screen;
  - comfort: radiator or heater, air conditioner, standing fan, ceiling fan;
  - decor: curtains, blinds, picture frame, wall clock, vase, cushion, basket, speaker.

  `scripts/catalogue/build-catalogue.mjs` learns a second source (Quaternius) and the generated shapes, with the same size rules, matte materials and thumbnails. *As built:* the kit's remaining furniture and decor (41 models) plus 40 generated shapes and the Box reached 153 items, so no second source was added.
- **Detection labels:** about 30 new labels to match: bedside table, chest of drawers, dressing table, side table, TV stand, shelf, bench, stool, dishwasher, oven, kettle, toaster, wall cabinet, curtains, blinds, picture, clock, vase, radiator, air conditioner, towel rail, laundry basket, ironing board, shoe rack, and more.
  - A new label kind, **wall-mounted**: curtains, pictures, clocks, wall cabinets, shelves and towel rails. Height comes from where the item sits in the photo, within the catalogue item's limits.
  - Ceiling items (lights, ceiling fans) go on the ceiling over their position on the floor plan.
  - `export.py` gets the new list; `export-models.ps1 -UpdateManifest` re-exports only the query file (the 365 MB model is unchanged), and `models/manifest.json` pins the new hash. Production picks it up with the next package.
  - More labels add almost no time, because text queries are worked out in advance, but they add wrong guesses. Each label gets its own score threshold, tuned on the owner's photos, and low scores start unticked in the review, as now.
  - *As built:* 66 labels (three were dropped after the test as too often wrong), a ceiling kind for lights and fans, and minimum scores on eleven labels. Results per room are in ADR-118.
- **Labelled boxes (ADR-119):** a detection with no catalogue model becomes a **"Box" item** at the size seen in the photo (clamped 100 mm to 3 m), labelled with what was found ("Fan").
  - A new generated catalogue item, "Box", with wide resize limits.
  - Scene schema version 2 adds an optional `label` on items: plain text, at most 60 characters, validated on the server and client, shown as text only. Version 1 scenes are read and upgraded on save.
  - The planner shows the label on the box and in the item panel. The user can rename it or swap it for a catalogue model ("Replace with…", filtered by the label).
  - The review lists boxes as "Fan (box)", ticked if the score is high enough.

### 16.3 Room shapes in the photo flow (ADR-120)

- **A "Room shape" step** replaces the rectangle-only form on web and Android. Options:
  - **Rectangle:** length and width, as now.
  - **L-shape:** four measurements, on a small diagram showing which is which.
  - **Custom:** start from a rectangle, then **add a recess or box-out** to any wall (where along the wall, how wide, how deep, in or out), as many times as needed.
  - **Keep my floor plan**, always shown when the room has a plan, with a link to edit it in the floor-plan editor.
- **Every wall is listed with an editable length**, numbered as on the live plan preview (`sc-proposal-plan`). Corners stay at 90°. Two walls, the last horizontal and the last vertical one, are **worked out from the others** so the shape always closes, and they are marked as such.
  - Errors are shown in plain words ("Wall 6 would be −20 cm: make wall 2 longer or wall 4 shorter"). Self-crossing shapes and walls under 100 mm are refused. Engine `geometry/shapes.ts` and `edit.ts` already cover templates, `setWallLength` and `splitWall`; new pure functions `rectilinearFromLengths` and `addNotch` are unit-tested there.
- **Photos and walls with N walls:**
  - Wall lists and the plan show every wall.
  - Android guided capture's "Turn right" follows wall order and **skips walls under 600 mm** by default (too short to photograph; they show in the neighbouring photos), with a way to include them.
  - The photo check's "no photo shows wall N" ignores walls under 600 mm.
- **Placement in non-rectangular rooms:**
  - the distance a free-standing item may move into the room is measured by a ray across the actual polygon, not the bounding box;
  - final positions are clamped inside the polygon, so nothing ends up in the missing corner of an L;
  - tests cover an L-shaped room and a room with a box-out.

### 16.4 Order of work

1. Password guidance: shared checks and fixture, server messages, web and Android components, tests.
2. Room shapes: engine functions, the shape step (web, Android), N-wall capture and check rules, polygon-aware placement.
3. Labelled boxes: scene v2 (engine, server validation and upgrade), the Box item, planner label display and replace, review wording.
4. Catalogue: inventory and licences, builder second source and generated shapes, about 80 new items, ASSETS.md.
5. Detection labels: label list and kinds, re-export queries, manifest, per-label thresholds tuned on the owner's photos.
6. Docs (ADRs, SECURITY.md rows for labels and scene v2, ASSETS.md, ACCESSIBILITY.md, README) and the full gate.

### 16.5 Testing

- **Unit:**
  - `passwordChecks` against the shared fixture (C# and TS);
  - rectilinear shapes (closing, notches, refusals);
  - N-wall `nextWall` and short-wall skipping;
  - placement in L-shaped and box-out rooms;
  - wall-mounted height;
  - box sizing and labels;
  - scene v1 to v2 upgrade;
  - label validation.
- **Integration:**
  - register, reset and change password return the new messages;
  - a reconstruction for an L-shaped room places nothing outside it;
  - unmatched detections become boxes;
  - a scene with an over-long label or markup in a label is refused.
- **Real-model test:** the owner's photos with the new labels, recording what is found per room before and after (local only).
- **E2E:**
  - password guidance on sign-up and change password (axe, keyboard);
  - photo flow with a custom shape (a box-out), assigning photos to six walls, a labelled box in the review and the planner, rename it, swap it for a catalogue model;
  - 360 px.

  Then the full gate as in Phase 9: two green E2E runs, coverage, audits, gitleaks, Android debug build.
- **Catalogue:** the builder's checks (licence entry, size limits, thumbnail) for every new item, and the planner load budget for a 30-item room re-measured with the new models.

## 17. Phase 11 design: resize rooms, real doors and windows, stricter detection (2026-12-16)

The owner used the Phase 10 build on two photo rooms ("Kitchen and Bedroom", 16 photos; "R1", 11 photos) and asked for these changes:
- change a room's size anywhere, keeping the furniture's real size;
- doors that weren't in the photos, and stricter detection;
- windows you can see through, with a frame;
- an entrance that looks like the photo;
- easier removal in the review;
- ideas from Planner 5D's room planner (behaviour only; CLAUDE.md rule 8 stands).

Rooms by video is the next phase after this one, not this one (CLAUDE.md section 9).

**What the saved rooms showed:**
- *Kitchen and Bedroom* (5 × 4 m L-shape, 31 items) has a door on all six walls and no window. The items have catalogue sizes. It is crowded because the same object seen in several photos became several items (three tall cupboards, two fridges, two of each wall cabinet) and because the room was typed at about 17 m².
- *R1* (4 × 3 m) has three doors and a 400 mm window, because window height and sill are fixed (1200 / 900 mm) and only the width is measured.
- In 3D a door is only a hole and a window a hole with faint glass, with no frame.

### 17.1 Resize a room anywhere (ADR-121)

- **Drag a whole wall** in or out in the floor-plan editor and in the design planner's 2D plan and 3D views. The wall's two corners slide along the neighbouring walls, so every angle is kept (corners stay square in a right-angled room). Live length labels show during the drag; snaps to a 10 mm step and to the other walls' lines.
- **Type the size:** a Room size panel with width and length (the bounding box), which moves the east-most or north-most walls, and every wall's length as now. Ceiling height there too.
- **Furniture keeps its size.** Items standing against a moved wall (back within 50 mm of its face) move with it; anything then outside is moved just inside, and the planner lists what moved. Undo reverts the room and the items in one step.
- **Shared shape:** a room's shape belongs to all its designs. The planner says so ("This room has 3 designs; their furniture is not moved") before the first change in a session. Other designs show the existing outside-the-walls warning, with **Move inside** to fix all at once.
- **Saving:** `PUT /designs/{id}/room` saves the room's geometry and this design's scene in one transaction, with both versions checked (`If-Match` for the design, `roomVersion` in the body; 412 if either is stale). It goes through `IRoomReconstructionProvider` like `PUT /rooms/{id}/geometry`, and removed walls lose tags and textures as before (ADR-081).

### 17.2 Doors and windows that look real (ADR-122, ADR-123)

- **Opening styles** (an optional `style` on openings, no schema version bump; ADR-122):
  - doors: `single` (default), `double` or `sliding`; a doorway with no door is the existing `passage` type;
  - windows: `casement` (default), `sliding` or `fixed`.

  Both validators (C# and TS) check it against the shared fixture cases.
- **3D:**
  - doors get a frame (architrave on the room side, lining through the wall) and a leaf, ajar 20° by default so a door reads as a door; `double` has two leaves, `sliding` a panel on a track, and a passage only the lining;
  - windows get a frame, a sill board, glazing bars by style and clear glass you can see through;
  - a soft sky-and-ground backdrop outside the room, seen through windows and open doors, built once and shared.
- **2D plan:** door swing arcs (hinge and swing), double arcs, sliding arrows; windows as three thin lines.
- **Editing:**
  - drag an opening along its wall and resize it with end handles in the floor-plan editor and the planner's plan view;
  - the inspector edits style, hinge, swing, width, height and sill;
  - a gallery of door and window types to drop onto a wall.

### 17.3 Stricter detection (ADR-124)

- **Doors** must look like doors in the photo, otherwise they are dropped:
  - inside the frame: not cut off by the photo's left or right edge (that was always the open door beside the camera);
  - tall: height at least 1.6 × width in pixels, at least 40 % of the photo's height and 7 % of its width;
  - reach the floor: bottom edge in the lower 35 % of the photo;
  - not mostly inside a higher-scoring furniture box from the same photo (doors of wardrobes and cupboards);
  - a minimum score of 0.48, tuned on the owner's photos.
- **Windows** take height and sill from the photo, using the same chest-height reference as wall-mounted items (ADR-118), within 300 to 2400 mm high, sill 0 to 1500 mm, and under the ceiling. A wall with curtains but no window gets an unticked "window behind curtains".
- **Collapse duplicates:** same-model items against one wall that overlap (centres closer than 90 % of their width) are one object found as several boxes. They become as many as fit in the width the boxes covered. Sightings from different photos were already merged (ADR-111).
- **Real-model test** on the owner's two photo rooms (27 photos; the spike rooms' photos aren't on this machine): doors, windows and items per room before and after, recorded in ADR-124.

### 17.4 Easier removal in the review (ADR-125)

- Each found item, door and window shows a **crop of the photo** it was found in (drawn on a canvas from the photo the user can already see, so there's no new endpoint and no new copy of the photo).
- The review's plan preview draws doors and windows, and **tapping anything on it selects that row**; a **Remove** button unticks it. Each group has "Untick all" and "Tick all".
- The crowded-room fix also applies to rooms already built: the planner's **Tidy duplicates** action (17.5) finds same-catalogue items closer than 300 mm and offers to remove the extras.

### 17.5 Planner extras from Planner 5D's public pages

- **Dimension lines:** add a measurement between any two points on the 2D plan (snaps to corners, walls and item edges); move or delete it. Stored per design (an optional scene `measures` list, at most 50; ADR-126).
- **Gaps while dragging:** the distance to the nearest walls (as now) and to the nearest furniture on each side.
- **Tidy duplicates** (17.4) and **Move inside** (17.1).
- Video capture, AI design from text, a floor-plan image to trace, auto-furnish, multi-room plans and share links stay in the Future list (§14).

### 17.6 Order of work

1. Docs: this plan, ADRs 121–126, CLAUDE.md.
2. Engine and schemas: wall drag, bounding-box resize, item follow and push inside, opening styles (C#, TS, fixtures), scene measures.
3. Server: `PUT /designs/{id}/room` with tests (ownership, escalation, concurrency, validation), detection rules, merging, window sizing; real-model run.
4. 3D and 2D drawing of doors, windows and the backdrop.
5. Floor-plan editor: wall drag, opening handles and styles, room size panel.
6. Design planner: room editing in plan and 3D, room-size panel, shared-shape notice, Move inside, Tidy duplicates, dimension lines, gaps.
7. Review: crops, tappable preview, untick all. Web and Android.
8. Docs and the full gate (also closing Phase 10's gate).

### 17.7 Testing

- **Unit:**
  - engine: wall drag keeps angles and refuses walls under 100 mm or a self-crossing shape; bounding-box resize on a rectangle, an L and a box-out; items follow and are pushed inside;
  - opening styles (both languages, shared fixture) and `measures` validation;
  - door, window and duplicate rules, window sizing.
- **Integration:**
  - `PUT /designs/{id}/room`: owner only (404 for another user, 403 for missing scope), If-Match and `roomVersion` stale gives 412 with nothing written, invalid geometry or scene gives 400 with nothing written, two parallel saves give exactly one winner;
  - added to the route-discovered security matrix;
  - a reconstruction with cupboard-door boxes proposes no door; duplicate sightings become one item.
- **3D:** builder tests for frames, leaves, glass and backdrop parts, and disposal.
- **E2E:**
  - resize a room in the planner by typing and by dragging a wall, then reload: the room is bigger and the bed kept its size;
  - change a door's style and hinge;
  - in the review, remove an item from the plan preview;
  - add a dimension line;
  - 360 px and axe on the new panels.
- **Look at the result:** 3D screenshots of each door and window style, the owner's two rooms re-built, the exported PNG.

## 18. Phase 12 design: planner tool rail, Build and Furnish menus, interior walls, wall and room selection (2026-12-16)

The owner had me watch Planner 5D's editor in a browser (their own project, observation and screenshots only; nothing saved) and asked for its workflows in Spacecraft. CLAUDE.md rule 8 stands: behaviour only, our own code, open-licence models and photos. The owner chose (2026-12-16): a whole house and outdoors across several phases, tracing a floor plan before automatic recognition, open-licence photos for the room tiles, and all of this before rooms from video. Phase 12 is the editor itself; the wizard and tracing (13), the house (14), outdoors (15) and automatic recognition (16) follow.

**What Planner 5D does that we don't:** a slim icon rail opens one panel at a time (Search, Build, Furnish, Outdoor, My items), each with its own search and an expand button. Build holds Draw walls, room shapes, a room wizard and the construction items (doors by kind, windows, archways, partitions, columns, fireplaces, simple forms). Furnish starts from rooms shown as photos. Clicking a wall or the floor selects it and shows a bar to edit its length, thickness or the room's height, in 2D and 3D alike.

### 18.1 Tool rail and panels (ADR-127)

- The planner's five tabs become a **rail**: Search, Build, Furnish, Finishes (paint, floor, ceiling) and My items. One panel is open at a time; it has a title, an Expand button (wider, three columns of cards on wide screens) and a Close button, so the canvas can use the whole width. Outdoors joins the rail in Phase 15, when there is something in it.
- **Phones:** the rail is a row of icons along the bottom and the panel is the existing bottom sheet.
- **Keyboard and screen readers:** the rail is a vertical toolbar (arrow keys move between its buttons); each button says what it opens and whether it is open (`aria-expanded`), and points at the panel only while the panel exists.
- **Search** looks through the furniture catalogue and the Build entries at once, grouped by where they come from.
- The Room tab's size fields, Move inside and Tidy duplicates move to Build → Room. Dimension lines get a **Measure** button on the toolbar.

### 18.2 Furnish by room (ADR-128)

- **Rooms** (the default) shows photo tiles: Living room, Kitchen, Dining room, Bedroom, Kids' room, Bathroom, Hallway, Office and Decor. A tile opens that room's furniture, with "All rooms" to go back. **Categories** is the existing catalogue view (search, category chips, size).
- A room's list is curated by catalogue item (an item can be in several rooms) in `scripts/catalogue/items.mjs`, and the catalogue script writes it to a generated file in the planner. Items added later from the admin console appear in the room that matches their category.
- **Photos:** nine open-licence photographs (CC0 preferred, CC-BY with credit), re-encoded to small WebP with no metadata, each recorded in `ASSETS.md`. No people, brands or logos.

### 18.3 Favourites and recent items (ADR-129)

- Every catalogue card gets a heart. **My items** has Recent (the last 24 items added to any design) and Favourites (up to 200).
- Both are stored per user on the server, so they follow the user between the web and Android: `GET /account/catalogue-lists`, `PUT` and `DELETE /account/catalogue-lists/favourites/{itemId}`, and `PUT /account/catalogue-lists/recent/{itemId}`. Each change is one row, so two devices saving at once can't lose a change. Unknown items give 404; a 201st favourite gives 409. Rows are deleted with the account.

### 18.4 Build panel

- **Room:** width and length (as the Room tab had), ceiling height, floor area, Move inside, Tidy duplicates, and **shapes** (rectangle, L, T, U, cut corner, angled). A shape keeps the room's width and length; doors and windows move to the wall on the same side, and any that don't fit are listed and dropped. Undo puts it all back.
- **Walls:** **Draw walls** adds interior walls (ADR-130): click to start, the length shows as you move, click to finish one wall and start the next from its end; Esc or a double-click stops. Ends snap to corners, other walls and a 10 mm grid; directions snap to 15° steps (Shift draws freely). For a keyboard, "Add a wall" puts a 1 m wall in the middle of the room, which the wall bar then sizes and moves.
- **Doors:** room door, double, sliding, **entry** and **garage** (ADR-131). **Windows:** casement, sliding, fixed. **Archways:** a plain doorway and an **arched** one. Pressing one adds it to the selected wall, or to the longest wall with space; it can then be dragged along the wall and resized in the plan, and its bar edits style, width, height, sill, hinge and swing, as the floor-plan editor does.
- **Construction items:** round and square columns, a fireplace and a wood stove, a folding-screen partition, and five forms (box, cylinder, sphere, cone, pyramid). They are catalogue items in a new **Construction** category, drawn by our catalogue script in the same style, placed and resized like furniture (forms resize widely).

### 18.5 Selecting a wall or the room (ADR-132)

- **A wall** (outer or interior) is selected by clicking it in the plan or in 3D. It is outlined, and a **wall bar** shows its inside length (editable), its outside length, its thickness (editable), Paint, **Hide in 3D** (for this visit only) and, for interior walls, Delete. A selected wall can be dragged; an unselected one still orbits in 3D, as now. While dragging, the inside and outside lengths show beside the wall.
- Changing an outer wall's length moves the next wall, keeping every angle (the same rule as the wall drag, ADR-121). Room changes still save with the design in one request (`PUT /designs/{id}/room`).
- **The room** is selected by clicking empty floor. Its bar shows the room name, floor area, ceiling height (editable), Floor and Paint all walls.
- Esc clears any selection. Arrow keys move a selected wall by 10 mm (Shift: 100 mm), as in the plan today.

### 18.6 Order of work

1. Docs: this section, ADRs 127–132, CLAUDE.md.
2. Engine and schemas: interior walls (C#, TS, fixtures), wall length, shapes on an existing room with openings kept, door styles `entry` and `garage`, passage style `arch`.
3. Server: catalogue lists (table, migration, endpoints, tests, security matrix), the Construction category, seeding the new items.
4. Catalogue: the new models and thumbnails, room collections, room photos, ASSETS.md.
5. 3D and 2D: interior walls, entry and garage doors, arches, hidden walls; plan symbols.
6. Planner: rail and panels, Furnish, My items, Search, Build, draw walls, wall, room and opening bars, Measure. Web and Android.
7. Docs and the full gate.

### 18.7 Testing

- **Unit:**
  - engine: interior wall validation and editing, wall length keeps angles and refuses crossings, shapes keep width and length and re-attach openings, door and passage styles (both languages, shared fixture);
  - server: catalogue lists (limits, order, trimming recent to 24, unknown items).
- **Integration:** the catalogue-list endpoints need a full session; one user never sees another's lists; parallel toggles of one favourite leave one row; account deletion removes the rows; added to the route-discovered security matrix.
- **Components:** the rail's keyboard and `aria-expanded`, Furnish rooms and back, the heart, the wall bar's length and thickness, drawing a wall, the room bar's height, Build adding a door to the selected wall.
- **3D:** builder tests for interior walls, arches and the new doors, and disposal.
- **E2E:** draw an interior wall and set its length; add an entry door and a column; favourite an item and find it in My items after a reload; set the ceiling height from the room bar; axe on every panel; 360 px.
- **Look at the result:** screenshots of every panel, the room photos, each new door and the arch in 3D, at desktop and 360 px.

### 18.8 Finishing Phase 12: action ring, Build groups, sky (2026-12-17)

The owner tried Phase 12 and asked for three more things before approving it, again after watching Planner 5D (behaviour only, rule 8). They chose (2026-12-17): leave out entries for Phases 13 to 15 until those phases; adding rooms in 3D waits for Phase 14; the sky shows everywhere (PNG export, compare, thumbnails and the walkthrough); and this is the end of Phase 12, with the full gate.

- **Action ring (ADR-133).** Clicking an item, a wall, a door or window, or the floor, in the plan or in 3D, pops a ring of round buttons out round it, one after another. The side bar stays.
  - **Item:** Colour, Duplicate, Turn 90°, favourite, Lock and Delete.
  - **Wall:** Paint, Add a door, Add a window, Hide in 3D, and Delete for inside walls.
  - **Door:** hinge on the other side, and Delete.
  - **Floor:** Floor, Paint the walls and Room size and shape.

  It follows the camera, stays inside the view and above a phone's sheet, hides during drags, and is a keyboard toolbar (arrows, Esc).

  After trying it, the owner asked for a way to close it: every ring ends with **Close**, and a press anywhere outside the view closes it too, keeping the selection in the side bar. A click in the view away from the selection deselects, so the first click on the floor closes the ring and the next selects the room.
- **Build in groups (ADR-134).** Two groups that fold open and shut:
  - **Create room:** Size and shape, Draw walls, Add a wall, Walls inside;
  - **Construction:** Doors, Windows, Archways, Columns, Fireplaces and stoves, Partitions, Forms.

  They are tiles two across (three on a phone), and each opens a page with a back button. Furniture cards are smaller (4:3 picture, two-line name, one-line size), so at least two rows of two show.
- **Sky (ADR-135).**
  - **Day:** a blue sky, pale at the horizon.
  - **Evening:** a deep blue sky with stars and a moon.
  - **Ground:** a faint grid of 0.5 m squares fading into the horizon.
  - All in shaders, with no images. It shows in the orbit view, the walkthrough, compare, thumbnails, PNG export and the room editor's preview. The plan's grid is a quarter-metre grid with stronger metre lines.
- **Testing:**
  - **Unit:** the ring's actions, outline, layout (spacing, kept in view, above a sheet, arcs), the planner wiring every action, the Build pages and their focus, the sky's colours, stars, moon, ground and disposal, and the stage turning it to night.
  - **E2E:** the ring turns an item, arrow keys move along it and Esc closes it; Build's pages hold the room size, doors and columns; axe on the Build pages.
  - **Screenshots:** desktop and phone, day and night, low views of the horizon, the ring in both views and over the phone sheet, and an exported PNG.

## 19. Phase 13 design: three ways to start, the room wizard and tracing a floor plan (2026-12-17)

Planner 5D starts a project three ways: from scratch, with a wizard that sizes and furnishes a room, or from an uploaded floor plan. The owner asked for all three (2026-12-16; behaviour only, CLAUDE.md rule 8). They chose tracing before automatic recognition, which is Phase 16 (2026-12-16). They also chose (2026-12-17) that tracing a whole-house plan makes **several rooms**, one per outline traced, and keeps where each room sits so Phase 14 can join them without tracing again. Nothing goes to an outside service: the wizard places furniture with our own rules on the device, and floor-plan images stay on our server, as photos do.

### 19.1 Three ways to start (ADR-136)

- **New project** opens a choice of three:
  - **Start from scratch:** today's dialog (name, a single room or a house). The room starts as a 3 × 4 m rectangle or an admin template.
  - **Room wizard** (§19.2): makes a single-room project with a sized, finished and furnished room.
  - **Trace a floor plan** (§19.3): makes a house project with one room per outline traced.
- **A house's Add room** offers the same three. Tracing there adds rooms to the house's plan, or uploads a new plan.
- **Build → Create room** gets the **Room wizard** entry left out in Phase 12. It runs on the open room and replaces its shape, finishes and furniture after asking. One undo puts everything back.
- **Android** has the same choices.

### 19.2 Room wizard (ADR-137)

- **The steps** (one screen each, with Back and Next):
  1. **Room type:** Living room, Bedroom, Kids' room, Kitchen, Dining room, Bathroom, Office or Hallway (the Furnish room photos).
  2. **Shape and size:** the Phase 12 shapes, with width, length and ceiling height. The floor area shows.
  3. **Door and windows:** the door's wall and where along it, and the number of windows and their walls. By default the door is near a corner of the south wall, with one window opposite.
  4. **Look:** four curated looks. Each is a wall colour, floor and ceiling from our existing paints and floors (for example Light and natural, Calm, Warm, Dark and modern).
  5. **Furniture:** Empty, Essentials or Fully furnished. **Try another layout** offers a different arrangement.
- **Preview:** a live 3D preview sits beside the steps on desktop and below them on phones. **Create** saves the project, room and design in one request, then opens the planner.
- **The furnishing rules** live in `planner/engine` (TypeScript, no Angular or Three.js). Each room type has an ordered list of pieces:
  - **an anchor:** the bed, sofa, dining table, desk, bath, kitchen run and so on;
  - **companions:** bedside tables either side of the bed, a coffee table in front of the sofa, chairs round the table;
  - **wall pieces:** a wardrobe, a bookcase, a TV unit facing the sofa;
  - **decor:** a rug, a plant, a lamp.

  Each piece lists the catalogue items it can use and a placement rule: against the longest free wall, opposite the door, in a corner, centred, or facing another piece.
- **Clearances:**
  - nothing in the door's swing, and 900 mm clear inside the doorway;
  - 600 mm walkways in front of beds, sofas and wardrobes, and 750 mm in front of drawers and kitchen runs;
  - nothing taller than the sill in front of a window.

  Placement uses the engine's footprints, wall snapping and overlap checks. A piece that doesn't fit is left out, and the wizard says which.
- **Layouts:** choices between equally good walls or items come from a seed. The same seed always gives the same layout, which the tests rely on, and Try another layout changes the seed.
- **Saving:** `POST /projects` takes an optional first room (name, geometry and the first design's scene), and `POST /projects/{id}/rooms` takes an optional scene. Both are checked by the same validators as the room and scene endpoints, so a project or room is never left half made.

### 19.3 Tracing a floor plan (ADR-138)

A full page at `/app/projects/{id}/plans/{planId}`, on the web and Android.

1. **Upload** a floor-plan image: JPEG, PNG, WebP or HEIC, or the camera on Android for a paper plan.
   - **Handling:** the photo pipeline as it is: magic bytes, size and pixel limits, re-encoded to WebP with the metadata stripped, random keys, signed URLs and the malware hook. Plans keep a long edge of up to 6000 px so thin lines and printed sizes stay readable.
   - **PDF is not accepted:** rendering PDFs on the server is a large attack surface. The page explains how to save a page as an image.
2. **Set the scale:** drag the ends of a line onto a length printed on the plan, or onto a wall you know, and type the length. A check follows ("this room is 3.62 × 4.10 m"). The scale can be set again at any time, and traced outlines follow it until the rooms are created. The plan turns in 90° steps.
3. **Trace rooms:** click each inside corner of a room.
   - **Snapping:** lines snap to right angles and 15° steps, and ends snap to the corners of rooms already traced, so shared walls line up. Each line's length shows as it is drawn.
   - **Finishing a room:** clicking the first corner closes the outline. The room is named from a suggested list (the wizard's room types, or any name).
   - **Keyboard:** arrow keys move a crosshair and Enter places a corner. Each closed outline lists its walls with length fields (the floor-plan editor's) so sizes can be typed.
   - **Phones:** pinch to zoom and pan, with a magnifier above the finger while placing a corner.
4. **Doors and windows** (optional): click a traced wall where the plan shows one, choose door, window or opening, and drag its ends to match.
5. **Ceiling height and floor:** one ceiling height for the floor (2.4 m by default), and the floor level.
6. **Create rooms:** every traced room is created at once, or none. Each gets its Current state design and opens in the planner like any room.

**Privacy:** a plan can show an address or names, so it is handled like a room photo:
- uploading needs photo consent, and the photo notice's version 3 names floor plans, so consent is asked again;
- plans are deleted with the project or the account, through the existing deletion outbox;
- a plan can be deleted on its own, and its rooms stay.

### 19.4 Floor plans and room positions (ADR-139)

- **`FloorPlan`** (owned, up to 10 per project, one or two per storey):
  - the image: storage key, thumbnail key, width and height in pixels, SHA-256, the sanitised original file name and the upload time;
  - placement: the scale (millimetres per pixel, with the two points and the typed length it came from), the rotation (0, 90, 180 or 270) and the floor level;
  - **`DraftJson`**: outlines not yet made into rooms, saved as the user works (at most 64 KB, validated). A reload or another device keeps the work.
- **`Room`** gains a nullable position on its floor: `PlanXMm`, `PlanYMm` (where the room's origin sits, in millimetres from the plan's top-left after scaling) and `FloorPlanId`. Deleting the plan clears `FloorPlanId` and keeps the position. The geometry stays room-local (each outline moves to start near 0,0), so the planner, photos and designs are unchanged. Phase 14 joins rooms from these positions. Traced rooms keep the plan's orientation, so no rotation is stored.
- **Endpoints:**
  - `POST /projects/{id}/floor-plans` (multipart; rate-limited like photo uploads; consent required);
  - `GET /projects/{id}/floor-plans`, `GET /floor-plans/{id}`, `PUT /floor-plans/{id}` (scale, rotation, floor level, draft) and `DELETE /floor-plans/{id}`;
  - `POST /projects/{id}/rooms/batch` with the floor plan, floor level, ceiling height and up to the project's room limit of rooms (name, geometry and position). It runs in one transaction.

  Every endpoint has ownership checks and IDOR tests, and joins the route-discovered security matrix.

### 19.5 Order of work

1. Docs: this section, ADRs 136 to 139, CLAUDE.md.
2. Engine:
   - the wizard's rules and looks;
   - tracing helpers: scale from two points, snapping, closing an outline, outline to room geometry with its origin, and shared corners.
3. Server:
   - `FloorPlan`, its migration, endpoints and upload pipeline;
   - batch rooms;
   - a project or room created with its first scene;
   - photo notice version 3, and deletion.
4. Web: the three choices, the wizard, the trace page and the Build entry.
5. Android: the same.
6. Docs and the full gate.

### 19.6 Testing

- **Unit:**
  - wizard: every room type at several sizes. Nothing overlaps or leaves the walls; door swings, doorways and walkways stay clear; no tall item stands in front of a window. The same seed gives the same layout, and a room too small for a piece leaves it out and says so.
  - tracing: scale from two points, snapping, closing an outline, outline to geometry and origin, shared corners;
  - server: floor-plan rules and batch validation.
- **Integration:**
  - upload: magic bytes, decompression bombs and PDF refused, and consent required;
  - ownership: IDOR on every endpoint;
  - batch: all or nothing, and the room limit;
  - deletion: deleting a plan keeps its rooms, and deleting the project or account removes the plan files.
- **Components and E2E:**
  - the three choices;
  - the wizard makes a furnished bedroom that opens in the planner and survives a reload;
  - tracing a two-room plan (an image we draw ourselves, with known sizes): set the scale, trace both rooms and a door, then create them. Both rooms are listed with the right sizes and positions.
  - axe on every new page, and 360 px.
- **Look at the result:** screenshots of every wizard step and of a result for each room type, and the trace page on desktop and a phone.

### 19.7 As built (2026-12-18)

Where the build differs from the design above, or settles something it left open:

- **Batch rooms:** the request has no separate ceiling field. Each room's geometry carries its ceiling height, and the trace page gives every room the one height typed for the floor. The default is 2.5 m, like every other new room, not the 2.4 m written above.
- **Notice versions:** the photo notice is version 3 and the privacy notice version 4, so everyone is asked for photo consent again before their next upload.
- **Drafts:** the server re-serialises a saved draft, so unknown fields are dropped rather than refused. Missing lists (`rooms`, a room's `points` or `openings`) are refused with 400.
- **Access:** `FloorPlan` has an owner filter and a soft-delete filter that goes through `Projects`, which has its own owner filter. The owner filter is therefore a second layer: a probe that removed it alone left the IDOR tests green, and removing both turned them red.
- **Room names:** a traced room is called "Room 1", "Room 2" and so on until renamed; the wizard's room types are offered as suggestions, and any name can be typed.
- **Saving the tracing:** the draft saves a second after each change with the plan's version. A 412 stops saving and asks for a reload, so two tabs can't overwrite each other. Leaving the page saves at once, and a reload or closed tab with unsaved tracing starts the save and asks the browser to warn, as the room and design editors do.
- **Doors and windows from a plan** start at their usual widths (door 820 mm, window 1200 mm, opening 900 mm) centred on the click, with the opening defaults for height and sill. Doors hinge left and open inwards; the planner changes that.
- **Build → Room wizard** asks once the wizard finishes, then replaces the shape and the whole scene (furniture and finishes) as one undo step. The room's other designs take the new shape, as with any shape change.
- **Phones:** when tracing starts, the plan scrolls back into view (it sits above the panel). A tap places a corner where the finger lifts, under the magnifier.
- **Android:** the three ways to start are an action sheet. A plan can be photographed or picked from the gallery, and consent is asked before the camera opens.
- **Positions:** rooms keep `PlanXMm`, `PlanYMm` and their plan, but nothing shows them yet; Phase 14 uses them.


## 20. Phase 14 design: a whole house in one editor (2026-12-18)

A house project today is a list of rooms, each modelled and furnished on its own. Phase 14 joins them into one house: rooms placed on floors, sharing walls, with stairs between floors and roofs on top, all built and furnished in one editor in 2D and 3D, as Planner 5D does (behaviour only, CLAUDE.md rule 8). The owner chose (2026-12-18):
- **one house editor:** build (rooms, walls, doors and windows, stairs, roofs) and furnish and paint any room in the same 2D and 3D editor, with one undo history. Furniture moved into another room belongs to that room. Room projects keep today's single-room planner.
- **whole-house versions:** "Current state", "Proposal A" and so on cover the whole house. Duplicating and comparing work on the whole house, and each room's part is still stored with that room.

Earlier asks folded in here: adding and changing rooms without leaving 3D (2026-12-17), and joining the rooms traced in Phase 13 from the positions they kept (ADR-139).

### 20.1 What the house editor does (ADR-140)

- **Where:** a house project's page gets **Open house** (web and Android). A room's "Furnish and decorate" opens the house editor framed on that room. The single-room planner stays for Room projects.
- **Layout:** today's planner layout. The tool rail (Search, Build, Furnish, Finishes, My items), the 2D plan and the 3D views (orbit and walkthrough), the action ring and the side bar work as they do for a room, over the whole house.
- **Floors bar:** the floors as tabs (Basement, Ground floor, First floor and so on), with **Add floor above** and **Add floor below**, and each floor's height. The 2D plan shows one floor at a time with the floor below faded, and the traced floor plan behind it if there is one (toggle). The 3D view shows the floors up to the current one; the floors above can be shown or hidden, and walls can be lowered to see in (**Walls: full, cut away, low**).
- **Selecting:** clicking a room's floor selects the room; a wall, an opening, an item, a stair or a roof selects that. The ring and side bar offer what fits:
  - **room:** rename, change type, resize (type the size, or drag a wall as in Phase 11), move, turn 90°, duplicate, delete, paint the room;
  - **wall:** length, thickness, paint, add a door or window, split; a wall shared by two rooms is one wall;
  - **item:** today's tools. An item dragged across a wall into another room moves to that room (§20.3);
  - **stair or roof:** their settings (§20.5, §20.6).
- **Adding rooms in 2D or 3D:** Build → Create room offers today's shapes and the room wizard. The new room follows the pointer and **snaps against the outside of a wall** of a room on the same floor, so the two share that wall. Its size can be typed straight away. Draw walls (Phase 12) also draws a new room when the outline closes outside every room.
- **Saving:** autosave a second and a half after the last change, and Save, as today. Every change in one save lands together or not at all (§20.7).
- **Undo:** one history for the house: adding a room, moving furniture between rooms, a stair, a roof, a paint job across rooms. Each is one step.
- **Phones:** the same editor with bottom sheets (ADR-094) and the floors bar as a compact menu.

### 20.2 Floors and placing rooms (ADR-142)

- **Floors:** a house has an ordered list of floors, from level −2 to 9, each with a name and a **floor-to-floor height** (by default the highest ceiling on it plus a 250 mm slab, at least 2.6 m). Elevations follow from the heights. A room's ceiling can't be higher than its floor's height minus the slab.
- **Placing a room:** each room keeps a position on its floor (`PlanXMm`, `PlanYMm`, from Phase 13) and gains a **turn** of 0, 90, 180 or 270°. Furniture positions stay room-local, so turning a room turns its furniture with it. Free angles are left for later; houses are drawn square.
- **Rooms with no position:** rooms made before Phase 14, from scratch or with the wizard, are laid out left to right on their floor with 1 m gaps when the house first opens, and the user drags them into place. The layout is saved with the first change.
- **Traced rooms** open where they were traced, on the plan's floor, without tracing again.
- **Joining:** rooms join where two walls face each other on the same floor, run parallel and overlap along their length, with the gap between their inside faces no larger than the thicker wall plus 20 mm.
  - **Placed by snapping,** the gap is exactly the wall's thickness, and the two walls are one.
  - **Traced rooms** whose corners were snapped together have no gap. The shared wall is then centred on the joint at its thickness, so each room loses half the thickness along that wall. The plan's measurements still show inside sizes.
  - **Over part of a wall,** only the overlapping stretch is shared; the rest stays an outside wall.
- **One shared wall:** the editor works out the shared stretches from the placed rooms every time; nothing extra is stored. A shared stretch is drawn and selected as one wall. A door or window on it belongs to the room it was placed from and cuts through both sides, and painting a shared wall paints the side you clicked.
- **Overlaps:** rooms on the same floor can't overlap (a 10 mm tolerance). A move or resize that would overlap is refused with the reason, as walls are today.

### 20.3 Furniture and finishes across rooms

- **Which room an item belongs to:** the room containing the centre of its footprint, on the current floor. Dropping an item into another room moves it into that room's design: its position becomes local to the new room, and the move is one undo step.
- **Outside every room:** items stay inside rooms (outdoors is Phase 15). An item dropped between rooms goes back to its last place, with the reason shown.
- **Collision and snapping** work as today inside each room, and against the walls of the rooms next to it.
- **Painting:** Finishes paints a wall, a whole room or, new here, **every room on the floor** (one step).
- **Outside:** a house version also has the **outside walls' colour** and the roofs' colours and materials (§20.6), which a room design can't hold.
- **Lighting:** day and evening for the whole house.

### 20.4 Whole-house versions (ADR-141)

- **`HouseVersion`** (owned): the project, name, `IsCurrentState`, the outside finishes (`FinishesJson`, versioned and validated), what it was duplicated from, created and updated times, a thumbnail and a row version. Up to 20 per house, as for a room's designs.
- **Each room has one design per house version** (`Design.HouseVersionId`, unique per room). The design keeps the room's furniture and finishes for that version, as today, so the scene format, validators and single-room code don't change.
- **Shared by every version:** the structure. Rooms, their shapes and positions, walls, doors and windows, floors, stairs and roofs are the same in every version (a room's shape is already shared by its designs today). Versions differ in furniture, finishes, the outside colour and the roof materials. Versions that change the structure (a knocked-through wall in Proposal B only) are a future item; they would need geometry per version.
- **Duplicate** copies every room's design for that version, and the outside finishes, in one transaction. **Blank** starts every room empty with today's default finishes. **Delete** removes every room's design for that version; the current state can't be deleted. **Rename** and **thumbnails** work as for designs.
- **Adding a room** gives it a design in every version: the current state gets its first scene (the wizard's, or empty), and each proposal gets a copy of it. **Deleting a room** deletes its designs.
- **Compare:** the Phase 7 compare (side by side, or toggle) works on two house versions, with the floor and camera kept in step. The list of differences is grouped by room.
- **PNG export** of any house view, as today.
- **Existing house projects** are moved over by a data migration:
  - their rooms' current-state designs become the house's **Current state**;
  - proposals with the same name in several rooms (names compared ignoring case and spaces at the ends) become one house version. A room without a design of that name gets a copy of its current state, so it looks as it does now;
  - a house that ends up with more than 20 versions keeps them all, but can't add another until it has fewer.
- **The room designs page** of a room in a house points to the house's versions; the room-level create, duplicate and delete endpoints refuse rooms in a house (409), because versions now belong to the house.
- **Room projects** are unchanged: their designs have no house version.

### 20.5 Stairs (ADR-143)

- **Build → Stairs:** straight, L-shaped (quarter landing), U-shaped (half landing) and spiral, placed in a room like an item and turned in 90° steps (15° for spiral).
- **Settings:** width (600 to 2000 mm), which way it climbs, the landing side for L and U, handrails (none, one side, both), and its colour or material.
- **Sizes follow the floors:** the stair goes from its floor to the one above. The number of steps comes from the floor-to-floor height with risers of 150 to 220 mm, and treads of 220 to 300 mm (a 2Rise + Going rule of 550 to 700 mm). A stair whose footprint doesn't fit in its room, or that has no room above it to arrive in, is refused with the reason.
- **The floor above gets a hole** over the stair's arriving end, with a railing along its open sides. The hole and railing are worked out from the stair, so nothing extra is stored.
- **Walkthrough** climbs the stairs and walks between rooms through doors and openings; walls stop it as they do in a room today.
- **Furniture** can't overlap a stair, and the room's walkways (Phase 13's clearances) treat it as an obstacle.
- **Stored** with the house (§20.7), at most 20 per house.

### 20.6 Roofs (ADR-144)

- **Build → Roofs:** flat, shed (lean-to), gable, hip and pyramid. Each is a rectangle of roof placed on top of a floor, turned in 90° steps, with a pitch of 0 to 60°, an overhang of 0 to 1000 mm, a ridge direction, and a material and colour.
- **Cover the house:** one click roofs the top of a floor. Its outline (the rooms and their outside walls) is split into as few rectangles as possible, up to 8, each with the chosen roof type. Each piece can then be changed or deleted. Shapes that aren't right-angled are covered by their bounding rectangle.
- **Gable ends** are filled with wall in the outside colour. A floor above a roof's floor hides that roof where they overlap; covering a lower floor leaves out the area under the floor above.
- **Materials:** a few colours and two or three CC0 roof textures (tiles, metal sheet, slate), recorded in ASSETS.md and stored like the floor textures (ADR-088).
- **Hiding:** roofs can be hidden in 3D (with the floors above) to see in, and are drawn as outlines on the top floor's 2D plan.
- **Stored** with the house, at most 30 roof pieces.

### 20.7 Data model and API (ADR-140, ADR-141, ADR-145)

- **`HouseLayout`** (owned, one per house project): `LayoutJson` (schema version 1: floors, stairs and roofs; at most 128 KB, validated) and a row version.
- **`Room`** gains `PlanRotationDeg` (0, 90, 180 or 270). `FloorLevel`, `PlanXMm` and `PlanYMm` already exist.
- **`HouseVersion`** as in §20.4, and `Design.HouseVersionId` (nullable; set for every design in a house).
- **Endpoints:**
  - `GET /projects/{id}/house`: the layout, every room (geometry, position, floor and versions) and the house versions;
  - `GET /house-versions/{id}`: the version's outside finishes and every room's scene for it;
  - `PUT /projects/{id}/house`: **one save** for everything the editor changed: the layout, rooms created, changed or deleted, and the scenes and outside finishes of the open version. Each part carries the version it was read at; any mismatch fails the whole save with 412 and lists what changed, so nothing is half saved and another tab is never overwritten. New rooms carry a client key and come back with their ids. Requests are limited to 8 MB, 50 rooms and the existing per-part limits (geometry 64 KB, scene 256 KB);
  - `POST /projects/{id}/house-versions` (blank or duplicate), `PATCH` and `DELETE /house-versions/{id}`, and `PUT /house-versions/{id}/thumbnail`.
- **Checks:** every endpoint is owner-checked, and every room, design and version id in a save must belong to the project, or the whole save is refused with 404. All of them join the route-discovered security matrix, with IDOR tests for each part of a save.
- **Deletion:** deleting a room in a save goes through the same path as `DELETE /rooms/{id}`: photos, wall textures and files are removed through the deletion outbox.

### 20.8 Performance

- **Target:** a typical house (two floors, 8 rooms, 150 items) opens in under 5 seconds on a mid-range Android phone and keeps 30 fps there, and 60 fps on desktop (CLAUDE.md section 5 for one room: 3 seconds and 30 items).
- **How:**
  - one renderer and scene for the house;
  - repeated catalogue models drawn as instances;
  - the floors above the current one, when shown, without their furniture;
  - meshes and materials disposed of when a room or floor goes away, as today.
- **Measured** with in-app performance marks, and an E2E budget test on a generated two-floor house.

### 20.9 Order of work

1. Docs: this section, ADR-140 to ADR-145, CLAUDE.md.
2. Engine (`planner/engine`, no Angular or Three.js):
   - house transforms (room to house and back) and auto-layout;
   - joining: shared stretches, openings through them, overlap checks and snapping against outside walls;
   - which room an item belongs to, and moving it between rooms;
   - floors: heights, elevations and ceiling limits;
   - stairs: step counts, footprints, holes and railings;
   - roofs: shapes and splitting an outline into rectangles;
   - the house document, its validation and undo.
3. Server:
   - `HouseLayout`, `HouseVersion`, `Room.PlanRotationDeg` and `Design.HouseVersionId`, with the migration and the data migration for existing houses;
   - the house endpoints and the one save;
   - room-level design endpoints refusing house rooms;
   - versions for rooms added by any path (scratch, wizard, tracing).
4. 3D (`planner/three`): the house builder (rooms placed, shared walls once, stairs, holes, railings, roofs, gable ends), floor visibility and cut-away walls, instancing, and walkthrough across rooms and floors.
5. Web: the house editor (floors bar, rooms in 2D and 3D, snapping new rooms, stairs and roof panels, house versions, compare and export), and the project and room pages pointing to it.
6. Android: the same editor and routes.
7. Docs, then the full gate.

### 20.10 Testing

- **Unit (engine):**
  - joining, for touching, overlapping, partly overlapping and gapped walls, at each turn;
  - openings through shared walls;
  - overlap refusals and snapping;
  - items moving between rooms, keeping their place in the house;
  - auto-layout;
  - floor heights and ceiling limits;
  - stair step rules for every type at several floor heights, with refusals;
  - roof splitting for rectangles, L, T and U outlines;
  - house undo across rooms.
- **Server:**
  - domain rules for the layout, versions and limits;
  - the data migration on houses with matching, missing and too many proposal names;
  - the save: all or nothing, each 412, new-room keys, room deletion removing files, and limits;
  - IDOR for every endpoint and each part of a save (another user's room, design or version in your save);
  - a parallel test that two saves can't both win;
  - the security matrix.
- **Components:** the floors bar, room selection and ring, stair and roof settings, version switching.
- **E2E (desktop and phone):**
  - a two-room traced house opens joined, with one shared wall;
  - add a room in 3D against an outside wall and type its size;
  - a door through the shared wall;
  - move a chair from one room to the other, then reload;
  - add a floor, a straight stair and a gable roof, then reload;
  - Proposal A for the whole house, with a change in it, compared with the current state;
  - the house budget test;
  - axe and 360 px checks on the new screens.
- **Look at the result:** screenshots of a two-floor house in 3D with stairs and each roof type, the cut-away and low walls, the 2D floors, and the phone layout.

### 20.11 As built (2026-12-18)

Where the build differs from the design above, or settles something it left open:

- **Floors:** levels −5 to 100 (the room limits already allowed them), at most 12 floors, each 2.05 to 6.5 m from floor to floor. A new floor's first room is placed over the floor below (or above), not at the origin.
- **Existing houses** move over to versions the first time the house opens, not in a migration. This runs under the project's rooms lock, so it happens once even with two tabs open, and it follows the rules in §20.4. A house changed back to a Room project (one room at most) gets its designs back as the room's own, and its versions and layout go.
- **Room-level design endpoints** refuse create, duplicate, rename and delete for a house room (409), and so does accepting rooms from photos into a new design; for a house room the photo review offers only Replace furniture. A house room's page shows a link to the house's versions in place of its designs list, and its Furnish and decorate opens the house editor framed on that room.
- **What the server checks in a save:** documents (geometry through the reconstruction provider, scenes against the catalogue, the layout and finishes validators); that every id belongs to the house (404); each part's version (412 naming the stale parts, and each UPDATE checks its version too, so a save landing in between fails the whole save); every room on one of the house's floors; and every ceiling under its floor's height. Room overlaps and whether a stair fits are checked by the editor, not the server: they affect only the owner's own drawing, and the editor refuses them before saving.
- **Ceilings changed elsewhere:** a house room can still be modelled on its own page (Model the room, Rooms from photos), which saves its ceiling without the house's floor rule. When the house opens, a floor too low for its rooms' ceilings is raised to fit, with a notice, and the first autosave keeps it, so the house's saves aren't refused.
- **A conflict** (412) stops autosave and names what changed. The user chooses **Reload** or **Keep mine**, which saves these edits over the others.
- **Rooms with no position** are laid out when the house opens and saved by the first autosave, with the versions they were read at.
- **Walls:** the walls between rooms and the outside walls are built as slabs from floor to floor, so no gap shows between floors. Shared walls use the plain wall colour; only outside walls take the outside colour.
- **Stairs** are solid flights (spiral: thin treads round a column). A new stair is turned to fit its room before it is refused, and with no room selected it goes in the first room on the floor where it fits. Furniture standing on a stair or over its opening upstairs is outlined in red with the overlap warnings; it isn't refused, as overlaps aren't.
- **The walkthrough** goes through doorways and openings only, climbs stairs, and stops at the railings round a stair's opening. It starts on plain floor in the selected (or largest) room, looking along the longest clear run.
- **Roofs:** one roof material and colour per version, from tiles, metal, slate and plain, each a colour with its own roughness and metalness. CC0 roof textures are not added yet. With Roofs on, the roofs up to the edited floor show; higher ones come with Floors above.
- **Phones:** the toolbar folds the version, units and export controls under **Versions and more**, and the floors bar becomes a floor menu with **Floor options**, so the plan is on the first screen at 360 px.
- **Not built in this phase** (from §20.1 to §20.6): duplicating a room, changing a room's type, splitting a wall, typing a wall's length or thickness, drawing walls that close into a new room, and the traced floor plan behind the house plan. Rooms are resized and moved by dragging or by typing their size, walls by dragging. Repeated models are not drawn as instances: the budget test passes without it (§20.8), so it waits for a measurement on a phone.
- **Load budget** (E2E, desktop, a generated house of two floors, 8 rooms and 150 items): the house is on screen in about 1.7 s and every model has arrived in about 6.1 s. The phone target (5 s on a mid-range Android phone) needs a real device to measure.

## 21. Phase 15 design: outdoors — the plot, the ground and the garden (2026-12-18)

A house today stands on a ground grid with nothing round it. Phase 15 gives it a **plot**: the site's boundary, its ground (flat, or sloped where the land is hilly, mountainous or rocky), and a **garden** with lawns, paving, paths, fences, walls and hedges, pools and ponds, trees and plants, garden furniture and play equipment. It is all edited in the house editor in 2D and 3D, as Planner 5D's Outdoor panel does (behaviour only, CLAUDE.md rule 8). The owner chose (2026-12-18):
- **plot shared, garden per version:** the plot's outline and its ground are the real site, the same in every version. Everything built or planted on it belongs to each version, so Proposal A can add a pool or move a fence and be compared with the current state;
- **flat ground by default, slopes on request:** a new house asks whether its ground is flat or sloped (hills, mountains or rocky ground). Flat is the default; slopes can also be turned on or off later;
- **houses only:** a Room project has no outside. Changing it to a house (already possible) gives it one;
- **plot boundary:** typed or dragged, and optionally traced over the floor-plan or site-plan image uploaded in Phase 13.

### 21.1 What the user does (ADR-146)

- **Where:** the house editor (Phase 14). The tool rail gains **Outdoor** between Furnish and Finishes, with folding groups as Build has (ADR-134): Plot, Ground (only with slopes on), Surfaces, Paths, Fences, walls and hedges, Pools and water, Trees and plants, Garden furniture, Play and structures. Search also finds outdoor items.
- **Which floor:** the garden lies at ground level and is edited on the ground floor (level 0). The 2D plan draws the plot round the ground floor's rooms; other floors show the plot faded. The 3D view always shows the plot and garden, except when looking at a basement on its own, as today.
- **Selecting:** a plot corner or edge, a ground height point, a surface, a path, a fence, a gate, a pool or an item selects that. The action ring and side bar offer what fits: corners and points to drag or type, a material, a height, a width, delete, duplicate, and for items today's tools.
- **Undo and save:** the same one history and the same one save as the rest of the house (ADR-145).
- **Phones:** the Outdoor panel and settings are bottom sheets, as the other panels are (ADR-094).

### 21.2 The plot (ADR-147)

- **First outline:** when a house opens in Phase 15 for the first time, it gets a rectangular plot 5 m beyond the house's outline on every side (10 × 10 m when it has no rooms). Saved with the first change.
- **Changing it:** type the width and depth of a rectangular plot, drag a corner or an edge, add a corner on an edge, or delete a corner. Edges snap to right angles and to 100 mm, and show their lengths; the side bar shows the area. A plot has 3 to 64 corners, sides of at least 1 m, no crossing edges, and fits in 500 × 500 m.
- **Tracing:** if the house has a floor plan uploaded in Phase 13 with its scale set, **Trace plot on the plan** shows the image behind the ground floor at the place its rooms came from (ADR-139), and the user clicks the plot's corners. The image is the one already stored; nothing new is uploaded.
- **Outside the plot:** a room, an item or anything in the garden that reaches past the plot is outlined in red with the overlap warnings, not refused (a plan can start rough).
- **Shared:** the plot is part of the house's structure, the same in every version (ADR-141).

### 21.3 The ground: flat, or sloped on request (ADR-148)

- **Choosing:** a new house, whether started from scratch, with the wizard or by tracing, asks **Ground: Flat (most plots) / Sloped (hills, mountains or rocky ground)**, with Flat chosen. Outdoor → Plot can switch it later. Switching back to flat keeps the heights hidden, so switching on again brings them back.
- **Flat:** the ground is level with the ground floor (height 0). This is how every house is today.
- **Sloped:** the ground's shape comes from **height points**, each a place on the plot with a height from −50 m to +50 m relative to the ground floor, at most 400. The plot's corners start at 0. Between the points the engine works out a smooth surface on a grid of at most 128 × 128 cells (1 m cells, or finer on a small plot), the same on the web and Android. Tools:
  - **Height point:** click to add one, then type its height or drag it;
  - **Tilt the plot:** a direction and a gradient (for example "falls 1 in 10 towards the north-east");
  - **Hill** and **Hollow:** a centre, a radius and a height;
  - **Flatten an area** and **Smooth.**
  Each tool adds or moves height points, so the result can be adjusted point by point, and each is one undo step.
- **Natural ground cover:** the whole plot is grass, soil, sand or rock, with areas drawn in another of these (a rocky outcrop, a sandy patch). Like the heights, it belongs to the site, shared by every version. Loose rocks and boulders are garden items (§21.4), scattered with **Rocky area**: draw an outline and it fills it with rocks of varied sizes and turns, chosen with a fixed seed so they don't change on reload.
- **The house on a slope:** the ground under the house and 1 m round it is levelled at the ground floor's base. Where the slope rises above that level, a retaining edge holds it back; where it falls away, the house's outside walls carry on down to the ground as a plinth. Basements stay as they are.
- **Things on a slope:**
  - surfaces and paths lie on the ground;
  - fences and walls step with it, panel by panel;
  - trees, plants and furniture stand upright on the ground under their centre;
  - pools, ponds and decks are level. A pool's water is at its rim height (by default the ground at its centre) and the ground inside it is cut away. A deck is level at its set height, with posts down to the ground.

### 21.4 The garden (ADR-149)

Everything built or planted on the plot, kept with each version:
- **Surfaces:** an outline (drawn, or a rectangle typed and dragged) in lawn, paving (three kinds), gravel, decking, concrete, tiles, soil (a flower bed, with an optional edging) or sand. Decking can be raised up to 1.5 m with posts. At most 200.
- **Paths and driveways:** a centre line of 2 to 64 points, 0.3 to 6 m wide, in paving, gravel, stepping stones, decking or concrete. At most 100.
- **Fences, walls and hedges:** a line of 2 to 64 points in a style (picket, panel, post and rail, wire, brick wall, stone wall, hedge), 0.3 to 3 m high, with a colour where it has one. **Gates** (single, double or a sliding driveway gate) sit on a fence line as doors sit on walls. At most 100 lines.
- **Pools and ponds:** a rectangle, a rounded rectangle, an oval or a drawn outline, 0.5 to 3 m deep with an optional deep end, a surround of a set width and material, and the rim height (§21.3). A pond is a pool with a natural edge and no surround. Above-ground pools and hot tubs are catalogue items. At most 10.
- **Items:** catalogue items of the new Outdoor category (§21.8), placed, moved, turned, resized, duplicated, locked and deleted like furniture: trees, shrubs, flowers, rocks, garden furniture, parasols, barbecues, play equipment, sheds, pergolas, gazebos, carports, greenhouses, garden lights and cars. Any catalogue item can stand outside, and an outdoor item can stand in a room. At most 400.
- **Between inside and out:** in the plan or in 3D, an item dropped outside every room but on the plot goes into the garden; one dropped in a room moves into that room, keeping its place in the house (the Phase 14 rule, ADR-142).
- **Warnings:** items that overlap, anything in a pool that isn't a pool item, and anything past the plot are outlined in red, as overlaps are indoors.
- **Lighting:** day and evening apply to the garden.

### 21.5 Versions and compare (ADR-146)

- **What's shared:** the plot's outline, the ground setting, the height points and the natural ground cover.
- **What's per version:** the garden (§21.4).
- **New versions:** a blank version has an empty garden, and a copy copies the garden. When Phase 15 is first deployed, every existing version gets an empty garden.
- **Compare:** the garden is in both views (ground floor), and the list of differences starts with **Outside**: what was added, removed, moved or changed (for example "Pool added", "3 trees removed", "Fence moved"). Exports and version thumbnails show the garden.

### 21.6 Data model and API (ADR-150)

- **Layout (shared):** the layout document moves to schema version 2 with a `plot`: its outline, the ground setting, the height points and the natural ground cover. Schema 1 layouts are read as having no plot, and are written as 2 on the next save. The layout's limit grows from 128 KB to 256 KB.
- **Garden (per version):** `HouseVersion.GardenJson` (schema version 1, at most 512 KB): surfaces, paths, fences with their gates, pools, and items in the scene item shape (catalogue id, variant, position, turn, size, lock, label). The column is nullable, so the migration is additive.
- **One save:** `PUT /projects/{id}/house` gains `garden` (null when unchanged). Like the outside finishes, it is checked against the open version's own version, and a mismatch is part of the same 412 with its stale list.
- **The ground choice:** `POST /projects` gains an optional `ground` (`flat`, the default, or `sloped`), accepted only for a House project. A house created as sloped gets its layout with the plot at once. The floor-plan and wizard paths that create houses pass it on.
- **Validation (server and engine alike):** the outline (corner count, sizes, no crossing edges, within 500 m), heights and their count, cover areas, every garden element's counts, sizes, materials and styles, and items against the catalogue's sizes and active models. The engine and server read the same fixture files, as the layout's do (ADR-080).
- **Coordinates:** house millimetres (x east, y north), up to ±300 m. Item positions in the garden are house coordinates, not room-local ones.
- **No new uploads or files.** Tracing uses the plan image already stored, through its existing owner-checked, signed link.

### 21.7 3D and the walkthrough

- **Ground:** the plot is drawn as one ground mesh (a single polygon when flat, the height grid when sloped) in its natural cover. The Phase 12 ground grid and sky carry on past the plot's edge.
- **Garden:**
  - surfaces lie just above the ground;
  - paths are strips following their line;
  - fences, walls and hedges are built from repeated pieces;
  - pools have level water, tiled sides and their surround;
  - decks have posts down to the ground.
- **Instancing:** used where it pays: trees, rocks and plants of the same model, and fence posts and panels. Phase 14 didn't need instancing; the garden does.
- **Walkthrough:**
  - out of the house through outside doors and onto the plot;
  - on the ground's height, stepping up or down at most 200 mm at a time, and no slope steeper than 45°;
  - blocked by fences, walls, hedges, pools and the plot's edge. Gates are open.
  - The Phase 14 start spot is unchanged.

### 21.8 Outdoor catalogue and ground textures (ADR-151)

- **Category:** a new catalogue category, **Outdoor**, with groups: trees, shrubs and flowers, rocks, garden furniture, play, structures, pool and water, lighting, and vehicles. Outdoor items appear in the Outdoor panel and in Search, not in Furnish's rooms.
- **Models:**
  - [Kenney's Nature Kit](https://kenney.nl/assets/nature-kit) (CC0, 330 models of trees, rocks and plants), and other Kenney CC0 kits where they have a fitting model;
  - each zip checked by SHA-256 when the catalogue is built, and each model recorded in ASSETS.md;
  - anything missing (a pergola, a shed, a swing, a trampoline, a parasol, a barbecue) made as one of our own generated low-poly shapes, and a labelled box as the last resort (ADR-118).
  - About 60 to 80 items at real-world sizes. Trees can be scaled from half to twice their size.
- **Textures:** [ambientCG](https://ambientcg.com) CC0 sets for grass, three pavings, gravel, soil, sand, rock, pool tiles and concrete. They are built like the floor textures (1K, WebP, SHA-256 checked, ADR-088) and recorded in ASSETS.md. Decking reuses the wood floors.

### 21.9 Performance

- **Budget:** a two-floor house of 8 rooms and 150 items, on a sloped 30 × 40 m plot with 150 outdoor items (60 trees), 60 m of fence, a pool and paths, shows within the house budget (PLAN §20.8) and keeps 60 fps on desktop and at least 30 fps on a mid-range Android phone.
- **How:**
  - instancing (§21.7);
  - the height grid capped at 128 × 128 cells;
  - one material per texture;
  - outdoor models loaded on demand, as the furniture is;
  - everything disposed of when it goes, as today.
- **Measured:** with in-app performance marks and an E2E budget test on a generated plot.

### 21.10 Security and privacy

- **Nothing new to upload or serve.** Tracing reuses the stored plan image through its existing owner-checked, signed link.
- **Owner checks:** the new documents are only reached through the owner-filtered house rows. The garden and the plot are part of the one save, so every id in it must belong to the project (ADR-145).
- **Validation:** every new document is validated on the server for counts, sizes and allowed values before it is stored, with limits on the document sizes (§21.6).
- **Tests:** IDOR tests cover the garden part of a save and the ground option on project creation. The ownership matrix discovers any new route.
- **AppSec review:** run after the gate, as the owner asked (2026-12-18), before the phase summary.

### 21.11 Order of work

1. Docs: this section, ADR-146 to ADR-151, CLAUDE.md.
2. Engine (`planner/engine`, no Angular or Three.js):
   - the plot (outline rules, first outline, tracing to house coordinates);
   - the ground (the height grid from points, the tools, levelling round the house, the height under any point);
   - the garden document and its rules (elements, gates on fences, pools cutting the ground, decks), and what lies where (room, garden, outside the plot);
   - layout schema 2 and the garden in the house document and its undo;
   - compare's Outside differences;
   - shared fixtures.
3. Server:
   - layout schema 2 and `HouseVersion.GardenJson` with the migration;
   - validation mirroring the engine, reading the same fixtures;
   - the garden in the one save;
   - the ground option on `POST /projects`;
   - the Outdoor catalogue category and the seeded items.
4. Assets: the outdoor models and ground textures, the catalogue build script, ASSETS.md.
5. 3D (`planner/three`): the ground mesh and cover, surfaces, paths, fences, gates and hedges, pools and decks, instancing, the plinth and retaining edge, and the walkthrough outdoors.
6. Web: the Outdoor panel, plot editing and tracing, the ground tools, the garden in 2D and 3D, the ground choice on new houses, compare's Outside list.
7. Android: the same.
8. Docs, then the full gate and the AppSec review.

### 21.12 Testing

- **Unit (engine):**
  - plot outline rules, including refusals;
  - the first outline round a house;
  - tracing to house coordinates;
  - the height grid against known shapes (tilt, hill, hollow), levelling round the house, and the height under any point;
  - each tool as one undo step;
  - garden limits and refusals;
  - gates on fences;
  - pools cutting the ground;
  - which part an item belongs to (room, garden, outside the plot);
  - moving items between rooms and the garden;
  - compare's Outside list;
  - the walkthrough on slopes, through gates, blocked by fences and pools.
- **Server:**
  - domain rules and the shared fixtures;
  - layout schema 1 read as 2;
  - the garden in the one save (all or nothing, its 412, limits);
  - blank and copied versions' gardens;
  - the ground option (House only);
  - IDOR for the garden part of a save;
  - the Outdoor category in the catalogue.
- **Components:** the Outdoor panel and its groups, plot and ground settings, the ground choice on a new house, fence and gate settings, compare's Outside list.
- **E2E (desktop and phone):**
  - a new sloped house: set a tilt and a hill;
  - trace the plot over the plan;
  - lay a lawn, a path and a fence with a gate;
  - add a pool and a tree;
  - drag a chair from a room into the garden, then reload;
  - Proposal A with a pool, compared with the current state and exported;
  - the budget test;
  - axe and 360 px checks.
- **Look at the result:** screenshots of a flat and a sloped plot in 3D (the house on its levelled ground, the plinth and retaining edge), each surface and fence style, a pool and a deck on a slope, the walkthrough in the garden, and the phone layout.

### 21.13 As built (2026-12-19)

Where the build differs from the design above, or settles something it left open:

- **The first plot:** every house gets one when it next opens, not only a sloped one: a rectangle 5 m past the outside of its walls, on 100 mm. The first autosave keeps it.
- **The ground choice** is asked when a house is made from scratch or by tracing, on the web and Android. The room wizard makes Room projects, so it doesn't ask.
- **Heights between points** blend the 8 nearest height points (modified Shepard with Franke–Little weights), not every point, so a slope or hill drawn far off leaves the ground by the house alone. The grid keeps the natural ground everywhere, and the house's level pad is applied when a height is read, so the ground steps at the pad's edge (the retaining edge or plinth) instead of ramping across a cell. **Hill** and **Hollow** add a second ring of points at twice the radius, on the ground as it was, so the hill doesn't lift the land beyond it.
- **The plot:** a typed size keeps the plot's middle. Corners and sides are dragged on 100 mm, a **+** on a side adds a corner, and the side bar removes one. **Trace on the floor plan** appears under Plot when the house has a ground-floor plan with its scale set (the newest, if there are several). The image shows only while tracing. Cover areas are drawn with **Draw an area** and removed from the plot's side bar; they have no selection of their own.
- **Drawing tools** share one bar above the plan, with **Undo point**, **Cancel** and **Done** (Enter finishes, Escape cancels). A rectangle surface is 4 × 3 m at the click. A pool is 4 × 8 m, 1.5 m deep with a 1 m sandstone surround, and a pond is 2 × 3 m, 0.8 m deep with no surround, each with its rim at the ground under its middle. A gate is added at the middle of a fence from the side bar. A duplicated shape is moved 0.5 m.
- **In 3D:**
  - the ground is draped over the height grid, cut to the plot and round pools, with an earth skirt round a sloped plot;
  - fences step with the ground, and gates are drawn open;
  - posts, rails, panels and stepping stones are instanced boxes, one draw call per material;
  - three or more plain copies of a model (trees, rocks) are drawn as instances.
  Garden shapes are picked in 3D and edited from the side bar; they are dragged in the plan. 3D outlines are drawn for items, not for garden shapes.
- **Textures:** ambientCG CC0 grass, soil, sand, rock, gravel, three pavings and pool tiles. Decking uses the wood floors, and concrete uses the floors' concrete.
- **Catalogue:** 77 Outdoor items. 47 are Kenney Nature Kit models, toned to the product palette. 30 are our own generated shapes, for garden furniture, play, structures, water, lights and vehicles. Trees can be resized from half to twice their size. Search finds outdoor items, and rooms from photos never offers one for a detection.
- **Compare's Outside list** gives one line per kind of thing, by name: how many version A has, then what B added, removed, moved or changed ("Pool: None, Added", "Oak tree: 3, 3 removed").
- **Found by the E2E and fixed:**
  - Pressing an unselected item opened the side bar at once, so the plan re-framed under the pointer and a drag carried the item metres off. The side bar now opens when the pointer lifts.
  - The ring round a selection didn't follow a resized plan, so on a phone it stood past the screen's edge.
- **Load budget** (E2E, desktop; a two-floor house of 8 rooms and 150 items on a sloped 30 × 40 m plot with 150 outdoor items, 60 of them trees, 60 m of fence, a pool and two paths): the house is on screen in about 1.6 s and every model has arrived in about 1.2 s (1.1 s and 0.9 s on a second visit). Frame rates on a mid-range Android phone need a real device.

## 22. Phase 16 design: finding rooms on a floor plan (2026-12-19)

The owner chose tracing first and automatic recognition later (2026-12-16), with plan images kept on our own server. The spike (`docs/PHASE16-SPIKE.md`) showed that a classical recognizer, given the scale the user sets, finds 99 % of the rooms on generated plans and most rooms on clean real drawings, but only some or none on rendered and historic ones. As with rooms from photos (Phase 9), the result is therefore a **suggestion the user checks**, inside the Phase 13 tracer, not a separate flow.

### 22.1 What the user sees (ADR-152)

On the trace page (`/app/projects/{id}/plans/{planId}`, web and Android), once the scale is set:

1. **Find rooms** sits beside the tracing tools, with the line "Our own server reads the plan. It isn't sent anywhere else." Before the scale is set the button explains that the scale comes first.
2. A few seconds later the rooms found appear as traced outlines, each with its doors, windows and openings, **marked Suggested**: drawn dashed, listed with a Suggested badge, named "Room N" after the rooms already traced. A message says what was found ("Found 7 rooms, 9 doors and 4 windows. Check each one.").
3. Each suggestion can be **kept**, changed like any traced room (corners, wall lengths, openings, name), or **deleted**. **Keep all** keeps every one, and **Remove suggestions** deletes the unchecked ones. Changing a suggested room's corners or openings keeps it.
4. Rooms already traced win: a suggestion that overlaps one of them is left out. Running Find rooms again replaces the unchecked suggestions and leaves kept rooms alone.
5. **Make the rooms** waits until no suggestion is unchecked ("Check the 2 suggested rooms first: keep or delete them").
6. When nothing is found, the message says so and suggests tracing by hand: "No rooms were found on this plan. Plans with solid or double-line walls work best; trace the rooms by hand."
7. Undo covers a Find rooms run as one step.

### 22.2 The server (ADR-153)

- **`POST /floor-plans/{id}/find-rooms`**, no body. It returns the suggestions as draft rooms (`TracedRoomDraft` with `suggested: true`; points in image pixels, openings on their walls as fractions) and counts of rooms, doors, windows and passages. It **saves nothing**: the client merges the suggestions into the draft and saves it through `PUT /floor-plans/{id}` with `If-Match`, so there is one write path and the review happens before anything is stored.
- **Refusals:** 404 for a plan that isn't the caller's (IDOR tests, route matrix), 409 `scale_required` when the scale isn't set, 429 from a per-user limit (`find-rooms`, 20 an hour) and when two runs are already going on the server (a process-wide limit of 2, waited for up to 10 seconds).
- **Reading the image:** the stored plan is our own re-encoded WebP (at most 6000 px). It is read with the hardened Magick.NET reader (explicit WebP coder, resource limits; ADR-010), cut to 2400 px on its long edge, and passed to OpenCV as grey pixels, so no OpenCV image decoder is exposed.
- **Bounds on the answer:** at most the draft's room limit, 64 corners per room (outlines simplified further or dropped), 32 openings per room, and every room passes the draft's own checks (`FloorPlanDraft.Problems`). A run takes a few seconds and is cancelled when the request is.
- **Logging:** the plan id, counts and time; never the image or its contents.

### 22.3 The recognizer (ADR-154)

`PlanRecognizer` (Infrastructure, OpenCvSharp 4.14, already shipped for Phase 9) is the spike's method, made pure (grey pixels and millimetres per pixel in, outlines and openings out):

- ink and light ink, turned square to the page;
- wall thickness from ink runs that keep their width, searched between 60 and 400 mm;
- two readings (solid or hatched walls; walls drawn as two lines), the one covering more plan winning;
- gaps bridged along wall lines (doors up to 1.1 m, windows with frame lines, openings ending on an in-line wall up to 3 m);
- rooms of at least 1 m² and 0.6 m across, squared when every edge is near level or upright (slanted walls are kept);
- each opening joined to the nearest parallel wall of each room beside it, as a door (swing arc), window (frame lines) or passage.

### 22.4 Engine, web and Android (ADR-155)

- **Draft:** `TracedRoomDraft` gains `suggested` (optional, false by default; schema version 1 stays, as the field is additive). The server and the engine's `draftProblems` accept it.
- **Engine (`trace`):** `mergeSuggestions(draft, suggestions, frame)` drops suggestions overlapping traced rooms, replaces unchecked ones, gives fresh ids and continues the "Room N" names; `keepSuggestion`, `keepAllSuggestions`, `removeSuggestions`, `uncheckedSuggestions`.
- **Tracer (shared `planner/floorplan`):** Find rooms, the dashed drawing and badge, the list's Keep and Delete, Keep all and Remove suggestions, the message, and Make the rooms waiting on unchecked suggestions. The Android page hosts the same component.

### 22.5 Privacy

Nothing new is stored and the image never leaves our server. The photo notice (version 3) says floor plans are handled like photos, which our server analyses only when asked; the button's line repeats it. The notice wording joins the lawyer review list.

### 22.6 Testing

- **Unit (server):** the recognizer on generated plans drawn in the tests (solid, hatched, double-line, scanned): rooms within 0.9 IoU and openings found, to thresholds set from the spike; an image with no walls gives no rooms; limits (corners, openings, rooms); opening fractions on the right wall.
- **Integration:** ownership (another user's plan is 404; route matrix), 409 without a scale, the per-user limit, the draft unchanged by a run, every suggestion passing the draft's checks, and a real two-room plan image giving two rooms and a door.
- **Engine and components:** merging, keeping and removing; Make the rooms blocked by unchecked suggestions; the panel's states.
- **E2E (web):** upload a plan we draw ourselves, set the scale, Find rooms, keep all, make the rooms: both rooms are listed with sizes within 50 mm and the door between them; axe and 360 px.
- **Look at the result:** screenshots of suggestions on desktop and a phone.

### 22.7 Order of work

1. Docs: this section, ADR-152 to ADR-155, CLAUDE.md.
2. Server: the draft field, the recognizer and its tests, the endpoint, limits and integration tests, OpenAPI and TypeScript types.
3. Engine: the merge rules and tests.
4. Web and Android: the tracer's Find rooms and review.
5. Docs, the full gate, and the whole-application AppSec review (the owner's request, 2026-12-19).

### 22.8 As built (2026-12-19)

- **Consent (ADR-156).** Photo notice version 3 said nothing reads or analyses a floor plan, so §22.5's assumption was wrong. As with rooms from photos (ADR-116), the notice now describes Find rooms: photo notice 4, privacy notice 5. The endpoint answers 403 `photo_consent_required` without current consent (checked after ownership). The consent dialog and sheet have a plan-reading purpose ("Before we read your plan", "I agree, find rooms"), which the editor asks for once and then tries again. Everyone is asked to agree again before their next upload or Find rooms.
- **Undo.** The tracer has no general undo, so a run gets its own: **Undo Find rooms** puts the draft back as it was before the run, until anything else changes it.
- **Merging.** A suggestion is left out when more than a fifth of the smaller outline overlaps a traced or kept room; rooms that only share a wall are fine. A rerun that finds nothing leaves earlier suggestions alone. Renaming, reshaping or adding an opening to a suggestion keeps it.
- **The flag on the wire.** The API always sends `suggested` (true or false, as the generated TypeScript type says); only the stored draft leaves it out when false, so drafts saved before Phase 16 store byte for byte as before.
- **The button.** "Create N rooms" kept its Phase 13 label; it waits with "Check the N suggested rooms first: keep or delete them."
- **Recognizer, measured on 16 generated plans per style** (174 rooms, about 415 openings each; the test project's explicit `Measure` writes these):

  | Style | Rooms found (IoU ≥ 0.9) | Openings found | Plans fully right |
  |---|---|---|---|
  | Solid black walls | 174/174 | 410/415 | 16/16 |
  | Grey-filled walls | 174/174 | 409/415 | 16/16 |
  | Scanned (turned up to 2°, blurred, noisy, a poor JPEG) | 174/174 | 402/415 | 16/16 |
  | Hatched walls | 159/174 (91 %) | 404/415 | 11/16 |
  | Walls drawn as two lines | 111/174 (64 %) | 260/415 | 1/16 |

  Two-line plans are the weak case: furniture against a wall and cupboard lines fill in with the walls and split rooms, and a plan whose outside walls are much thicker than its inside ones can be read at the outside thickness. The user corrects or deletes these suggestions. The thresholds pinned in tests are below the measurements (all rooms on solid, grey and scanned plans; 85 % hatched; 60 % two-line, seeds 1 to 6). Thickness is the fragile step: a few hundred dark pixels of text can move the ink threshold enough to change it. A thinner wall peak now counts as the inside walls when it stands for at least 2 m of wall, which fixed a two-room plan read as one room.
- **Not built:** recognition of rendered or historic plans beyond what the spike measured; reading dimension text to set the scale; PDFs (still images only).
- **Found in the gate: Serializable leaked through the connection pool.** SQL Server keeps a session's isolation level after a transaction, and a pooled connection keeps it for its next user. After an admin deactivation or an account deletion (both Serializable, Phase 3 and Phase 8), later requests ran Serializable: the photo job worker's READPAST claim failed and was retried (hundreds of times since 2026-12-16), and reads took range locks that held two project creates up for 6 s, which failed one E2E test on its time budget. An EF transaction interceptor (`IsolationLevelReset`) now puts the connection back at READ COMMITTED when such a transaction ends; `PooledIsolationTests` read Serializable after commit and rollback before the fix. The worker logged each failure at Error the whole time; it went unseen because the API log wasn't read after green E2E runs, which the gate now does.

---

## 23. House editor tidy-up (owner's feedback, 2026-12-24)

The owner's feedback from using the house editor; the decisions are in ADR-157.

- **Remove a door or window:** select it in Plan or 3D, then use Remove in the side bar or ring, or press Delete. Undo brings it back.
- **Panels as tiles:** Build (Create room, Doors and windows, Stairs, Roof, Construction), Outdoor (a home of tiles, each opening a page), Furnish, Finishes and My items, with a Widen button on wide screens.
- **One toolbar:** the Floors, Show, Versions and More menus replace the floors bar and the phone's folded sections.
- **Not changed:** the server, the saved house document, and the single-room planner's toolbar. The room planner shares the new door and window pictures, tile look and length fields.

---

## 24. Tweaks after running it (owner's feedback, 2026-12-24)

Decisions in ADR-158 and ADR-159.

1. **Room wizard: turn the room.** Dragging anywhere on the preview, furniture included, turns it; so do Turn left and Turn right (45° each) and the left and right arrow keys (15°).
2. **Walls inside a room, in the house editor.** Build has a Walls group: **Draw walls** (on the plan, each second click makes a wall and the next starts there; Done, Enter, Escape or a double click ends it) and **Add a wall** (1 m in the middle of the room, no pointer needed). A drawn wall can be selected in Plan or 3D, dragged on the plan, sized, painted and removed. It belongs to one room and can't leave it. The single-room planner already had this (ADR-130); the house editor didn't.
3. **Existing projects open straight in the editor.** A room on the project page opens the house editor on that room, or a single room's current design in the planner. The room page (`/app/rooms/:id`) comes only after making a single-room project or a house's first room, and holds just the floor, the name and the three ways to start.
4. **Where the rest went.** A single room's designs are on its project page (a house's versions are in its editor). Photos have their own page, `/app/rooms/:id/photos`, behind the camera button on each room (Photos in the room's actions on Android).

---

## 25. Path bar and idle sign-out (owner's feedback, 2026-12-24)

Decisions in ADR-160 and ADR-161.

1. **The path under the header.** The gap is gone: the path is a full-width bar joined to the header on every page inside a project, drawn as rooms with door symbols between them. Doors open for new steps only. The header is full width, and its Projects link stays marked inside a project.
2. **Signed out after 10 minutes without activity, on the web.** A warning comes up for the last minute. The work is saved, the session is revoked on the server, all tabs sign out together, and signing in again returns to the same page. The server refuses a web session that was not refreshed for 15 minutes, whatever the page does.
3. **Unsaved work.** The house editor, planner and floor-plan tracer are saved by the sign-out. The single-room floor plan is saved by hand, and photos still uploading stop, so in those cases the warning and the sign-in page say so. Half-filled forms and the room wizard's choices are lost without a message.
4. **Not changed:** the Android app, its 14-day session, and the 30-day cap on any session.

---

## 26. Stairs, removing and dragging (owner's feedback, 2026-12-25)

Decisions in ADR-162 to ADR-165.

1. **Stairs.** Every stair tile works on every floor. A stair is put where it fits, in the selected room first; from the top floor it comes up from the floor below. If something is missing, a message over the view says what, with a button that adds it and the stair together (a room above, or a stair that does fit).
2. **Removing.** Doors, windows, rooms, items and walls, a room's own walls included, are removed from the side bar, the action ring or with Delete, in Plan and 3D, in both editors; doors, windows and walls in the floor-plan editor too. Removing a room's own wall opens the room on that side: a dashed line on the plan and a strip on the floor show where, and Put the wall back closes it. Removing the wall between two rooms makes them one room (ADR-165): the bigger one stays and the other's furniture, doors, paint and photos join it, in every version. Where that isn't possible the rooms are only opened to each other, and the message says why.
3. **Dragging.** The spot that was grabbed stays under the pointer in Plan and 3D, for a mouse and a finger. The side bar stays closed after a drag, and a click on the item opens it.
4. **Messages** show over the top of the view, in the house editor and the room planner.
5. **Uploads and the idle sign-out:** the sign-out waits while photos or a floor plan are being sent, for at most 30 minutes after the last activity (ADR-160).
6. **API:** the house save takes `merges`. The saved formats and the database are unchanged. A stair is still moved on the plan, not in 3D.

---

## 27. Deleting for good, stairs again, and exporting (owner's request, 2026-12-25)

Decisions in ADR-166 to ADR-168.

1. **Deleting a project** erases it at once, after one question. There is no Recently deleted list and no Undo. Projects deleted earlier are erased by the first maintenance run.
2. **Stairs** go in any room. A landing is added upstairs if nothing is there. Turning finds the nearest place where the turned stair fits, and a stair can be dragged in Plan and 3D.
3. **Export project**, in the house editor's More menu and the room planner's toolbar, on the web and Android: PDF, Word or images.
   - **Outside:** from the front and the back.
   - **Inside:** each floor from above, and the four standout rooms. Any other room can be ticked.
   - **Plans:** each floor to a standard scale with measurements, a site plan if there is a plot, and a list of rooms, doors and windows. Furniture on the plans can be turned off.
   - The document is made on the device. On Android the share sheet opens with the file.
4. **Export image** still saves the current view alone.
5. **Not included:** CAD formats (DXF, IFC), elevations and sections, and a north arrow, because the app doesn't know which way the house faces.
