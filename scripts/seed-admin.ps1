<#
.SYNOPSIS
    Configures the first admin account for local development.

.DESCRIPTION
    Writes Seed:Admin:Email, Seed:Admin:Password and Seed:Admin:DisplayName to the API's user-secrets. On its next
    start the API creates that account with the Admin role, a confirmed email and a forced password change, but
    only when no active admin exists yet. It never promotes an existing account (ADR-019).

    The password is temporary: the first sign-in only allows choosing a new one. When -Password is omitted, a
    random password is generated and shown once.

    Production does not use this script: set Seed__Admin__Email / Seed__Admin__Password as App Service settings
    referencing Key Vault, start the app once, sign in, change the password, then remove the settings.

.PARAMETER Email
    Email address of the admin account.

.PARAMETER DisplayName
    Display name of the admin account.

.PARAMETER Password
    Temporary password (at least 12 characters). Omit it to generate one.

.EXAMPLE
    ./scripts/seed-admin.ps1 -Email admin@example.com

.EXAMPLE
    ./scripts/seed-admin.ps1 -Email admin@example.com -Password (Read-Host -AsSecureString 'Temporary password')
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[^@\s]+@[^@\s]+$')]
    [string] $Email,

    [ValidateLength(1, 100)]
    [string] $DisplayName = 'Administrator',

    [securestring] $Password
)

. (Join-Path $PSScriptRoot '_common.ps1')

$generated = $false
if ($Password) {
    $plain = [System.Net.NetworkCredential]::new('', $Password).Password
    if ($plain.Length -lt 12) { throw 'The temporary password must be at least 12 characters.' }
}
else {
    $plain = New-StrongPassword 20
    $generated = $true
}

Write-Step 'Writing Seed:Admin to the API user-secrets'
Set-UserSecret 'Seed:Admin:Email' $Email
Set-UserSecret 'Seed:Admin:DisplayName' $DisplayName
Set-UserSecret 'Seed:Admin:Password' $plain
Write-Ok "Admin seed configured for $Email."

if ($generated) {
    Write-Host ''
    Write-Host "    Temporary password (shown once): $plain" -ForegroundColor Yellow
    Write-Host '    You will be asked to choose a new password at first sign-in.'
}

Write-Host ''
Write-Host '    Restart the API to create the account. Nothing happens if an active admin already exists.'
