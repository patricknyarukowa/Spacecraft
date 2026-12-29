# Security

Target: **OWASP Top 10 (2025)** and **OWASP ASVS 4.0.3 Level 2**. This document records how each requirement is met, where in the code, and how it is tested. Each row is marked **Implemented** (with its phase) or **Planned** (with the phase that delivers it). Phase 8 re-audits the whole document.

To report a vulnerability, contact the repository owner privately. Don't open a public issue.

---

## 1. Status at a glance

| OWASP 2025 | Area | Status |
|---|---|---|
| A01 Broken Access Control | Deny-by-default fallback policy, explicit anonymous allow-list, Admin policy with a route-discovered vertical-escalation matrix, admin self-protection and last-admin invariant, scoped password-change token, safe return URLs, owner query filters with a route-discovered IDOR matrix (§2.15–§2.18) | **Implemented (P1–P7)** |
| A02 Security Misconfiguration | Security headers, nonce CSP, CORS allow-list, ProblemDetails, dev-only API docs; start-up validation of CSP extra sources and forwarded-header trust | **Implemented (P1, P8)** |
| A03 Software Supply Chain Failures | Exact pins, lock files, locked restores, NuGetAudit, npm audit, Dependabot, SHA-pinned actions, gitleaks | **Implemented (P1)** |
| A04 Cryptographic Failures | HTTPS + HSTS, JWT (HS256, ≥256-bit key from secrets, pinned algorithm), PBKDF2 210k, SHA-256-hashed refresh tokens; TOTP secrets under AES-256-GCM; Data Protection key ring in Blob wrapped by Key Vault | **Implemented (P1–P2, P8)** |
| A05 Injection | EF Core parameterised queries; Angular sanitisation guarded by lint; FluentValidation on every request DTO | **Implemented (P1–P2)**, extended per endpoint in later phases |
| A06 Insecure Design | Threat-driven plan (PLAN.md §4), ADR log, hardened upload pipeline (§2.14) | **Implemented (P0–P4)**; room photos use the same pipeline with consent, quotas and retention jobs (§2.15) |
| A07 Authentication Failures | Identity, email confirmation, escalating lockout counted atomically (race-proof), rate limits, generic errors with timing equalisation, breached-password check, refresh rotation with reuse detection | **Implemented (P2, P4)** (§2.12; account deletion shares the atomic failure counter since P4); admin TOTP 2FA with recovery codes **Implemented (P8)** (§2.19, ADR-105) |
| A08 Software or Data Integrity Failures | Lock files, no CDN scripts, self-hosted fonts and decoders | **Implemented (P1)** |
| A09 Security Logging and Alerting Failures | Serilog structured logs with redaction; request-log levels that reserve Error for server faults (client aborts included, P8); AuditLog table with admin viewer; audit IPs only from trusted proxies (P8) | **Implemented (P1–P3, P8)** |
| A10 Mishandling of Exceptional Conditions | Global exception handler → ProblemDetails, no stack traces outside Development, fail-closed options validation | **Implemented (P1)** |
| SSRF (ASVS V12/V13) | The server never fetches user-supplied URLs; the only outbound host is the fixed HIBP range API | **Implemented (P2)** |

---

## 2. Implemented controls (Phases 1–8)

### 2.1 Access control: deny by default
- **Fallback authorization policy** requires an authenticated user on every endpoint that does not call `.AllowAnonymous()` (`server/src/Spacecraft.Api/Security/AuthenticationSetup.cs`).
- An `Admin` policy (role `Admin`) is registered for `/api/v1/admin/*` (Phase 3).
- **Explicit anonymous allow-list test.** `AuthorizationTests.Every_endpoint_is_protected_unless_explicitly_allow_listed` enumerates every route and fails if an anonymous endpoint is not on the list. Adding a public endpoint is therefore a deliberate, reviewed change.
- **No route enumeration.** Unknown routes under reserved server prefixes (`/api`, `/health`, `/media`, `/openapi`, `/scalar`) return **401** to anonymous callers, the same as existing protected routes, and 404 only to authenticated callers. They never fall through to the SPA (`Spa/SpaHosting.cs`, `SpaHostingTests`).

### 2.2 JWT validation
- Validates issuer, audience, lifetime (30 s skew, expiry required), signature and the **algorithm (HS256 only)**. `MapInboundClaims` is off.
- The signing key comes from user-secrets (dev) or Key Vault (prod). Startup **fails** if the key is missing, not base64, or under 256 bits (`JwtSettingsValidator`, `SettingsValidationTests`).
- Rejection tests: missing token, wrong key, expired, wrong audience, wrong issuer, `alg: none`, and a non-pinned algorithm (HS512) signed with a valid key (`AuthorizationTests`).

### 2.3 Security headers and CSP
Set by `Security/SecurityHeadersMiddleware.cs` and covered by `SecurityHeadersTests`, `SpaHostingTests` and the E2E `documents carry a nonce-based CSP` test.

| Header | Value |
|---|---|
| `Content-Security-Policy` (HTML) | `default-src 'self'; script-src 'self' 'nonce-{n}' 'wasm-unsafe-eval'; style-src 'self' 'nonce-{n}'; img-src 'self' data: blob:; connect-src 'self' blob:; worker-src 'self' blob:; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests` |
| `Content-Security-Policy` (everything else) | `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` (legacy, alongside `frame-ancestors`) |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Cross-Origin-Resource-Policy` | `same-origin`; `cross-origin` on `/media` responses only, so the Android app (origin `https://localhost`) can load signed images |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` (non-Development) |
| `Server` | removed |

**Nonce mechanics.** The middleware generates 128 random bits per request. Angular's build copies the `__CSP_NONCE__` placeholder (from `ngCspNonce` on the root element) into every inline `<style>` and `<script>` it emits. The server renders `index.html` per request, replaces the placeholder with the nonce, and never serves `index.html` as a static file. Angular applies the same nonce to component styles at runtime.

**Why no `'strict-dynamic'`.** All scripts are same-origin bundles, and `'strict-dynamic'` would make browsers ignore `'self'`. The only same-origin user content (`/media`) is re-encoded images served with `nosniff`, which can't execute as script. `'wasm-unsafe-eval'` is needed by the self-hosted Draco and Basis decoders (Phase 6). `'unsafe-eval'` and `'unsafe-inline'` are never used.

**Verified in a real browser.** The E2E fixture fails any test that triggers a `securitypolicyviolation` event or a console error.

**Extra sources (Phase 8).** In production, photos, renders and models come from Azure Blob by SAS URL, so `Csp:ExtraImgSources` and `Csp:ExtraConnectSources` name the storage account. They go verbatim into the header, so `CspSettingsValidator` stops start-up unless every entry is a bare `https://host[:port]` origin (no wildcards, keywords, paths, user info or `;`), and, with Azure storage, unless both lists include the account origin from `Storage:AzureServiceUri`.

**Development tooling.** The Scalar API reference is mapped only in Development and is exempt from the document CSP there. The Angular dev server (`nx serve web`) sends no CSP. CSP behaviour is tested against the API-hosted production build (E2E).

### 2.4 CORS
- The default policy allows only `https://localhost` (Capacitor Android) and `capacitor://localhost` (reserved for iOS). Credentials are **never** allowed. The web app is same-origin and needs no CORS (ADR-011).
- Methods, headers and exposed headers are explicit allow-lists. Startup rejects wildcard or malformed origins (`CorsSettingsValidator`).
- Tests: allowed origins get the grant without `Allow-Credentials`. `https://evil.example`, `http://localhost` and `null` get nothing (`CorsTests`).

### 2.5 Errors and exceptional conditions
- `AddProblemDetails` + `UseExceptionHandler` + `UseStatusCodePages` produce RFC 9457 bodies with a `traceId` and no stack traces outside Development (`SecurityHeadersTests.Error_responses_are_problem_details_without_stack_traces`).
- Options validation runs at startup (`ValidateOnStart`), so a misconfigured deployment fails closed instead of running with defaults.
- Health endpoints disclose only `{"status": "..."}`: no version, host, dependency names or exception text.

### 2.6 Data access
- EF Core only. Every query is parameterised. The single planned raw-SQL use (`sp_getapplock`, ADR-021) will be parameterised and commented.
- All string columns have explicit lengths (`ConfigureConventions` default 256), so nothing becomes `nvarchar(max)` by accident.
- Keys are Guid v7 (ADR-016), so no integer IDs are exposed.

### 2.7 Frontend guardrails (ESLint, enforced in CI)
- `bypassSecurityTrust*` and `[innerHTML]` are errors and need a reviewed, justified inline disable.
- `localStorage` is banned (tokens and personal data never go there).
- Nx module boundaries: UI can't import data access, the engine can't import Angular, and shared code can't import app- or admin-scoped code.
- The access token will live in memory only, and the refresh token in an HttpOnly cookie (web) or Keystore storage (mobile) (Phase 2).

### 2.8 Supply chain
- **npm:** exact versions (`save-exact`), committed `package-lock.json`, `npm ci` in CI, `npm audit --audit-level=high` for the workspace and `tools/openapi`. npm 11's install-script allow-list blocks dependency lifecycle scripts by default.
- **NuGet:** Central Package Management with exact versions, `packages.lock.json` per project, `--locked-mode` restore in CI, `NuGetAudit` (direct and transitive, moderate and above fail the build), and `scripts/check-vulnerable-packages.ps1` (fails on High or Critical).
- **GitHub Actions:** third-party actions pinned by commit SHA. gitleaks 8.30.1 scans the full history (binary checksum verified). Reviewed false positives are allow-listed one by one, by fingerprint and with a reason, in `.gitleaksignore`; there is no blanket path or rule exclusion. `permissions: contents: read`.
- **Dependabot** covers npm (×2), NuGet, GitHub Actions, Gradle and docker-compose.
- **No CDN scripts.** Fonts are self-hosted (`@fontsource-variable/*`), and the Three.js decoders will be copied from `node_modules` at build time.

### 2.9 Secrets
- **Development:**
  - The SQL Server SA password is generated randomly by `scripts/dev-up.ps1` into `.env`, which is git-ignored.
  - The connection string and a 256-bit JWT key are stored in `dotnet user-secrets`.
  - Secret values are passed to `dotnet user-secrets` and `dotnet ef` through stdin or environment variables, never as command-line arguments, so they don't appear in process listings.
- **Production:** App Service settings that reference Key Vault (PRODUCTION.md, Phase 8).
- **Templates:** `appsettings.Example.json` and `.env.example` contain placeholders only.
- **CI:**
  - The E2E job generates a random SQL password and JWT key per run, registers them with the log masker, and discards them with the runner.
  - OpenAPI generation uses an ephemeral in-memory key.
  - No secrets are stored in the repository or in GitHub settings for Phase 1.
- Docker ports bind to `127.0.0.1` only.

### 2.10 Logging
- Serilog writes compact JSON (prod) or readable text (dev) to the console, plus rolling files in dev. Request logging records the method, path, status and duration, but **not** query strings or bodies.
- Never log passwords, tokens, cookies, authorization headers or full email addresses. The `SensitiveDataEnricher` enforces this as a backstop (§2.12).
- The request log uses **Error** only for server faults (an exception or a 5xx). A request the client abandoned (navigated away, closed the tab) logs at Information, so Error-level alerting is not drowned in client aborts (`RequestLogLevel`). Since Phase 8 the exception handler's own error log is suppressed for abandoned requests too (`SuppressDiagnosticsCallback`): SqlClient reports a cancelled command as a `SqlException`, which the framework's built-in cancellation check doesn't recognise (`RequestLogLevelTests`).

### 2.11 Mobile (Android)
- `android:allowBackup="false"` and `fullBackupContent="false"`. `data_extraction_rules.xml` excludes all domains from cloud backup and device transfer.
- **Release network policy** (`res/xml/network_security_config.xml`): HTTPS only, system CAs only (user-installed CAs not trusted). `usesCleartextTraffic="false"`.
- **Debug-only override** (`src/debug/res/xml/network_security_config.xml`) allows HTTP solely to `10.0.2.2` and `localhost` for the local dev API.
- Release builds have `minifyEnabled`, `shrinkResources` and `debuggable false`. They are signed with an upload key read from environment variables (never in the repository; Gradle refuses an unsigned release), for Play App Signing. Verified end to end in Phase 8 with a throwaway key: v2 signature, no `debuggable`, `allowBackup` and cleartext off, the release network policy, R8 mapping (docs/RELEASE.md).
- The WebView CSP comes from a meta tag. Scripts are `'self'` only. `style-src 'unsafe-inline'` is required by Ionic's web components. `img-src` and `connect-src` name exactly two remote origins: the API and the Blob account (SAS URLs). `scripts/check-mobile-release.mjs` keeps the CSP's API origin in step with `environment.ts` and refuses anything broader than bare https origins (CI); with `--release` it also refuses the `.invalid` placeholders, so a release can't ship pointing nowhere (Phase 8).
- The mobile app never uses cookies and calls the API cross-origin with bearer tokens only. The refresh token is kept in the Android Keystore (§2.12).
- Capacitor is pinned at 8.6.3 or later for GHSA-rvm3-566m-v7fv (ADR-058).
- **Image export (Phase 7).** Exports are written to the app's private cache (`exports/`, emptied before each export) and handed to the share sheet through the app's `FileProvider` (not exported; access only by per-URI grant). The receiving app gets a one-off read grant for that file. Since Phase 8 the app's provider (`file_paths.xml`) names only `cache/exports/`, down from Capacitor's default, which included the external storage root. The camera's capture flow (`takePhoto`, `chooseFromGallery`) doesn't use this provider: the Ionic camera library registers its own (`${applicationId}.camera.provider`) with broad paths of its own. That is accepted: it isn't exported, other apps can't ask it for files, and a URI exists only when the library grants one for its own capture or edit file. Overriding its paths would need the library's folder names, which aren't documented and would break capture if wrong. No storage permission is requested; file names contain only letters, digits and hyphens, so they can't leave the folder (ADR-098).

### 2.12 Authentication and sessions (Phase 2)
- **Identity** on `AddIdentityCore<AppUser>` (`server/src/Spacecraft.Infrastructure`), used through `UserManager` only (ADR-050). PBKDF2-HMAC-SHA512 with 210,000 iterations (`Auth:PasswordHashIterations`). Unique email. Email confirmation is required before sign-in.
- **Password policy:** 12 to 128 characters, no composition rules. Checked against HIBP with k-anonymity (only a 5-character SHA-1 prefix leaves the server, with `Add-Padding`, a fixed host and a 2 s timeout) and a bundled common-password list (ADR-031, ADR-056).
- **Enumeration resistance:**
  - Login returns one message for an unknown email, a wrong password and a locked account. Unknown emails still run a password hash (dummy hash), so timing matches.
  - Register, resend, forgot and reset answer 202 with the same text whether or not the account exists. Registering an existing address emails its owner instead.
  - Emails go through a background queue, so SMTP time never shows in responses (ADR-051).
- **Lockout:** 5 failures lock the account for 15 minutes, doubling per consecutive lockout up to 24 hours (`LockoutPolicy`, ADR-038). A successful sign-in resets it. Password resets clear it.
  - Failures are counted with an atomic SQL increment, and the lockout is applied by a one-shot conditional update (ADR-066). Identity's read-modify-write under the concurrency stamp lost updates: five parallel wrong guesses produced **no** lockout (found by the Phase 3 E2E run, pinned by `Parallel_wrong_passwords_are_all_counted_and_lock_once`). Successful sign-in bookkeeping is one atomic update for the same reason (overlapping sign-ins returned 500).
- **Rate limits** (ASP.NET Core rate limiter, after authentication; ADR-057):
  - login: 10/min per IP and 5/min per email;
  - register: 5/h per IP;
  - email actions: 10/h per IP and 3/h per email;
  - other anonymous auth calls: 60/min per IP;
  - account deletion: 3/h per user;
  - uploads: 60/min per user;
  - admin password actions (reset email, temporary password): 30/h per admin;
  - authenticated traffic: 300/min per user.
  All values are in `RateLimits:*`.
- **Access tokens:** HS256 JWT, 10 minutes, carrying only `sub`, `jti`, a session id, roles and a hash of the security stamp. Every request re-checks the stamp and account status through a 30-second cache that is invalidated on change (ADR-015). So password change, reset, sign-out-everywhere and deactivation end existing access tokens within one request. A forced password change issues a 5-minute token scoped to the change-password endpoint only.
- **Refresh tokens:**
  - 256-bit random values stored as SHA-256 hashes, in families with rotation on every use. The sliding lifetime is 15 minutes on the web (`Auth:WebRefreshSlidingMinutes`) and 14 days on Android (`Auth:RefreshSlidingDays`); the absolute lifetime is 30 days. The web window also binds tokens issued before it was shortened.
  - Reuse of a rotated token revokes the whole family and is audited (`Security.RefreshToken.Reuse`).
  - Rotation is an atomic conditional update, and tokens are bound to the channel they were issued for (ADR-013, ADR-052).
- **Web token handling:**
  - The access token is kept in memory only.
  - The refresh token is in `__Secure-sc_rt`: HttpOnly, Secure, SameSite=Strict, `Path=/api/v1/auth`.
  - Cookie-credential endpoints (refresh, logout) require a matching `Origin` and the antiforgery pair (`__Host-sc_af` cookie plus `X-XSRF-TOKEN` header echoing `XSRF-TOKEN`; ADR-014).
  - A non-secret `__Secure-sc_session` hint replaces any web storage (ADR-053), and a lint rule bans `localStorage`.
  - Refreshes are single-flight and serialised across tabs with Web Locks.
- **Idle sign-out, web (ADR-160):** after 10 minutes without activity in any tab, with a warning at 9, the page saves its work, revokes the session family and goes to sign-in. Uploads in progress hold this off for at most 30 minutes after the last activity.
  - Past the limit the client refuses to refresh. A refresh that is answered after the sign-out is discarded and its new token revoked.
  - Tabs exchange times and outcomes over a BroadcastChannel, never tokens or personal data. Times in the future are cut to now, and malformed messages are ignored.
  - The leave guards stand aside only for the navigation that carries the sign-out's own in-memory marker, which no URL can set. The way back is the app's own current path, checked again by `safeReturnUrl`.
  - Residual risks:
    - The 10 minutes are kept by the page. The server's own limit is 15 minutes since the last refresh, so a closed, crashed or frozen page leaves a session that can be resumed for up to that long.
    - If the server can't be reached at sign-out, the page still signs out, but the token is not revoked and expires by itself within the same 15 minutes.
    - An access token already issued stays valid for up to 10 minutes after an idle or ordinary sign-out, because only a password change, reset, sign-out everywhere or deactivation changes the stamp. It exists only in the page's memory.
    - A page that was asleep can show its content for a moment before it is covered.
    - Anything that sends real input, such as a mouse on an unsteady surface, counts as activity. The 30-day cap still applies.
- **Mobile token handling:** the access token is kept in memory. The refresh token is sent in the request body and stored in the Android Keystore (`@aparajita/capacitor-secure-storage`). Outside a device it is kept in memory, never in web storage (ADR-059). No cookies are used.
- **Email links** carry their tokens in the URL fragment, which is removed from history after reading (ADR-049). Confirmation links are valid for 24 hours. Reset links are single-use and valid for 60 minutes.
- **Client-side guards and redirects:** guards are cosmetic (the server enforces everything). `returnUrl` accepts same-app absolute paths only (`safeReturnUrl`), which blocks open redirects.
- **Admin seeding:** the first admin is created from `Seed:Admin:*` (user-secrets in dev, `scripts/seed-admin.ps1`; Key Vault in prod) with `MustChangePassword`. Nothing is hard-coded, and the seeding is audited.
- **Account deletion (POPIA):**
  - It requires the current password.
  - It is refused for the last active admin, checked in a serializable transaction.
  - It deletes the user and their sessions, queues storage deletion of everything under the user's prefix, and writes an audit entry.
- **Audit log:** password change and reset, sign-out everywhere, account deletion, photo consent granted and withdrawn, privacy notice acknowledged, refresh-token reuse and admin seeding are written with actor, target, outcome and IP. Secrets are never stored.
- **Log redaction:** the `SensitiveDataEnricher` replaces properties named like password, token, secret, authorization, cookie, signing key or connection string with `[redacted]` and masks emails (`p***@e***.com`). A real-dependency run was checked for leaks.

### 2.13 Admin console (Phase 3)
- **Vertical access control:** every `/api/v1/admin/*` route requires the `Admin` policy. `AdminAuthorizationMatrixTests` discovers the admin routes from the endpoint data source (so a new route can't be forgotten) and proves each one refuses anonymous callers (401), ordinary users (403) and the scoped password-change token. Admin responses are `no-store`.
- **Self-protection:** an admin can't deactivate, reactivate or reset the password of their own account. The refusal is audited as `Denied`.
- **Last active admin:** deactivation runs in a serializable transaction, so two admins deactivating each other at the same moment can't leave none.
- **Deactivation** revokes every refresh family, rotates the security stamp and invalidates the session cache, so existing access tokens stop working on the next request.
- **Password resets:** either a single-use, time-limited reset email to the user, or a temporary password with a forced change at next sign-in. Temporary passwords pass the same policy and breach check, are generated client-side from a CSPRNG (an unambiguous 56-symbol alphabet with rejection sampling, about 116 bits), go only in the request body, and are never echoed, logged or stored. The dialog clears the value when it closes. Admins never see existing passwords.
- **Audit log:** every admin action (activate, deactivate, reset email, temporary password, catalogue and template create, update, upload, retire and restore) and every refusal is written with actor, target, outcome and IP. The viewer filters by action, target, actor and date. Details render as text, never as HTML.
- **Search and sort input:** `LIKE` wildcards in search terms are escaped, sort fields are an allow-listed enum, and enum filters accept names only (digits are refused), so query input never shapes SQL.
- **Optimistic concurrency:** catalogue edits need `If-Match` with the row version (412 when stale), so two admins can't silently overwrite each other.

### 2.14 File uploads and media (Phase 3: admin catalogue and template files)
- **Images** (thumbnails) go through the hardened Magick.NET pipeline (ADR-010):
  - The type comes from magic bytes only (JPEG, PNG, WebP, HEIC). SVG, MVG and other text formats are refused.
  - The header is pinged before decoding: at most 12,000 px a side and 50 MP. A deny-by-default `policy.xml` coder allow-list and in-code `ResourceLimits` back this up (no disk cache, 30 s time limit).
  - The decoder is chosen explicitly from our own sniff.
  - Every image is re-encoded to WebP, which strips EXIF and GPS metadata.
  - Inputs are limited to 15 MB.
- **Models (GLB):** `GlbInspector` checks the magic, version 2, header and chunk lengths against the real file size, a JSON chunk of at most 4 MB with depth at most 64, and count caps on meshes, nodes and accessors. It refuses external and `data:` URIs and extensions outside the allow-list. The limit is 25 MB.
- **Malware hook:** every upload passes `IMalwareScanner` before parsing (a no-op in development; §4).
- **Storage keys** are generated by the server: the item's server-assigned id plus a content hash. The user's filename never reaches a path, and keys are validated so they can't leave the storage root.
- **Serving:** public catalogue and template assets are served only through `GET /media/{key}`, under immutable content-hashed keys (ADR-063), with `X-Content-Type-Options: nosniff`, an exact `Content-Type`, `Content-Disposition` and CORP. Private keys need an HMAC-signed, expiring URL locally, or a short-lived read-only user-delegation SAS on Azure (ADR-019).
- **CSRF:** bearer-only upload endpoints opt out of antiforgery. No browser attaches the `Authorization` header by itself, so there is no ambient credential to abuse (ADR-064).
- **Replaced files** are queued in a storage-deletion outbox and removed by a background worker (ADR-062).
- **SPA static files** can't shadow server routes. Startup fails if the web build contains a top-level folder named like a reserved route. Angular's default `media/` font folder was silently hidden by `/media/{**key}`, so fonts now build to `static/` (ADR-067).

### 2.15 Projects, rooms and photos (Phase 4)
- **Ownership (A01).** Projects, rooms and photos carry `OwnerId`, and `AppDbContext` applies a named `Owner` query filter fed by `ICurrentUser` (ADR-070). Without a signed-in user the filter matches nothing. Opting out is explicit (`IgnoreQueryFilters`) and appears only in maintenance jobs. Another user's ids get **404, never 403**. Children are created only after loading the parent through the filtered set, so a foreign `projectId` or `roomId` is a 404. Reordering refuses any room id that isn't in the caller's project.
- **IDOR matrix.** `OwnershipMatrixTests` discovers every route under `/projects`, `/rooms`, `/photos` and (from Phase 6) `/designs` and calls each one as a second user with the owner's ids and a body that passes validation (so the 404 comes from the ownership check, not a validation shortcut). It then compares a snapshot of the owner's rows, row versions, outbox entries and files. Anonymous calls must get 401. A new route without a known body fails the test.
- **Quotas (A06).** 100 projects per user, 50 rooms per house, 60 photos per room. They're enforced inside a transaction holding an `sp_getapplock` on the parent, so parallel requests can't exceed them (ADR-072). The tests were run with the lock removed to prove they detect the race.
- **Photo consent (POPIA).** Uploads need the current photo-notice version recorded (403 `photo_consent_required` otherwise, checked after ownership). Consent is an atomic update plus an audit entry. Both apps ask before any capture or upload and link to the privacy notice (ADR-078).
- **Photo pipeline.** Same as §2.14: magic bytes, the 15 MB limit, an IHDR size check for PNG before decoding, explicit coder, re-encode to WebP with all metadata stripped, thumbnails, malware hook, rate limit. Keys are built from GUIDs only (ADR-071). Original filenames are kept for display only, sanitised (last path segment, NFC, controls, bidi overrides, reserved and unassigned characters removed, 100 characters) and never used in a path.
- **Serving.** Photo URLs are signed for 5 minutes. Pages fetch fresh links when an image fails, at most every 30 seconds. The client accepts only `/media/...` or `https://` URLs from the API (`ProjectsApi.mediaUrl`).
- **Erasure and retention.** Deleting a photo, room or account queues one prefix deletion. So does deleting a project, which is for good (ADR-166); projects marked as deleted before that are erased by the daily purge. Daily jobs remove refresh tokens 30 days after expiry, null audit IP addresses after 12 months, and sweep unreferenced files older than 24 hours. The sweep has a safety stop, and a test fails if a new storage-key column isn't checked (ADR-074).
- **Android.** `@capacitor/camera` adds no permissions (camera intent and Photo Picker; the merged manifest lists only `INTERNET`). Picked files are read only from local WebView URLs, and nothing is saved to the gallery (ADR-077). **Phase 8:** the production mobile CSP (`img-src`) must include the Azure Blob origin that serves SAS URLs.

### 2.16 Room modelling and wall textures (Phase 5)
- **Ownership (A01).** `WallTexture` carries `OwnerId` and joins the `Owner` and `SoftDelete` filters. The IDOR matrix now also discovers `/wall-textures` and the new geometry and texture routes, and its snapshot includes textures. A texture can only be made from the caller's own photo, for a wall of that photo's room.
- **Geometry input (A05, A06).** `PUT /rooms/{id}/geometry` caps the body at 64 KB (declared on the endpoint; Kestrel enforces it), validates every rule server-side (corner, wall and opening counts and sizes, simple polygon, coordinates within ±100 m, id format) and stamps the provider itself, ignoring what the client claims (ADR-081). The client's validator only gives earlier feedback.
- **Lost updates.** Saving requires `If-Match` (428 without it, 412 if stale), so a plan saved elsewhere is never overwritten silently. Removing walls clears their photo tags and textures in the same transaction.
- **Texture pipeline.** Rectification reads only the stored, already re-encoded WebP photo, never new user bytes. Corners are validated (inside the photo, in order, convex, at least 1% of it), and the output size is bounded (2048 px long edge, 16 px short edge). The result is a stripped WebP stored under the photo's GUID prefix, served by signed URL only, and removed with its photo, room, project or account. The route shares the upload rate limit (ADR-082).
- **Cross-origin media.** Signed `/media` links get a CORS grant (no credentials) for the allow-listed app origins, which WebGL needs to use a texture on Android. The signature is still required.
- **3D view.** Three.js is bundled (no CDN) and loaded lazily. The E2E run of the 3D view checks for CSP violations and console errors.

### 2.17 Designs, scenes and the furniture catalogue (Phase 6)
- **Ownership (A01).** `Design` carries `OwnerId` and joins the `Owner` filter, and the `SoftDelete` filter through its room. The IDOR matrix discovers every `/designs` route and its snapshot includes designs and the project's recent colours, so another user's ids return 404 and change nothing.
- **Scene input (A05).** `PUT /designs/{id}/scene` caps the body at 256 KB plus a small margin (declared on the endpoint) and validates `SceneDocument` (version 2 since Phase 10, §2.21) server-side: schema version, at most 200 items and 64 wall finishes, ids, coordinates within ±100 m, mounting heights, finish kinds and `#RRGGBB` colours, floor materials from a fixed list, and each item's size within its catalogue entry's limits. Unknown catalogue ids are refused. The client runs the same rules only for earlier feedback (ADR-089).
- **Lost updates.** Scene saves require `If-Match` (428/412). The planner never overwrites another device's save without the user choosing "Keep mine" (ADR-092). Recent colours are last-write-wins by design (ADR-090) and validated (at most 16 hex colours).
- **Catalogue exposure.** The public catalogue lists active items only. A design response adds the entries its own scene places, retired ones included, so a user sees nothing beyond their own design's furniture.
- **Seeded assets (A08).** The seed catalogue is built from downloads checked by SHA-256 and committed. At startup each file still goes through the normal GLB inspection and image re-encoding, and creation is audited (ADR-087). No asset is fetched at build or run time.
- **Output.** Item names, colours and dimensions reach the page only through Angular bindings (interpolation, attribute and style bindings, which Angular sanitises); nothing bypasses sanitisation. Models load from same-origin `/media`; decoders are self-hosted under `/planner/`.

### 2.18 Design proposals, renders and export (Phase 7)
- **Ownership (A01).** Create, duplicate, rename, delete and thumbnail routes join the route-discovered IDOR matrix with real bodies; the snapshot covers proposals, renders and the outbox, so another user's ids return 404 and change nothing. Duplicate authorises on the source design, and the copy belongs to the source's room and owner.
- **Quotas under concurrency.** At most 20 designs per room, counted and inserted under an application lock; a test fires 12 parallel creates and duplicates at a room with 19 designs and gets exactly one success (ADR-096).
- **Render uploads.** `PUT /designs/{id}/thumbnail` is a multipart upload with a 4 MB cap, the upload rate limit and the photo pipeline: magic bytes, explicit coder, size checks before decoding, re-encode to 512 px WebP with metadata stripped. SVG, decompression bombs and truncated files are refused. Keys are hash-named inside the design's GUID prefix; the replaced render and a deleted design's files go through the storage-deletion outbox, and the orphan sweep checks the render table (ADR-095). Renders are served by signed URL only, like photos.
- **Names (A05).** Design names are validated server-side (required, at most 100 characters, the same unsafe-character rules as project names) and reach the page only through bindings.
- **Export.** Images are made in the browser from what is on screen; the server has no rendering endpoint. Plan exports carry their styles as SVG presentation attributes, so the CSP needs no `'unsafe-inline'` for style attributes; the SVG is drawn into a canvas from a same-document blob and never inserted into the page (ADR-098).

### 2.19 Hardening and privacy (Phase 8)
- **Dependencies (A06).** Patch updates across Angular, Ionic, Vite, Vitest 5, Playwright and Scalar; `npm audit` and the NuGet vulnerability check are clean. Capacitor stays on 8.6.3 because the Keystore secure-storage plugin has no Capacitor 9 release (ADR-103).
- **Privacy notice acknowledgement (POPIA s18).** Registration requires the current notice version (validator; anything else is 400) and stores the version and time on the user. Accounts from before version 2 are asked once, in both apps, until they acknowledge it; the acknowledgement is an atomic update plus an audit entry (`User.PrivacyNotice.Accept`). Admins see both versions on the user detail (ADR-104).
- **Withdrawing photo consent (POPIA s11(2)(b)).** `DELETE /api/v1/account/photo-consent` clears the consent atomically and is audited (`User.PhotoConsent.Withdraw`). Uploads then fail with `photo_consent_required` until consent is given again; stored photos are kept until the user deletes them.
- **Admin two-step verification (A07, ASVS 2.8).** TOTP (RFC 6238) with a 160-bit secret encrypted by AES-256-GCM under a Key Vault key, bound to the user id. Codes are single-use per time step through a conditional update; ten one-time recovery codes are stored as SHA-256 hashes. Sign-in becomes two steps: the password yields only a five-minute `scope=2fa` token for `POST /auth/login/two-factor`, and the failure count isn't reset in between, so wrong codes share the escalating lockout. Verified sessions carry `amr=mfa`; with `TwoFactor:RequiredForAdmins` (on in production) the Admin policy requires it, while an admin's own enrolment endpoints don't, so enrolment is always reachable. Enabling ends every session; disabling needs the password and a code. Enable, disable, recovery-code use and replacement, and an admin turning it off for someone else are audited and emailed (ADR-105).
- **Re-audit fixes.** `X-Forwarded-For` was trusted from any sender when no proxy was configured (the middleware reads empty trust lists as "trust everyone"), so a directly connected client could choose a new address for every request and avoid the per-IP limits on login, registration and password reset, and forge audit-log IPs. Forwarded headers are now ignored unless `ForwardedHeaders:KnownProxies`/`KnownNetworks` name the proxies or `TrustAllProxies` is set for App Service, whose front end is the only way in; only the last address is used (ADR-107, `AdminSeedingAndRateLimitTests`). The Data Protection key ring (antiforgery, email confirmation and reset tokens) is stored in Blob and encrypted with a Key Vault key in production, as ADR-030 intended but never wired; start-up fails without it when Azure storage is used. CSP extra sources are validated at start-up (§2.3); the Android `FileProvider` is narrowed to the export folder (§2.11); the mobile CSP is checked against the API origin in CI and for placeholders before a release build; HEIC uploads now have an end-to-end test (a self-made fixture, `scripts/fixtures/make-heic-fixture.py`, since Magick.NET can decode HEIC but not encode it).
- **Known limitation: email delivery.** Emails wait in a bounded in-memory queue (ADR-051), so messages queued during a restart are lost. Every email is re-requestable (confirmation, reset, the admin's reset link) or informational (two-step changes), so this is accepted for launch; a durable outbox table is the upgrade if delivery guarantees are needed.
- **Responsible party details.** The notice's responsible party and Information Officer come from `Legal:*` configuration through the anonymous, read-only `GET /api/v1/legal/privacy-contacts` (allow-listed in `AuthorizationTests`, configuration only, no user data). The repository holds only the names, and the notice leaves out what isn't set; the `LegalSettingsValidator` stops the API from starting outside Development and Testing until the address and emails are set too. The owner must supply them at deployment, and the notice needs a lawyer's review before launch.

### 2.20 Rooms from photos (Phase 9)
- **No new upload surface (A06).** Jobs take the ids of photos already uploaded through the hardened pipeline (§2.15); every id must belong to the room (404 otherwise) and be assigned to a wall of the target geometry. The vision code reads only stored, re-encoded WebP files and decodes them with the same explicit-coder Magick.NET settings; the upload path is unchanged.
- **Ownership (A01).** Jobs are owned rows behind the Owner query filter and cascade with their room. The six routes (`/api/v1/reconstructions/*`, `/api/v1/rooms/{roomId}/reconstructions`) joined the route-discovered IDOR matrix with real bodies, and the snapshot counts jobs, so another user's ids return 404 and change nothing. Accept writes the floor plan, photo wall tags and furniture in one transaction, checks the room version recorded at start (412 `room_changed`) and the job's row version, and accepts only catalogue ids the proposal offered for that item.
- **Consent (POPIA s11).** Analysing photos is part of photo notice version 2 (ADR-116): starting or building a job needs current photo consent (`photo_consent_required`), checked after ownership, so a foreign room stays 404.
- **Models are trusted code (A08, ADR-113).** The ONNX file and query embeddings are exported from a pinned upstream revision with a locked Python toolchain (`scripts/export-models.ps1`). The manifest (embedded in the API from `models/manifest.json`) lists each file's size and SHA-256 and the label order; the API verifies every hash, refuses files not in the manifest, and never loads user-supplied models. In Production, an enabled feature with a missing or mismatched file stops start-up; elsewhere the feature reports itself unavailable. The deterministic fake vision is refused outside Development and Testing (`ReconstructionSettingsValidator`).
- **Denial of service.** One running job per room, two per user and 20 starts per user per rolling 24 hours, counted under an application lock (exact across instances); 1–30 photos per job; a fixed model input size; `MaxConcurrentJobs` inference slots per instance; a per-photo time limit and a job deadline. The worker claims jobs atomically (`UPDLOCK, READPAST`) under a lease; a job whose worker dies is retried once, then failed (`worker_lost`).
- **Strict documents (A05, A08).** Check results and proposals are versioned JSON read with required constructor parameters and unmapped members disallowed, so a corrupted or tampered row fails loudly instead of being half-read.
- **Privacy.** Processing runs on our own servers in our hosting region; nothing is sent to an outside AI service or used for training. Proposals describe the inside of a home, so they are owned data: deleted with the room or account, cleared after 7 days if not acted on, and deleted 30 days after finishing. Logs record timings, counts and outcome codes only, never labels with photo ids or file names.
- **Browser storage.** The tutorial's "seen" flag is the app's only `localStorage` value: non-personal, behind one helper in `libs/projects/reconstruction` with a documented lint exception, and listed in the privacy notice (notice version 3).

### 2.21 Owner feedback from first use (Phase 10)
- **Item labels in scenes (A03, A05, ADR-119).** Scene schema version 2 adds an optional `label` per item, user-editable free text. It is trimmed and must be 1 to 60 characters with no `<`, `>` or control characters (U+0000–001F, U+007F–009F), checked on the server (`SceneDocumentValidator`) and, for earlier feedback, in the client; the shared fixtures (`fixtures/scene-document/cases.json`) run through both. The planner shows labels only as text: in Angular interpolation and drawn onto a canvas for the 3D label, never as HTML. Version 1 scenes are read and upgraded to version 2 on save; other versions are refused.
- **Labelled boxes.** A detection with no catalogue model becomes the "Box" catalogue item, sized from the photo and clamped to 100 mm–3 m. Its label is the detection label (from the fixed list in `DetectionLabels`, not from the user), so accepting a proposal can't inject text.
- **Detection labels (A08, ADR-118).** The label list grew from 32 to 66. Only the query embeddings were re-exported (`scripts/export-models.ps1 -QueriesOnly`); the ONNX model and its SHA-256 are unchanged, and the manifest's label order and the new query file's hash are checked at start-up as before. Each label can raise its own minimum score, applied before placement.
- **Password guidance (ADR-117).** The new-password screens suggest capitals, numbers and symbols but don't require them. The policy is unchanged: at least 12 characters and a breached-password check.
- **Catalogue models.** The 40 generated shapes and the Box are written by `scripts/catalogue/shapes.mjs` (no third-party geometry) and seeded through the same GLB validation pipeline as the Kenney models.

### 2.22 Resizing rooms, doors and windows, stricter detection (Phase 11)
- **One save for room and furniture (A01, A04, ADR-121).** `PUT /designs/{id}/room` saves the room's geometry and this design's scene in one transaction. The design is found through the `Owner` filter (another user's design is 404, as everywhere), the room is the design's own room (never one named by the client), and the body is capped at the geometry cap plus the scene cap plus 8 KB. Both documents go through the same validators as `PUT /rooms/{id}/geometry` and `PUT /designs/{id}/scene`, and the geometry through `IRoomReconstructionProvider`, which stamps the provider itself. The IDOR matrix discovers the route like every other and checks that another user gets 404 with no side effects.
- **Lost updates.** `If-Match` is required for the design (428 without it) and `roomVersion` in the body for the room; either one stale is a 412 and writes nothing. Parallel saves have one winner and never mix one save's room with another's furniture (`DesignRoomTests`). Walls that go lose their photo tags and textures in the same transaction (ADR-081).
- **Opening styles and dimension lines (A05, ADR-122, ADR-126).** An opening's optional `style` is one of a fixed list per type, and a scene's optional `measures` list holds at most 50 lines with whole-millimetre ends within ±100 m. Both are checked on the server and the client with the shared fixtures, and drawn from numbers only.
- **Review crops (ADR-125).** The review draws each crop on a canvas from the signed thumbnail the page already shows. There's no new endpoint and no new copy of the photo, and the canvas is never read back, so a cross-origin thumbnail on Android needs no extra grant.
- **Stricter detection (ADR-124).** Door, window and duplicate rules run on the server's own detections. Nothing new comes from the client.

### 2.23 Planner tool rail, Build and Furnish, interior walls (Phase 12)
- **Favourites and recent items (A01, ADR-129).** `GET /account/catalogue-lists`, `PUT` and `DELETE /account/catalogue-lists/favourites/{itemId}` and `PUT /account/catalogue-lists/recent/{itemId}` act only on the signed-in user (`http.UserId()`); the route names a catalogue item, never a user, so there is no other user's list to address. They sit in the `/account` group behind the fallback policy and the no-store filter. Only active catalogue items can be added (404 otherwise), and retired items drop out of the lists when read.
- **Limits under concurrency (A04/A06).** Each change runs in a transaction under a per-user application lock (`AppLocks.CatalogueLists`), so the 200-favourite limit (409 beyond it) and the 24-item recent list hold even when requests arrive together; a unique key on user, list and item keeps one row per item. Rows cascade with the user (account deletion) and with the catalogue item.
- **Interior walls, room shapes and opening styles (A05, ADR-130, ADR-131).** `interiorWalls` (at most 64, lengths, thicknesses and coordinates bounded, unique ids) and the new door and passage styles are checked by the C# and TS validators against the shared fixtures, and save through the existing owned, version-checked `PUT /designs/{id}/room` (§2.22). No new endpoint.
- **Construction items and room photos (A08).** The columns, fireplaces, screen and forms are drawn by `scripts/catalogue/shapes.mjs` and seeded through the same GLB validation pipeline as every model. The nine Furnish room photos are open-licence (recorded in `ASSETS.md`), re-encoded to small WebP without metadata, and bundled with the app; nothing is fetched from a third party at run time.

### 2.24 Starting a project three ways, tracing floor plans (Phase 13)
- **Floor-plan images are personal information (POPIA, A01).** A plan can show an address or names, so `POST /projects/{id}/floor-plans` needs current photo consent (the photo notice from version 3 names plans), and the image goes through the photo pipeline: magic bytes, a dimension ping before decoding, the explicit coder allow-list, metadata stripped, WebP re-encode and the malware hook. PDFs are refused (not in the allow-list). Files sit under random keys in the owner's prefix and are served only through short-lived signed URLs. At most 10 plans per project, enforced under the project lock so parallel uploads can't pass it; uploads share the upload rate limit and size limits (`AsUpload`).
- **Ownership (A01, ADR-139).** `FloorPlan` has its own Owner filter and a SoftDelete filter that goes through `Projects` (which has its own Owner filter). The five plan routes joined the route-discovered IDOR matrix. A probe that removed the plan's Owner filter alone left the IDOR tests green, because the project's filter still applies; removing both turned them red. A batch of traced rooms may name only a plan from the same project (404 otherwise).
- **Drafts and batches (A05, A06).** The tracing draft is at most 64 KB and 50 rooms of at most 32 openings, coordinates bounded; the server re-serialises it, so unknown fields are dropped. Saving needs `If-Match` (412 when stale). `POST /projects/{id}/rooms/batch` validates every room before reading anything, creates all or none in one transaction under the rooms lock (so parallel traces can't pass the 50-room limit), and refuses a single-room project.
- **The room wizard (ADR-137)** places furniture on the device with our own rules; nothing is sent anywhere but our API, and a furnished room is checked against the catalogue like any saved scene (every item must exist, with its size and variant within limits), and nothing is created otherwise.
- **Erasure.** Deleting a plan, a project (after the 30-day purge) or the account removes the plan files through the deletion outbox; rooms traced from a deleted plan keep their positions and forget the plan.

### 2.25 A whole house in one editor (Phase 14)
- **Ownership (A01, ADR-140, ADR-141).** `HouseLayout` and `HouseVersion` are owned rows behind the Owner and SoftDelete filters, cascading with their project. The house routes (`GET` and `PUT /projects/{id}/house`, `POST /projects/{id}/house-versions`, `GET`, `PATCH` and `DELETE /house-versions/{id}`, `PUT /house-versions/{id}/thumbnail`) joined the route-discovered IDOR matrix, and its snapshot counts layouts, versions and their thumbnails, so another user's ids return 404 and change nothing.
- **One save, all or nothing (A01, A06, ADR-145).** Every room, design and version id in a save must belong to this house, or the whole save is refused with 404, including ids from the user's own other house (`Ids_from_another_house_or_version_in_a_save_are_not_found_and_change_nothing`, `Another_users_room_design_or_version_inside_a_save_is_not_found_and_changes_nothing`). Documents are validated before any lock or write. Under the project's rooms lock, every part must be at the version it was read at (412 naming the stale parts), and each UPDATE checks its row version too, so two saves of the same room at once can't both win (a parallel test). The 50-room limit holds across a save.
- **Limits (A05, A06).** 8 MB per save request, 50 rooms, layout 128 KB, outside finishes 4 KB, geometry 64 KB and scenes 256 KB per part, 12 floors, 20 stairs, 30 roof pieces and 20 versions per house. The C# and TypeScript layout validators check the same rules against shared fixtures (`HouseLayoutFixtureTests`).
- **Client-only rules.** Room overlaps and whether a stair fits are checked by the editor, not the server (PLAN §20.11). They only affect the owner's own drawing; the server still checks every document's bounds, that rooms are on the house's floors and that ceilings fit under their floors.
- **Moving houses over to versions** happens on first open under the rooms lock, so two tabs can't do it twice (`Two_tabs_opening_an_old_house_at_once_move_it_over_once`). Room-level design create, duplicate, rename and delete refuse a house room (409), so versions can't drift apart; so does accepting rooms from photos into a new design (`A_room_in_a_house_gets_no_design_of_its_own_from_photos`, found by the Phase 14 AppSec review's variant search). The rule lives in one place, `HouseRooms`, used by every path that makes a design.
- **Version thumbnails** go through the image pipeline and malware hook, under content-hashed keys; replaced and deleted files, and a deleted room's photos, textures and files, go through the deletion outbox. Purging a deleted house removes its versions and layout.

### 2.26 Outdoors: the plot, the ground and the garden (Phase 15)
- **No new route, upload or file (A01, A10, ADR-150).** The plot and ground travel in the house layout, and the garden in the existing `PUT /projects/{id}/house` as `garden`. Both are reached only through the owner-filtered house rows, so the route-discovered IDOR matrix already covers them. `POST /projects` gains `ground` (flat or sloped), which only shapes the caller's own new house and is refused for a Room project (`The_ground_choice_is_flat_or_sloped_and_for_a_house_only`). Tracing the plot shows the stored plan image through its existing owner-checked, signed link; nothing is uploaded or fetched.
- **The garden in the one save (A01, ADR-145).** The garden belongs to the open version, so it needs that version's row version, shared with the outside finishes. A stale one is part of the same 412 (`A_garden_needs_the_version_it_was_read_at_and_shares_it_with_the_outside_finishes`). Another user's version can't take a garden, and nothing changes (`Another_users_version_cannot_take_a_garden_and_nothing_changes`).
- **Validation and limits (A05, A06).** `OutdoorJson` mirrors the engine's rules with the same messages, from shared fixtures (`HouseLayoutFixtureTests`):
  - the layout grows to 256 KB and the garden is at most 512 KB;
  - plot: 3 to 64 corners, sides of at least 1 m, no crossing edges, within 500 m and ±300 m of the origin;
  - ground: at most 400 height points from −50 to +50 m, and 50 cover areas;
  - garden: 200 surfaces, 100 paths, 100 fences with 10 gates each, 10 pools and 400 items, each within its sizes, materials and styles;
  - garden items are checked against the catalogue like a scene's.

  A garden that breaks a rule, or places an unknown item, is refused and nothing is saved (`A_garden_that_breaks_the_rules_or_places_an_unknown_item_is_refused_and_nothing_is_saved`).
- **Null list entries (A04, A05; Phase 15 AppSec review).** FluentValidation's `RuleForEach` skips null entries and the document checks read each entry's fields, so a hand-made `[null]` in the garden, the layout or the house save's lists gave a 500. Nothing was written, because the checks run before the transaction. The API's JSON options now refuse a null entry in any list of objects or strings in any request as it is read, which the endpoint answers with 400 (`JsonNullEntries`). The layout and garden checks in the engine and the server also refuse one, with the shared message "The … list has an empty entry." (`NullEntryTests` walks every endpoint's request types, so new ones are covered; `A_save_with_an_empty_entry_in_any_list_is_refused_and_nothing_changes`).
- **Outdoor catalogue.** 77 CC0 or generated models and ambientCG textures, built with every zip's SHA-256 checked and recorded in ASSETS.md (ADR-151). Outdoor items are left out of photo matching, so a detection can't become one.

### 2.27 Finding rooms on a floor plan (Phase 16)
- **One read-only route (A01, ADR-153).** `POST /floor-plans/{id}/find-rooms` reads the caller's own plan through the owner-filtered `FloorPlans` set (404 otherwise; the route-discovered IDOR matrix covers it) and saves nothing: suggestions reach the draft only through the existing `PUT /floor-plans/{id}` with `If-Match` and the draft's checks (`Find_rooms_suggests_the_rooms_and_door_of_a_drawn_plan_and_saves_nothing`).
- **Consent (POPIA, ADR-156).** Reading a plan is analysis: it needs consent to photo notice 4, checked after ownership (`Find_rooms_needs_the_current_photo_consent`).
- **Image handling (A05, A08).** The stored plan is our own re-encoded WebP; it is decoded by the hardened Magick.NET reader (explicit coder, resource limits; ADR-010) to grey pixels at most 2400 px on the long edge. OpenCV only sees a pixel buffer, so none of its image decoders is reachable. No URL is fetched (A10).
- **Cost limits (A04).** 20 runs an hour per user (`find-rooms` policy), at most 2 runs at once on a server, waited for up to 10 s, then 429 (`Find_rooms_is_limited_per_user`, `Find_rooms_says_the_server_is_busy_when_every_slot_is_taken`). A run is cancelled with its request. The recognizer refuses scales no house could have, and its answer is bounded: the draft's room limit, 64 corners and 32 openings a room, every room passing `FloorPlanDraft.Problems` (`Noise_gives_a_bounded_answer_that_can_be_saved`).
- **Logging (A09).** The plan id, counts, the reading's problem code and the time; never the image or its contents. Busy refusals are logged (EventId 3006).
- Each guard above was broken on purpose and its test went red: the owner filter, the scale check, the consent check, the per-user limit and the busy gate.

---

## 3. Planned controls (by phase)

| Phase | Control |
|---|---|
| P8 | **Done.** Re-audit against this document and ASVS L2 with fixes (§2.19): dependency review, privacy notice acknowledgement and consent withdrawal, responsible-party configuration, admin TOTP 2FA, CSP source validation, `FileProvider` narrowed, mobile origin check, HEIC test, Data Protection key ring (ADR-030), forwarded-header trust (ADR-107), quiet client aborts; signed Android release (RELEASE.md); production guide (PRODUCTION.md). |
| P9 | **Done.** Rooms from photos (§2.20): owned jobs in the IDOR matrix, consent under photo notice version 2 (ADR-116), hashed and pinned models (ADR-113), job limits, strict result documents. |
| P11 | **Done.** Resizing rooms from the planner (§2.22): one owned, version-checked transaction for room and furniture; opening styles and dimension lines validated on both sides. |
| P12 | **Done.** Per-user catalogue lists acting only on the caller, with limits held under a per-user lock (§2.23); interior walls and new styles validated on both sides. |
| Later | Synchronous malware scanning before decoding (owner decision, PRODUCTION.md §7.4); a durable email outbox if delivery guarantees are needed (ADR-051). |

---

## 4. Malware scanning hook (production)

Uploads pass through `IMalwareScanner.ScanAsync(stream)` before decoding (admin uploads since Phase 3, room photos since Phase 4). Every environment currently registers the no-op scanner; PRODUCTION.md §7.4 has the production setup (Defender for Storage on-upload scanning of stored files) and the owner decision on scanning before decoding. The two options:

1. **Defender for Storage on-upload scanning.** Raw uploads are staged to a private quarantine container. A scan-result event triggers processing, and only clean files are decoded.
2. **Synchronous scanning** through an ICAP or AV service behind the same interface.

Images are always re-encoded, so raw user bytes are never served. Scanning is defence in depth against exploits that target the decoder itself.

---

## 5. Security test inventory

| Test | Proves |
|---|---|
| `AuthorizationTests` | Endpoint allow-list, fallback policy, 7 JWT rejection cases, valid-token acceptance |
| `SecurityHeadersTests` | Baseline headers on API responses, no `Server` header, ProblemDetails without stack traces |
| `SpaHostingTests` | Nonce in CSP matches the HTML, fresh nonce per request, `index.html` never served raw, immutable caching of hashed bundles only, reserved paths never fall back to the SPA (401; `/media` answers 403 itself), build media served from `static/`, startup refuses SPA folders that server routes would hide |
| `CorsTests` | Capacitor origins allowed without credentials; others denied |
| `SettingsValidationTests` | Weak, missing or malformed JWT keys, wildcard CORS origins, and CSP extra sources that aren't bare https origins (or miss the Azure storage origin) fail startup |
| `HealthTests` | No detail leakage on 503 |
| `RegistrationAndLoginTests` | Confirmation required, identical responses for known and unknown accounts (owner notified), weak passwords rejected alike for new and existing emails, generic login errors, lockout escalation, parallel wrong guesses all counted (one lockout), overlapping sign-ins all succeed, deactivated accounts refused, no personal data in tokens, auth responses never cached |
| `SessionTests` | Refresh cookie flags, antiforgery and Origin checks on cookie refresh, channel binding, rotation, family revocation on reuse (and death of existing access tokens), hashed storage, expiry, logout; a web session ends after 15 minutes without a refresh, also when issued under a longer window, and Android keeps 14 days |
| `TokenValidationTests` | Tokens for unknown users, with a forged security stamp or with a foreign scope are refused |
| `PasswordTests` | Resend and forgot answer the same for unknown addresses; tampered confirmation tokens refused; reset works once and ends every session; change needs the current password and signs out other sessions; forced change issues only a scoped token |
| `AccountTests` | Profile, photo-consent version (recorded atomically and audited), sign-out everywhere, deletion with password erases everything, parallel wrong passwords on deletion all counted (one lockout), last-admin protection, deactivation revokes outstanding access tokens, authentication required |
| `LegalTests`, `PhotoTests` (withdrawal), `RegistrationAndLoginTests` | The privacy contacts are public and say when they are incomplete; Production refuses to start until they are complete; registration stores the notice version and time; a stale notice version is refused; withdrawn consent blocks uploads but keeps stored photos; withdrawal and acknowledgement are audited |
| `TwoFactorTests` (domain and integration) | RFC 6238 and RFC 4648 vectors; drift window; a code can't be replayed inside its step; recovery codes work once and are replaced as a set; wrong codes count towards the lockout and the password step doesn't reset the count; the challenge token opens nothing else and dies with a security-stamp change; enabling ends every session and marks the new one `amr=mfa` (kept through refresh and a forced password change); the secret is stored encrypted; settings are admin-only; with `RequiredForAdmins` the admin console needs a verified session while enrolment stays reachable; disabling needs password and code; another admin can turn it off and end the sessions; all of it audited |
| `OwnershipMatrixTests` | Every discovered project, room, photo, wall-texture and design route (scenes, proposals, renders) answers another user with 404 and changes nothing (rows, versions, outbox, files); anonymous callers get 401; another user's room id can't be reordered into your project; queries without a signed-in user see no rows |
| `ProjectTests` | CRUD, search, filters and sort; `If-Match` (412 when stale); unsafe names refused; single-room rules; templates; reorder; deleting for good, files included; parallel creates can't exceed the project or room limits |
| `PhotoTests` | Consent required; uploads re-encoded with EXIF and comments stripped and served by signed URL only; hostile filenames sanitised; HEIC from phones converted with its GPS EXIF removed (self-made fixture); SVG, MVG, decompression bomb, truncated and empty files refused, polyglot neutralised; oversized requests refused; wall tags validated against the room; delete through the outbox; parallel uploads can't exceed the limit; account deletion erases every photo file |
| `RoomModellingTests` | Geometry saves need `If-Match` (428) and a current version (412); plans are validated with every message, normalised and stamped as manual; oversized bodies refused; removed walls clear photo tags and textures; textures keep the wall's proportions, are stripped WebP served by signed URL only, and load cross-origin for the app without credentials; bad corners and foreign walls refused; textures removed with their photo or room |
| Domain/Application geometry tests | C# validator against the shared fixtures; normalised documents validate again; texture corner rules and output sizes; the manual provider and dispatcher |
| `libs/planner/engine` specs | TS validator against the same fixtures; editing operations, snapping, units parsing, undo history |
| `libs/planner/floorplan` specs | Plan store (save with version, conflict resolution, refusing invalid plans, counting tags and textures a save would clear); keyboard editing; client corner rules mirror the server |
| E2E `modelling.spec.ts` | Edit with typed sizes, add a door, keyboard nudge and undo, save and reload the same plan; draw a new outline; tag a photo by clicking a wall; make a wall texture; the 3D view loads without CSP violations or console errors; WCAG 2.2 AA on the plan page |
| `DesignTests` | Every room gets a current-state design; scene saves need `If-Match` (428) and the current version (412); scenes checked against the catalogue items they place (unknown ids and out-of-range sizes refused); a design keeps retired items and can still be saved; malformed and oversized scenes refused; designs go with their room and project; recent colours validated and kept per project |
| `CatalogueListTests` | Favourites added once, newest first, removed; unknown and retired items refused, retired ones drop out; recent keeps the last 24; the favourite limit is exact under parallel requests; parallel toggles from several devices leave one row; one user never sees or changes another's lists; anonymous callers get 401; account deletion removes the lists |
| `CatalogueSeedTests` | The shipped catalogue is seeded with fixed ids through the upload pipeline (every category, CC0, models served as `model/gltf-binary`); re-seeding keeps an admin's edits and only re-uploads a missing file |
| `libs/planner/feature` specs | Planner store (autosave with the loaded version, gestures as one step, conflicts, edits during a save, refusing invalid scenes, locked items, recent colours); panels; plan view; keyboard |
| E2E `planner.spec.ts` | Place, recolour, paint, floor, reload the same design; plan drag, turn, lock, delete and undo; a save from another tab is a conflict; WCAG 2.2 AA on the planner UI; load budget; no CSP violations or console errors |
| `DesignProposalTests` | Blank and copied proposals; rename with and without `If-Match` (412 when stale); invalid names refused; the current state can't be deleted (409); deleting a proposal queues its files; a copy's source shown as null once deleted; parallel creates can't exceed 20 per room; renders re-encoded to 512 px WebP without changing the design's version, preferred as room and project covers, the old render queued for deletion; SVG, bomb, truncated and oversized renders refused |
| `libs/planner/three` and `libs/planner/feature` specs (Phase 7) | Viewports, export sizes, exports and renders drawn without selection or warnings (3D and plan), styles copied as presentation attributes, file names, render timing, compare differences |
| E2E `designs.spec.ts` | Copy, repaint, compare (3D, plan, one at a time) and export PNGs from the planner and compare page under the production CSP; the render appears on the room page; rename and delete, no delete for the current state; WCAG 2.2 AA on the room designs and compare pages |
| `MaintenanceJobTests` | Projects still marked as deleted are purged, whatever their age; token cleanup; audit IP retention; orphan sweep keeps young and referenced files (wall textures included); safety stop deletes nothing; every storage-key column is checked; a job locked elsewhere is skipped |
| `AdminSeedingAndRateLimitTests` | Admin seeded from configuration with forced change, idempotent, never promotes an existing account; login rate-limited per IP and per email across IPs |
| `AdminAuthorizationMatrixTests` | Every discovered admin route refuses anonymous callers, ordinary users and the scoped password-change token; admin responses never cached |
| `AdminUserTests` | Search, filters, sort and paging (wildcards literal, sort input never reaches SQL); detail never exposes secrets; deactivation blocks sign-in and kills sessions at once; self-actions refused and audited; last active admin protected; reset email single-use and sent only to the user; temporary password forces a change, ends sessions and is never echoed or stored, and must pass the policy; audit log filters |
| `CatalogueAndMediaTests` | Catalogue and template CRUD with `If-Match` (412 when stale); uploads re-encoded and served with immutable caching, `nosniff` and CORP, EXIF stripped; hostile thumbnails (SVG, MVG, decompression bomb, truncated, GLB as image) and hostile models refused and audited; built-in templates read-only; private media needs a valid signature; path traversal refused |
| `StorageComponentTests`, `AzureBlobStorageTests` | Image pipeline (WebP re-encode, metadata strip, bomb and magic-byte refusals); local storage keys can't leave the root; Azure (Azurite) round trip, prefix delete and SAS reads |
| `GlbInspectorTests`, `AdminAndCatalogueValidatorTests` | GLB structural checks, URI and extension refusals; admin and catalogue request validation, enum filters by name only |
| `RequestLogLevelTests` | Error level only for server faults; client aborts are Information |
| Domain/Application auth unit tests | Lockout escalation, refresh-token lifetimes and rotation chain, validators, token codec, email masking |
| `libs/shared/data-access` specs | In-memory access token, single-flight and cross-tab refresh, 401 retry once, guards, `safeReturnUrl` open-redirect cases |
| `idle-session.spec.ts`, `apps/web` `idle.spec.ts`, E2E `idle.spec.ts` | Idle sign-out: warning, saving, revoking and the way back; background work and still pointers don't count; no refresh past the limit and late answers revoked; tabs end together and exchange no tokens; leave guards skipped only by the sign-out |
| E2E `auth.spec.ts` | Register → confirm (real email via Mailpit) → sign in → reload restores session → sign out; refresh cookie flags in a real browser; no web storage used; generic errors; reset flow; deletion; seeded admin forced change; WCAG 2.2 AA on auth pages |
| E2E `admin.spec.ts` | Ordinary users never see or reach the console; deactivate blocks sign-in and activate restores it, both in the audit trail; temporary password forces a change; reset email via Mailpit; catalogue GLB and PNG uploads (a fake GLB refused), thumbnail served, retire; built-in templates read-only, parametric template created; WCAG 2.2 AA on admin pages; no sideways page scroll on a phone |
| E2E `projects.spec.ts` | Create a house and room, consent before the first upload, upload and see the re-encoded image through a signed `/media` link, tag a wall (persists after reload), view, delete, soft delete and restore; another user gets "not found" for a foreign project and room; unsupported files refused before upload; WCAG 2.2 AA and no sideways scroll on dashboard, project and room pages |
| E2E `privacy.spec.ts`, `admin.setup.ts` | The notice shows the configured responsible party and the Regulator's complaints page with no axe violations; withdrawing photo consent keeps the photos and asks again before the next upload; an account from before notice version 2 is asked once and the acknowledgement persists |
| `libs/projects/state` specs | Client pre-checks (type, extension fallback, size, room limit), at most three parallel uploads with progress, cancel aborts the request, consent-required handling and retry, media URL allow-list, optimistic reorder with rollback |
| E2E `foundations.spec.ts` | No CSP violations or console errors in a real browser; nonce match; WCAG 2.2 AA (axe) |
| `ReconstructionTests` | Check, build, review and accept into the current state, a new design or by replacing furniture; warnings then build anyway; nothing usable can't be built; consent needed to start and build; a room changed since the check isn't overwritten; accept refuses unknown items, models not offered and a current state with furniture; photo and wall validation and the feature switch; one running job per room and two per user under parallel starts; the daily limit; a cancelled job stays cancelled and another worker can't take it; a dead worker's job retried once then failed; expiry and clean-up; jobs deleted with their room |
| `PhotoCheckRulesTests`, `FurniturePlacementTests`, `DetectionLabelsTests`, `ReconstructionContractTests`, `ReconstructionDomainTests` | Blur, exposure, size, tilt and wall-coverage rules; box cleaning, de-duplication, merging across photos, catalogue matching and placement by wall; label words against the seed catalogue; strict document round trips; the job state machine |
| `libs/projects/reconstruction` specs, mobile `room-from-photos.page.spec.ts` | Review choices (swap only to offered models), advice and progress wording, polling and accept errors, the tutorial preference (blocked storage shows the tutorial), the plan drawing; guided capture order and Retake |
| E2E `photos.spec.ts` | Tutorial, wall assignment, photo check with advice, build anyway, review and accept into the planner on desktop and phone, with WCAG 2.2 AA at every step |
| `PlanRecognitionTests` | The recognizer on generated plans (solid, grey, scanned fully right; hatched and two-line above pinned shares); blank, black and noisy images; impossible scales; bad input and cancellation; jogs folded, crossing outlines left out, openings on the right wall as fractions; two rooms found at their sizes with the door between them |
| `FloorPlanTests` Find rooms (integration and domain) | Suggestions for a drawn plan and nothing saved; kept suggestions round-trip; 409 without a scale or image; 403 without current consent; the per-user limit and the busy gate; the `suggested` flag stored only when true and always sent |
| `FloorPlanTests` (integration and domain) | Plan uploads need consent, keep detail and are served by signed URL; PDFs and hostile files refused; parallel uploads can't pass the plan limit; drafts save with `If-Match`, out-of-image scales refused, unknown fields dropped; traced rooms created together or not at all, within the room limit in parallel; a plan from another project can't be named; deleting a plan, project or account removes its files |
| `NullEntryTests` | Every list in every endpoint's request types, nested documents included, refuses a null entry as the JSON is read; lists without nulls still read |
| `OutdoorTests`, `HouseLayoutFixtureTests` (outdoor cases) | A null entry in any list of a house save (rooms, scenes, garden, layout) is refused with 400, no exception text, nothing changed; the ground choice (flat or sloped, houses only, a sloped plot at once); the plot in layout version 2, version 1 stored as 2; plot and garden rules refused with the shared messages; a garden saved with its version, counted and catalogued; a stale garden fails the save with the outside finishes; copied and blank versions' gardens; another user's version can't take a garden |
| `HouseTests`, `HouseDomainTests`, `HouseLayoutFixtureTests` | Versions made from rooms' designs once (two tabs at once); one save creates, changes and deletes rooms with the layout, finishes and scenes; a stale part fails the whole save; two parallel saves can't both win; foreign ids in a save are not found and change nothing; checks before writes; room limit; versions blank or copied, renamed, deleted; room-level design endpoints refuse house rooms; rooms added by any path join every version; a one-room house becomes a room project; purge removes versions and layout; C# and TS layout rules agree |
| `libs/planner/engine` house specs, `libs/planner/feature` house specs | Joining, overlaps, snapping, floors and ceilings, stair rules and fitting, roofs, items between rooms and on stairs, house undo; the editor never sends a house the server would refuse, stops on a conflict and offers reload or keep mine |
| E2E `house.spec.ts` | A traced house opens joined; a door through the shared wall; a chair moved between rooms stays after reload; a room, floor, stair and roof survive reload; Proposal A compared and exported; WCAG 2.2 AA on the editor and compare pages; desktop and 360 px phone; the house load budget |
| ESLint probes | `bypassSecurityTrust*`, `localStorage` and boundary violations fail lint |

## Exporting a project (ADR-168)

- **No new server surface.** PDF, Word and image exports are made in the browser or the Android WebView from data the user already has. No request but the usual reads of models and fonts is made (checked by `export.spec.ts`).
- **Libraries:** jsPDF, docx and fflate, pinned exactly, MIT, bundled and loaded on demand. jsPDF's HTML path (html2canvas, dompurify, canvg) is not shipped. The CSP is unchanged.
- **User text** (project, version, room and item names) goes into the documents as text only: jsPDF writes it as font glyphs and docx escapes it as XML. File names go through `exportFileName`, letters and digits only.
- **Personal information:** an export can show a photo used as a wall texture. It is saved or shared only where the user puts it. On Android the file is written to the app's cache, which is emptied before each export.
