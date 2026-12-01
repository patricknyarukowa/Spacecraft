# Security

Target: **OWASP Top 10 (2025)** and **OWASP ASVS 4.0.3 Level 2**. This document records how each requirement is met, where in the code, and how it is tested. Each row is marked **Implemented** (with its phase) or **Planned** (with the phase that delivers it). Phase 8 re-audits the whole document.

To report a vulnerability, contact the repository owner privately. Don't open a public issue.

---

## 1. Status at a glance

| OWASP 2025 | Area | Status |
|---|---|---|
| A01 Broken Access Control | Deny-by-default fallback policy, explicit anonymous allow-list, Admin policy | **Implemented (P1)** framework; ownership filters and IDOR tests **Planned (P3/P4)** |
| A02 Security Misconfiguration | Security headers, nonce CSP, CORS allow-list, ProblemDetails, dev-only API docs | **Implemented (P1)** |
| A03 Software Supply Chain Failures | Exact pins, lock files, locked restores, NuGetAudit, npm audit, Dependabot, SHA-pinned actions, gitleaks | **Implemented (P1)** |
| A04 Cryptographic Failures | HTTPS + HSTS, JWT validation (HS256, ≥256-bit key from secrets, pinned algorithm) | **Implemented (P1)** validation; token issuance and hashed refresh tokens **Planned (P2)** |
| A05 Injection | EF Core parameterised queries; Angular sanitisation guarded by lint | **Implemented (P1)** guardrails; FluentValidation per endpoint **Planned (P2+)** |
| A06 Insecure Design | Threat-driven plan (PLAN.md §4), ADR log, upload pipeline design | **Implemented (P0)** design; pipeline **Planned (P4)** |
| A07 Authentication Failures | Identity, lockout with escalation, rate limits, generic errors, breached-password check | **Planned (P2)** |
| A08 Software or Data Integrity Failures | Lock files, no CDN scripts, self-hosted fonts and decoders | **Implemented (P1)** |
| A09 Security Logging and Alerting Failures | Serilog structured logs, no secrets; AuditLog table | **Implemented (P1)** logging; audit log **Planned (P3)** |
| A10 Mishandling of Exceptional Conditions | Global exception handler → ProblemDetails, no stack traces outside Development, fail-closed options validation | **Implemented (P1)** |
| SSRF (ASVS V12/V13) | The server never fetches user-supplied URLs; the only outbound host is the fixed HIBP range API | **Policy (P1)**; HIBP client **Planned (P2)** |

---

## 2. Implemented controls (Phase 1)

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
| `Cross-Origin-Resource-Policy` | `same-origin` (relaxed for `/media` in Phase 4 so the Android app can load signed images) |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` (non-Development) |
| `Server` | removed |

**Nonce mechanics.** The middleware generates 128 random bits per request. Angular's build copies the `__CSP_NONCE__` placeholder (from `ngCspNonce` on the root element) into every inline `<style>` and `<script>` it emits. The server renders `index.html` per request, replaces the placeholder with the nonce, and never serves `index.html` as a static file. Angular applies the same nonce to component styles at runtime.

**Why no `'strict-dynamic'`.** All scripts are same-origin bundles, and `'strict-dynamic'` would make browsers ignore `'self'`. The only same-origin user content (`/media`) is re-encoded images served with `nosniff`, which can't execute as script. `'wasm-unsafe-eval'` is needed by the self-hosted Draco and Basis decoders (Phase 6). `'unsafe-eval'` and `'unsafe-inline'` are never used.

**Verified in a real browser.** The E2E fixture fails any test that triggers a `securitypolicyviolation` event or a console error.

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
- **GitHub Actions:** third-party actions pinned by commit SHA. gitleaks 8.30.1 scans the full history (binary checksum verified). `permissions: contents: read`.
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
- Rules for later phases: never log passwords, tokens, cookies, authorization headers or full email addresses. A Serilog destructuring and masking policy arrives with the first PII-bearing endpoints in Phase 2.

### 2.11 Mobile (Android)
- `android:allowBackup="false"` and `fullBackupContent="false"`. `data_extraction_rules.xml` excludes all domains from cloud backup and device transfer.
- **Release network policy** (`res/xml/network_security_config.xml`): HTTPS only, system CAs only (user-installed CAs not trusted). `usesCleartextTraffic="false"`.
- **Debug-only override** (`src/debug/res/xml/network_security_config.xml`) allows HTTP solely to `10.0.2.2` and `localhost` for the local dev API.
- Release builds have `minifyEnabled`, `shrinkResources` and `debuggable false` (verified end to end in Phase 8).
- The WebView CSP comes from a meta tag. Scripts are `'self'` only. `style-src 'unsafe-inline'` is required by Ionic's web components. `connect-src` is restricted to the API origin per build configuration.
- The mobile app never uses cookies and calls the API cross-origin with bearer tokens only.

---

## 3. Planned controls (by phase)

| Phase | Control |
|---|---|
| P2 | Identity configuration (PBKDF2 defaults, unique email, confirmation required); JWT issuance; refresh tokens hashed with rotation, family reuse detection and no grace window (ADR-013); antiforgery on cookie endpoints (ADR-014); security-stamp revocation (ADR-015); escalating lockout (ADR-038); HIBP k-anonymity check with bundled fallback (ADR-031); rate limiting on login, register, forgot, resend and delete; generic auth errors with timing equalisation; admin seeding from secrets with forced password change; Keystore secure storage on mobile; log masking policy |
| P3 | Admin policy endpoints with self-protection and last-admin invariants; AuditLog writer and viewer; vertical-escalation test matrix; GLB validation (magic, version, length, no external or `data:` URIs, extension allow-list); `IFileStorage` with signed URLs (HMAC locally, user-delegation SAS on Azure) |
| P4 | Owner query filters and IDOR test matrix; the image pipeline (magic-byte sniff, ping-before-decode dimension limits, Magick.NET explicit coder, `policy.xml` coder allow-list, resource limits, EXIF/GPS strip, WebP re-encode); malware-scanning hook `IMalwareScanner` (§4); consent recording; storage-deletion outbox and orphan sweeper; POPIA privacy notice |
| P8 | Full re-audit against this document and ASVS L2; header and CSP review; dependency review; signed release build; optional admin TOTP 2FA |

---

## 4. Malware scanning hook (production)

Uploads pass through `IMalwareScanner.ScanAsync(stream)` before decoding (Phase 4). Development uses a no-op scanner. Two production options will be documented in PRODUCTION.md:

1. **Defender for Storage on-upload scanning.** Raw uploads are staged to a private quarantine container. A scan-result event triggers processing, and only clean files are decoded.
2. **Synchronous scanning** through an ICAP or AV service behind the same interface.

Images are always re-encoded, so raw user bytes are never served. Scanning is defence in depth against exploits that target the decoder itself.

---

## 5. Security test inventory

| Test | Proves |
|---|---|
| `AuthorizationTests` | Endpoint allow-list, fallback policy, 7 JWT rejection cases, valid-token acceptance |
| `SecurityHeadersTests` | Baseline headers on API responses, no `Server` header, ProblemDetails without stack traces |
| `SpaHostingTests` | Nonce in CSP matches the HTML, fresh nonce per request, `index.html` never served raw, immutable caching of hashed bundles only, reserved paths never fall back to the SPA (401) |
| `CorsTests` | Capacitor origins allowed without credentials; others denied |
| `SettingsValidationTests` | Weak, missing or malformed JWT keys and wildcard CORS origins fail startup |
| `HealthTests` | No detail leakage on 503 |
| E2E `foundations.spec.ts` | No CSP violations or console errors in a real browser; nonce match; WCAG 2.2 AA (axe) |
| ESLint probes | `bypassSecurityTrust*`, `localStorage` and boundary violations fail lint |
