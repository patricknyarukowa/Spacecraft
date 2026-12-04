# Android release build

How to produce a signed Android App Bundle (AAB) for Google Play and an APK for testing on a device. All commands are PowerShell from the repository root. The server side of a release is in [PRODUCTION.md](PRODUCTION.md).

## 1. One-time setup

### 1.1 Decide the application id

`dev.spacecraft.app` is provisional (`apps/mobile/capacitor.config.ts`, `apps/mobile/android/app/build.gradle` `namespace` and `applicationId`). **Play never lets it change after the first upload.** Choose the final reverse-domain id for a domain you control and change it in those places (plus the Java package folder `app/src/main/java/...` and `MainActivity`'s `package` line) before the first upload.

### 1.2 Create the upload key

Use Play App Signing: Google keeps the key that signs what users install, and you keep an **upload key**. A lost or leaked upload key can be reset through Play support; a lost app signing key could not.

```powershell
# Keep the keystore outside the repository (git refuses *.jks, *.keystore and keystore.properties anyway).
New-Item -ItemType Directory -Force "$env:USERPROFILE\.spacecraft-release" | Out-Null
& "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -v `
  -keystore "$env:USERPROFILE\.spacecraft-release\upload.jks" -storetype PKCS12 `
  -alias upload -keyalg RSA -keysize 4096 -validity 10000 `
  -dname "CN=<your organisation>"
```

keytool prompts for the password (with PKCS12, store and key share one password). Store the keystore file and password in your password manager or a Key Vault secret, and keep an offline backup. Never email them or put them in CI logs.

### 1.3 Play Console

Create the app, opt in to Play App Signing, and upload the first AAB to **Internal testing**. Fill in:
- **Privacy policy URL:** `https://<web app>/privacy`.
- **Data safety:** the app collects email and name (account), room photos (personal information under POPIA: the inside of a home), and designs. Data is encrypted in transit, users can delete their account and all data in the app (Account → Delete my account), and nothing is shared with third parties for advertising.
- **Account deletion URL:** `https://<web app>/app/account` (deletion needs sign-in; the privacy notice explains it).

## 2. Every release

### 2.1 Point the app at production

| File | Setting |
|---|---|
| `apps/mobile/src/environments/environment.ts` | `apiBaseUrl` (the API origin) and `webAppUrl` (links to the privacy notice and password reset) |
| `apps/mobile/src/index.html` | the CSP's `img-src` and `connect-src`: the API origin and the Blob storage origin (`https://<account>.blob.core.windows.net`), nothing else |

The API's `Cors:AllowedOrigins` must include `https://localhost` (the WebView's origin; `appsettings.json` has it). The release check refuses a build while any `.invalid` placeholder remains, while the CSP's API origin differs from `apiBaseUrl`, or while the CSP lacks a media origin:

```powershell
node scripts/check-mobile-release.mjs --release
```

### 2.2 Set the version and signing variables

`versionCode` must be higher than any previous upload; `versionName` is what users see.

```powershell
$env:SPACECRAFT_VERSION_CODE = '2'
$env:SPACECRAFT_VERSION_NAME = '1.0.1'
$env:SPACECRAFT_UPLOAD_KEYSTORE = "$env:USERPROFILE\.spacecraft-release\upload.jks"
$env:SPACECRAFT_UPLOAD_KEY_ALIAS = 'upload'
$secret = Read-Host 'Upload key password' -AsSecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret))
$env:SPACECRAFT_UPLOAD_KEYSTORE_PASSWORD = $plain
$env:SPACECRAFT_UPLOAD_KEY_PASSWORD = $plain
Remove-Variable plain, secret
```

These live only in this PowerShell session. Gradle stops any release task early, naming what's missing, if one of the four signing variables is unset.

### 2.3 Build

```powershell
npx nx run mobile:android-release
```

This runs the release check, the production web build, `cap sync`, and Gradle `bundleRelease assembleRelease`. Outputs:
- `apps/mobile/android/app/build/outputs/bundle/release/app-release.aab`: upload this to Play. It includes the R8 mapping, so Play deobfuscates crash reports without a separate upload.
- `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`: install this on a test device.

Then clear the session: `Remove-Item Env:SPACECRAFT_UPLOAD_*`.

### 2.4 Verify the artefacts

```powershell
$bt = Get-ChildItem "$env:LOCALAPPDATA\Android\Sdk\build-tools" | Sort-Object Name | Select-Object -Last 1
$apk = 'apps\mobile\android\app\build\outputs\apk\release\app-release.apk'
& "$($bt.FullName)\apksigner.bat" verify --verbose --print-certs $apk      # "Verifies", v2 scheme true, your upload certificate
& "$env:JAVA_HOME\bin\jarsigner.exe" -verify apps\mobile\android\app\build\outputs\bundle\release\app-release.aab   # "jar verified."
& "$($bt.FullName)\aapt2.exe" dump badging $apk | Select-String '^package:|debuggable'           # your id and version; no "application-debuggable"
& "$($bt.FullName)\aapt2.exe" dump xmltree --file AndroidManifest.xml $apk | Select-String 'allowBackup|usesCleartextTraffic'   # both false
```

Phase 8 ran this whole flow with a throwaway key: v2 signature verified, the version from the environment, no `debuggable`, `allowBackup` and `usesCleartextTraffic` false, the release network policy (HTTPS, system CAs only), and an R8 mapping produced.

### 2.5 Test on a device

```powershell
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" install -r apps\mobile\android\app\build\outputs\apk\release\app-release.apk
```

Smoke test on a mid-range phone before promoting the build beyond internal testing:
1. Register, confirm the email from the link, sign in; an admin account with two-step verification signs in with a code.
2. Create a project; take a photo with the camera and choose one from the gallery (consent dialog first); check that both upload and show.
3. Open the planner, add furniture, paint a wall, save; reopen and see the same design.
4. Export a PNG and share it to another app (Files, Photos or a messenger); the receiving app opens the image.
5. Sign out; sign in again after closing the app (the refresh token in the Keystore survives a restart).
6. The performance procedure ([PERFORMANCE.md](PERFORMANCE.md)) and the TalkBack check ([ACCESSIBILITY.md](ACCESSIBILITY.md) §5).

### 2.6 Promote

Internal testing → closed testing → production in the Play Console. Keep the AAB, the version, the commit hash and the smoke-test results together in the release notes.

## 3. Icons and splash

The launcher icons and splash screens are generated from the house mark by `node scripts/make-android-icons.mjs` (ASSETS.md). Re-run it after changing the mark; the output files are committed.

## 4. Not automated (yet)

Signed builds run on the owner's machine, so the upload key never reaches CI. A later option is a GitHub Actions job behind a protected environment with the keystore as an encrypted secret; it would run the same `mobile:android-release` target.
