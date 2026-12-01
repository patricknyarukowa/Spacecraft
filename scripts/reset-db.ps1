<#
.SYNOPSIS
    Drops and recreates the local development database, then applies all migrations.
    Development only: refuses to run against anything but the local Docker SQL Server.

.EXAMPLE
    ./scripts/reset-db.ps1
#>
[CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'High')]
param()

. (Join-Path $PSScriptRoot '_common.ps1')
Set-Location (Join-Path $RepoRoot 'server')

$saPassword = Get-EnvValue 'MSSQL_SA_PASSWORD'
if (-not $saPassword) { throw 'No .env found. Run ./scripts/dev-up.ps1 first.' }
$connection = "Server=localhost,14333;Database=Spacecraft;User Id=sa;Password=$saPassword;TrustServerCertificate=true;Encrypt=true"

if ($PSCmdlet.ShouldProcess('local Spacecraft database (localhost,14333)', 'Drop and recreate')) {
    dotnet tool restore | Out-Null
    # Passed via environment (read by the design-time factory), not argv, so it is not visible in process listings.
    $env:ConnectionStrings__Default = $connection
    dotnet ef database drop --force --project src/Spacecraft.Infrastructure --startup-project src/Spacecraft.Infrastructure
    if ($LASTEXITCODE -ne 0) { throw 'Drop failed.' }
    dotnet ef database update --project src/Spacecraft.Infrastructure --startup-project src/Spacecraft.Infrastructure
    if ($LASTEXITCODE -ne 0) { throw 'Migration failed.' }
    Remove-Item Env:\ConnectionStrings__Default -ErrorAction SilentlyContinue
    Write-Ok 'Database recreated'
}