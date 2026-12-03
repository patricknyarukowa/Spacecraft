<#
.SYNOPSIS
    Starts the local development environment.

.DESCRIPTION
    1. Generates .env (random SA password) and API user-secrets (connection string, JWT and media signing keys) on first run.
    2. Starts SQL Server and Mailpit in Docker and waits until SQL Server is healthy.
    3. Applies EF Core migrations.
    4. Unless -ServicesOnly, starts the API (https://localhost:7180) and the web app (http://localhost:4200)
       in separate windows.

    Secrets never leave your machine: .env is git-ignored and user-secrets live in your user profile.

.PARAMETER ServicesOnly
    Only start the Docker services and apply migrations.

.EXAMPLE
    ./scripts/dev-up.ps1
#>
[CmdletBinding()]
param(
    [switch] $ServicesOnly
)

. (Join-Path $PSScriptRoot '_common.ps1')

Write-Step 'Checking prerequisites'
Assert-DockerRunning
$sdk = (dotnet --version)
$node = (node --version)
Write-Ok "Docker running, .NET SDK $sdk, Node $node"

Write-Step 'Preparing local secrets'
if (-not (Test-Path $EnvFile)) {
    $password = New-StrongPassword
    "MSSQL_SA_PASSWORD=$password" | Set-Content -Path $EnvFile -Encoding ascii
    Write-Ok 'Created .env with a generated SQL Server password'
}
$saPassword = Get-EnvValue 'MSSQL_SA_PASSWORD'
if (-not $saPassword) { throw '.env exists but has no MSSQL_SA_PASSWORD. Delete .env and rerun.' }

dotnet user-secrets init --project $ApiProject *> $null
$connection = Get-DevConnectionString $saPassword
if ((Get-UserSecret 'ConnectionStrings:Default') -ne $connection) {
    Set-UserSecret 'ConnectionStrings:Default' $connection
    Write-Ok 'Stored connection string in user-secrets'
}
if (-not (Get-UserSecret 'Jwt:SigningKey')) {
    Set-UserSecret 'Jwt:SigningKey' (New-Base64Key 32)
    Write-Ok 'Generated a 256-bit JWT signing key in user-secrets'
}
if (-not (Get-UserSecret 'Storage:MediaSigningKey')) {
    Set-UserSecret 'Storage:MediaSigningKey' (New-Base64Key 32)
    Write-Ok 'Generated a 256-bit media URL signing key in user-secrets'
}
if (-not (Get-UserSecret 'TwoFactor:EncryptionKey')) {
    Set-UserSecret 'TwoFactor:EncryptionKey' (New-Base64Key 32)
    Write-Ok 'Generated a 256-bit two-step verification encryption key in user-secrets'
}

Write-Step 'Starting Docker services (SQL Server, Mailpit)'
Invoke-Compose up -d --wait sqlserver mailpit
Write-Ok 'Services healthy. Mailpit UI: http://localhost:8025'

Write-Step 'Applying database migrations'
Push-Location (Join-Path $RepoRoot 'server')
try {
    Invoke-Native dotnet @('tool', 'restore')
    $env:ConnectionStrings__Default = $connection
    Invoke-Native dotnet @('ef', 'database', 'update', '--project', 'src/Spacecraft.Infrastructure', '--startup-project', 'src/Spacecraft.Infrastructure')
}
finally {
    Remove-Item Env:\ConnectionStrings__Default -ErrorAction SilentlyContinue
    Pop-Location
}
Write-Ok 'Database is up to date'

if ($ServicesOnly) {
    Write-Host ''
    Write-Host 'Services are running. Start the API with: dotnet run --project server/src/Spacecraft.Api --launch-profile https' -ForegroundColor Yellow
    return
}

Write-Step 'Starting API and web app'
$shell = if (Get-Command pwsh -ErrorAction SilentlyContinue) { 'pwsh' } else { 'powershell' }
Start-Process $shell -ArgumentList '-NoExit', '-Command', "Set-Location '$RepoRoot'; dotnet run --project server/src/Spacecraft.Api --launch-profile https"
Start-Process $shell -ArgumentList '-NoExit', '-Command', "Set-Location '$RepoRoot'; npx nx serve web"
Write-Host ''
Write-Host '  API      https://localhost:7180   (Scalar API docs: https://localhost:7180/scalar)' -ForegroundColor Green
Write-Host '  Web      http://localhost:4200' -ForegroundColor Green
Write-Host '  Mailpit  http://localhost:8025' -ForegroundColor Green
Write-Host ''
Write-Host 'First time? Trust the dev HTTPS certificate once: dotnet dev-certs https --trust' -ForegroundColor Yellow