# Shared helpers for Spacecraft dev scripts. Works in Windows PowerShell 5.1 and PowerShell 7+.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:RepoRoot = Split-Path -Parent $PSScriptRoot
$script:ApiProject = Join-Path $script:RepoRoot 'server/src/Spacecraft.Api'
$script:EnvFile = Join-Path $script:RepoRoot '.env'

function Write-Step([string] $Message) { Write-Host "==> $Message" -ForegroundColor Cyan }
function Write-Ok([string] $Message) { Write-Host "    $Message" -ForegroundColor Green }

function Get-DockerExe {
    $cmd = Get-Command docker -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $desktop = 'C:\Program Files\Docker\Docker\resources\bin\docker.exe'
    if (Test-Path $desktop) { return $desktop }
    throw 'Docker was not found. Install Docker Desktop and make sure it is running.'
}

# Runs a native command and fails on a non-zero exit code. Tools such as docker and dotnet write progress to
# stderr; under Windows PowerShell 5.1 with ErrorActionPreference=Stop, redirected stderr lines become
# terminating NativeCommandErrors. The exit code is the only reliable failure signal, so the preference is
# relaxed for the duration of the call.
function Invoke-Native([string] $FilePath, [string[]] $Arguments) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $FilePath @Arguments 2>&1 | ForEach-Object { Write-Host "    $_" }
        $code = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previous
    }
    if ($code -ne 0) { throw "$(Split-Path -Leaf $FilePath) $($Arguments -join ' ') failed (exit $code)." }
}

# docker compose against the repo's compose file, independent of the caller's current directory. The project
# directory (and so .env and the project name) defaults to the compose file's folder.
function Invoke-Compose {
    Invoke-Native (Get-DockerExe) (@('compose', '-f', (Join-Path $script:RepoRoot 'docker-compose.yml')) + $args)
}

function Assert-DockerRunning {
    $docker = Get-DockerExe
    & $docker info --format '{{.ServerVersion}}' *> $null
    if ($LASTEXITCODE -ne 0) { throw 'Docker is installed but not running. Start Docker Desktop and try again.' }
}

# Cryptographically random password that satisfies SQL Server's complexity policy.
function New-StrongPassword([int] $Length = 32) {
    $upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; $lower = 'abcdefghijkmnopqrstuvwxyz'; $digits = '23456789'; $symbols = '-_.~!'
    $all = $upper + $lower + $digits + $symbols
    $bytes = New-Object byte[] $Length
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $chars = for ($i = 0; $i -lt $Length; $i++) { $all[$bytes[$i] % $all.Length] }
    # Guarantee one of each class in fixed positions, then the random tail.
    return ($upper[$bytes[0] % $upper.Length] + $lower[$bytes[1] % $lower.Length] + $digits[$bytes[2] % $digits.Length] + $symbols[$bytes[3] % $symbols.Length] + (-join $chars)).Substring(0, $Length)
}

function New-Base64Key([int] $Bytes = 32) {
    $buffer = New-Object byte[] $Bytes
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($buffer)
    return [Convert]::ToBase64String($buffer)
}

function Get-EnvValue([string] $Name) {
    if (-not (Test-Path $script:EnvFile)) { return $null }
    foreach ($line in Get-Content $script:EnvFile) {
        if ($line -match "^\s*$([regex]::Escape($Name))=(.*)$") { return $Matches[1] }
    }
    return $null
}

# Connection string for the local Docker SQL Server. Uses 127.0.0.1, not 'localhost': localhost resolves to ::1
# first, the port is published on IPv4 only, and Docker Desktop's proxy accepts the IPv6 connection without ever
# answering, so SqlClient hangs until its timeout.
function Get-DevConnectionString([string] $SaPassword) {
    return "Server=127.0.0.1,14333;Database=Spacecraft;User Id=sa;Password=$SaPassword;TrustServerCertificate=true;Encrypt=true"
}

function Get-UserSecret([string] $Key) {
    $list = dotnet user-secrets list --project $script:ApiProject 2>$null
    foreach ($line in $list) {
        if ($line -like "$Key = *") { return $line.Substring($Key.Length + 3) }
    }
    return $null
}

# The value goes to the tool as JSON on stdin (not argv), so secrets never appear in process listings.
# Windows PowerShell 5.1 prepends a UTF-8 BOM when piping to native commands (which the tool rejects), so the
# JSON is written BOM-less to a short-lived temp file in the user's profile and redirected as stdin.
function Set-UserSecret([string] $Key, [string] $Value) {
    $tmp = [System.IO.Path]::GetTempFileName()
    try {
        $json = @{ $Key = $Value } | ConvertTo-Json -Compress
        [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
        $p = Start-Process dotnet -ArgumentList @('user-secrets', 'set', '--project', "`"$script:ApiProject`"") `
            -RedirectStandardInput $tmp -RedirectStandardOutput "$tmp.out" -NoNewWindow -Wait -PassThru
        if ($p.ExitCode -ne 0) { throw "Failed to set user-secret '$Key': $(Get-Content "$tmp.out" -Raw)" }
    }
    finally {
        Remove-Item $tmp, "$tmp.out" -Force -ErrorAction SilentlyContinue
    }
}