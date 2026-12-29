# Production on Azure (South Africa North)

How to run Spacecraft on Azure: one App Service hosting the API and the web app, Azure SQL, Blob Storage, Key Vault and Log Analytics, all in **South Africa North** so that room photos (personal information under POPIA) stay in South Africa. Commands are PowerShell with the Azure CLI (`az`). The Android app's release is in [RELEASE.md](RELEASE.md).

## 1. Architecture

```mermaid
flowchart LR
  user[Browser / Android app] -->|HTTPS| fe[App Service front end]
  fe --> app[App Service: API + web app<br/>system-assigned managed identity]
  user -->|signed SAS URLs: photos, renders, models| blob[(Storage account<br/>user-content, catalogue, dataprotection)]
  app -->|Entra ID| sql[(Azure SQL Database)]
  app -->|user delegation SAS, read/write| blob
  app -->|secrets, key wrap| kv[Key Vault]
  app -->|SMTP 587 STARTTLS| mail[Email provider]
  app -->|console logs| law[Log Analytics]
  def[Defender for Storage] -.scans uploads.-> blob
```

- The API serves the Angular build from `wwwroot` on the same origin (ADR-011), so the refresh cookie stays `SameSite=Strict` and no CORS is needed for the web app. CORS exists only for the Android app (`https://localhost`).
- The app reaches SQL, Storage and Key Vault with its **managed identity**: no connection-string passwords, storage keys or SAS keys exist anywhere.
- Media is never served by the app in production: it issues short-lived **user delegation SAS** URLs (5 minutes), signed with a key Azure derives from the managed identity.

## 2. Resources

| Resource | Settings |
|---|---|
| Resource group | `rg-spacecraft-prod`, region South Africa North |
| App Service plan | Linux, P0v3 or larger (enough for slots and Always On). With rooms from photos on, **P1v3 or larger**: the detection model is loaded into memory (a 365 MB file) and each job uses a CPU core for up to a few minutes; watch memory and CPU with the first real jobs (§7.3) |
| Web app | Runtime **.NET 10 (LTS)**; HTTPS only; minimum TLS 1.2; FTP and basic-auth publishing off; Always On on; ARR affinity off; health check path `/health/ready`; system-assigned identity on; a `staging` deployment slot |
| Azure SQL | Logical server with **Microsoft Entra-only authentication**; database on General Purpose serverless or S-tier; TDE on (default); public access off with a private endpoint, or "Allow Azure services" plus the deploy runner's IP |
| Storage account | StorageV2, LRS or ZRS; **shared key access off** (the app only uses Entra ID); public blob access off; minimum TLS 1.2; private containers `user-content`, `catalogue` and `dataprotection`, plus `models` (the verified detection model files, read by the deploy pipeline only; §5) |
| Key Vault | RBAC permission model; soft delete and **purge protection** on; secrets below; an RSA key `dataprotection` |
| Log Analytics | Workspace in the same region; App Service diagnostic settings send `AppServiceConsoleLogs` and `AppServiceHTTPLogs` |
| Defender for Cloud | Defender for Storage with **on-upload malware scanning**; Defender for App Service and SQL recommended |

### 2.1 Role assignments for the web app's identity

| Scope | Role | Why |
|---|---|---|
| Storage account | Storage Blob Data Contributor | read, write and delete media; the key ring blob |
| Storage account | Storage Blob Delegator | request the user delegation key for SAS URLs |
| Key Vault | Key Vault Secrets User | read the secrets referenced by app settings |
| Key Vault key `dataprotection` | Key Vault Crypto Service Encryption User | wrap and unwrap the Data Protection key ring |

Give the staging slot's identity the same roles (each slot has its own identity).

### 2.2 Database users

Connect to the database as the Entra admin and create two users: the app gets data rights only, and a separate migration identity (the deploy pipeline's) owns the schema (ADR-029).

```sql
CREATE USER [<web-app-name>] FROM EXTERNAL PROVIDER;
ALTER ROLE db_datareader ADD MEMBER [<web-app-name>];
ALTER ROLE db_datawriter ADD MEMBER [<web-app-name>];

CREATE USER [<deploy-identity>] FROM EXTERNAL PROVIDER;
ALTER ROLE db_owner ADD MEMBER [<deploy-identity>];
```

Repeat the first block for the staging slot's identity (`<web-app-name>/slots/staging`).

### 2.3 Blob CORS

The planner loads photos as textures and models with `crossOrigin = "anonymous"`, so the Blob service needs a CORS rule:

```powershell
az storage cors add --services b --methods GET HEAD --origins "https://<web-app-domain>" "https://localhost" `
  --allowed-headers "*" --exposed-headers "*" --max-age 3600 --account-name <storage-account> --auth-mode login
```

### 2.4 Retention that affects erasure

Account deletion removes rows and files at once (POPIA right to erasure), but copies outlive it in:
- **Blob soft delete**, if enabled: keep it short (7 days at most).
- **Azure SQL backups**: point-in-time restore keeps 7 days by default.

State both periods in the privacy notice (retention section) and don't lengthen them without updating it.

## 3. Secrets and keys

Generate each key locally and put it straight into Key Vault, never into a file or chat:

```powershell
function New-Base64Key { [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) }
az keyvault secret set --vault-name <vault> --name jwt-signing-key       --value (New-Base64Key) | Out-Null
az keyvault secret set --vault-name <vault> --name twofactor-encryption  --value (New-Base64Key) | Out-Null
az keyvault secret set --vault-name <vault> --name smtp-password         --value (Read-Host 'SMTP password') | Out-Null
az keyvault key create --vault-name <vault> --name dataprotection --kty RSA --size 3072 | Out-Null
```

| Secret | Notes |
|---|---|
| `jwt-signing-key` | 256 bits. Rotating it ends every access token at once; refresh tokens keep working, so users stay signed in. |
| `twofactor-encryption` | Exactly 32 bytes. **Back it up.** Losing or changing it disables every enrolled authenticator (recovery codes still work, and another admin can turn two-step off; §7.1). |
| `smtp-password` | From the email provider. |
| Key `dataprotection` | Wraps the Data Protection key ring (antiforgery, email confirmation and password reset tokens; ADR-030). The ring itself rotates every 90 days automatically. |

## 4. App settings

Set these on the web app (and the staging slot). `@Microsoft.KeyVault(...)` values are Key Vault references resolved by App Service with the managed identity. Double underscores separate configuration sections.

| Setting | Value |
|---|---|
| `ASPNETCORE_ENVIRONMENT` | `Production` |
| `ConnectionStrings__Default` | `Server=tcp:<sql-server>.database.windows.net,1433;Initial Catalog=Spacecraft;Authentication=Active Directory Managed Identity;Encrypt=True;` |
| `Jwt__Issuer` / `Jwt__Audience` | `https://<web-app-domain>` / `spacecraft-api` |
| `Jwt__SigningKey` | `@Microsoft.KeyVault(VaultName=<vault>;SecretName=jwt-signing-key)` |
| `TwoFactor__EncryptionKey` | `@Microsoft.KeyVault(VaultName=<vault>;SecretName=twofactor-encryption)` |
| `TwoFactor__RequiredForAdmins` | `true` |
| `Storage__Provider` | `Azure` |
| `Storage__AzureServiceUri` | `https://<storage-account>.blob.core.windows.net` |
| `DataProtection__KeyBlobUri` | `https://<storage-account>.blob.core.windows.net/dataprotection/keys.xml` |
| `DataProtection__KeyVaultKeyId` | `https://<vault>.vault.azure.net/keys/dataprotection` |
| `Csp__ExtraImgSources__0` and `Csp__ExtraConnectSources__0` | `https://<storage-account>.blob.core.windows.net` |
| `ForwardedHeaders__TrustAllProxies` | `true` (App Service's front end is the only way in and appends the client address; ADR-107). Don't set `ASPNETCORE_FORWARDEDHEADERS_ENABLED`. |
| `App__PublicBaseUrl` | `https://<web-app-domain>` (links in emails) |
| `Spa__Enabled` | `true` |
| `Email__Host`, `Email__Port`, `Email__RequireTls`, `Email__Username`, `Email__FromAddress` | the provider's SMTP details; port 587 with `RequireTls=true` |
| `Email__Password` | `@Microsoft.KeyVault(VaultName=<vault>;SecretName=smtp-password)` |
| `Legal__ResponsibleParty__Name`, `__Address`, `__Email` | the responsible party (POPIA section 18) |
| `Legal__InformationOfficer__Name`, `__Address`, `__Email` | the Information Officer registered with the Information Regulator |
| `Seed__Admin__Email`, `Seed__Admin__Password`, `Seed__Admin__DisplayName` | first deployment only (§6) |
| `Reconstruction__Enabled` | `true` to offer rooms from photos (Phase 9); the model files must be in the package (§5) |
| `Reconstruction__ModelsPath` | `models` (relative to the content root, where §5 puts the files) |
| `Reconstruction__MaxConcurrentJobs` | `1` per instance (the default); raise only with more cores |

Start-up **refuses to run** if the JWT or two-step key is missing or weak, the legal details are still placeholders, the Data Protection settings are missing with Azure storage, a CSP source isn't a bare https origin or the storage origin is missing from it, or the forwarded-header trust is contradictory, or rooms from photos is enabled and a model file is missing or doesn't match `models/manifest.json` (a fake vision setting is refused too). Read the failure in the log stream; the message names the setting.

`Storage__MediaSigningKey` is for the local provider only and isn't needed. The rate limits (`RateLimits__*`) default to the values in `appsettings.json`.

## 5. Build and deploy

The pipeline (or the owner's machine) builds three artefacts from one commit: the migration bundle, the API with the web app inside it, and nothing else.

```powershell
# 1. Web app (production build, hashed files, CSP nonce placeholder).
npx nx build web --configuration=production

# 2. API, then the web build into its wwwroot (served by SpaHosting from the content root).
dotnet publish server/src/Spacecraft.Api -c Release -o publish
New-Item -ItemType Directory -Force publish/wwwroot | Out-Null
Copy-Item -Recurse dist/apps/web/browser/* publish/wwwroot/
# 2b. Rooms from photos only: the detection model files, from the private container (Entra sign-in, no account key).
#     The API checks each file's SHA-256 against the manifest compiled into it and won't start if one differs.
New-Item -ItemType Directory -Force publish/models | Out-Null
foreach ($name in 'owlv2.onnx', 'owlv2-queries.npy') {
  az storage blob download --auth-mode login --account-name <storage-account> --container-name models --name $name --file publish/models/$name
}
Compress-Archive -Path publish/* -DestinationPath app.zip -Force

# 3. Migration bundle (self-contained, runs without the SDK). Verified in Phase 8.
Push-Location server
dotnet tool restore
dotnet ef migrations bundle --project src/Spacecraft.Infrastructure --startup-project src/Spacecraft.Infrastructure `
  --self-contained -r linux-x64 -o ../efbundle
Pop-Location
```

Deploy to the **staging slot**, check it, then swap:

```powershell
# Migrations first, as the deploy identity (never the app's). Keep each release's migrations additive (new tables,
# nullable or defaulted columns) so the code still in production works against the new schema until the swap;
# drop old columns in a later release.
./efbundle --connection "Server=tcp:<sql-server>.database.windows.net,1433;Initial Catalog=Spacecraft;Authentication=Active Directory Default;Encrypt=True;"

az webapp deploy --resource-group rg-spacecraft-prod --name <web-app-name> --slot staging --src-path app.zip --type zip
# ...checks from section 6 against https://<web-app-name>-staging.azurewebsites.net...
az webapp deployment slot swap --resource-group rg-spacecraft-prod --name <web-app-name> --slot staging --target-slot production
```

The model files ride in the package rather than a storage mount because App Service storage mounts need an account key, and shared key access is off (§2); this also ties each release to the model it was tested with. Upload them to the `models` container once, from the folder `scripts/export-models.ps1` verified (`az storage blob upload --auth-mode login ...`); the deploy identity needs **Storage Blob Data Reader** on that container. A new model is a new manifest in a new release.

Run the bundle on Linux (a pipeline agent or Cloud Shell) since it's built for `linux-x64`, or build it with `-r win-x64` to run it from Windows. The `-r` restore adds runtime sections to the `packages.lock.json` files; build in a pipeline or a scratch checkout, or discard those changes afterwards (`git checkout -- server/src/*/packages.lock.json`), since CI restores in locked mode. Slot swaps are safe for sessions because the Data Protection key ring and the JWT key are shared by both slots.

## 6. First deployment and checks after every deployment

**First deployment only.**
1. Set the three `Seed__Admin__*` settings (password: a temporary one, at least 12 characters, from Key Vault or typed once). Start the app; it creates the admin with a confirmed email and a forced password change, only if no active admin exists.
2. Sign in, choose a new password, then **enrol two-step verification** on the Account page (required for the admin console, since `RequiredForAdmins` is true). Store the recovery codes offline.
3. Delete the `Seed__Admin__*` settings.

**After every deployment.**
1. `https://<domain>/health/ready` returns `Healthy`.
2. Response headers on `/`: a `Content-Security-Policy` with a nonce and the storage origin in `img-src` and `connect-src`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, no `Server` header (`curl.exe -sI https://<domain>/`).
3. Sign in, open a project, upload a photo: the image shows (SAS URL, Blob CORS) and no CSP errors appear in the browser console.
4. Forwarded-address check (ADR-107): sign in with a forged header, `curl.exe -H "X-Forwarded-For: 203.0.113.99" ...`, or change your password with it, then open the admin audit log: the entry must show **your real address**, not 203.0.113.99. If it shows the forged one, the front end isn't appending as expected; remove `TrustAllProxies` and investigate before going live.
5. Request a password reset for a test account: the email arrives and the link works.
6. With rooms from photos on: the log stream shows "Vision model loaded and verified", and `GET /api/v1/reconstructions/capabilities` (signed in) returns `"enabled": true`. Build a room from two photos of a test room and accept it.

## 7. Operations

### 7.1 Runbook: the only admin lost their authenticator and recovery codes

Another admin can turn two-step off from the Users page. With no other admin, do it in the database as the Entra admin, then have the user sign in and enrol again:

```sql
DECLARE @id uniqueidentifier = (SELECT Id FROM Users WHERE NormalizedEmail = UPPER(N'<admin email>'));
BEGIN TRANSACTION;
UPDATE Users SET TotpSecret = NULL, TotpPendingSecret = NULL, TotpPendingAt = NULL, TotpEnabledAt = NULL,
                 TotpLastTimeStep = NULL, SecurityStamp = REPLACE(CONVERT(nvarchar(36), NEWID()), '-', '')
WHERE Id = @id;
DELETE FROM TwoFactorRecoveryCodes WHERE UserId = @id;
UPDATE RefreshTokens SET RevokedAt = SYSDATETIMEOFFSET(), RevokedReason = 'TwoFactorChanged'
WHERE UserId = @id AND RevokedAt IS NULL;
COMMIT;
```

Existing sessions end within 30 seconds (the session cache's lifetime). Record who did this and why in the operations log, since a database change doesn't reach the app's audit log; verify the person's identity out of band first.

### 7.2 Scaling out

The app runs on several instances without changes: the key ring is shared, and background jobs (storage deletion, maintenance) take a database application lock so only one instance runs each. Photo jobs are claimed atomically from the database, so any instance can run them, each up to `Reconstruction:MaxConcurrentJobs` at a time. Two things are **per instance**: rate limits (a client spread across instances gets a little more than the limit), and the 30-second session cache (a deactivated user's access token stops working on every instance within 30 seconds).

### 7.3 Monitoring

- Alert on Error-level console logs in Log Analytics: the app logs Error only for server faults (client aborts and 4xx are Information; SECURITY.md §2.10).
- Alert on the App Service health check and HTTP 5xx rate.
- The admin console's audit log covers admin actions and sensitive user actions; logs never contain passwords, tokens or full email addresses.
- Defender for Storage alerts on malicious uploads (§7.4).
- Rooms from photos logs each job stage's outcome and duration (`Photo job ... finished as ... in ... ms`) and failures by exception type; alert on repeated `failed` outcomes or `worker_lost`.

### 7.4 Malware scanning

Uploads pass through `IMalwareScanner` before decoding (SECURITY.md §4). Production currently registers the no-op scanner, so:
- **Enable Defender for Storage on-upload scanning.** It scans what the app stores: re-encoded photos and renders, and admin GLB models, which are stored as uploaded after validation. Configure the "malicious blob" response (Event Grid or the built-in soft-delete option) and an alert.
- **Before decoding** there is no scan; the defence is the hardened image pipeline (explicit coder, deny-by-default ImageMagick policy, resource limits; ADR-010). To scan raw uploads first, implement `IMalwareScanner` against a scanning service (for example a ClamAV container behind ICAP) and register it in `DependencyInjection.cs`. This is an owner decision on cost and latency.

## 8. Owner checklist before launch

- [ ] Fill in the address and email of the responsible party and the email of the Information Officer (`Legal__*`); the repository holds only their names, and the API won't start in production without the rest. The privacy notice shows them. **Have a lawyer review the privacy notice** (POPIA sections 18, 22 and 72) before launch.
- [ ] Name the email provider and any processor outside South Africa in the notice's cross-border section, and check where each stores data.
- [ ] Sender domain: SPF, DKIM and DMARC records for `Email__FromAddress`'s domain.
- [ ] Custom domain with a managed certificate on the web app; `App__PublicBaseUrl`, `Jwt__Issuer` and the Blob CORS rule use it.
- [ ] Final Android application id and production origins (RELEASE.md).
- [ ] Back up the two-step encryption key and the upload keystore offline.
- [ ] Blob soft-delete and SQL backup retention stated in the privacy notice (§2.4).
- [ ] Rooms from photos: decide whether to turn it on at launch (`Reconstruction__Enabled`), size the plan for it (§2), and include privacy notice version 3's automated-analysis paragraph in the lawyer's review (ADR-116).
