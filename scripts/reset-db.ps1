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
$saPassword = Get-EnvValue 'MSSQL_SA_PASSWORD'
if (-not $saPassword) { throw 'No .env found. Run ./scripts/dev-up.ps1 first.' }
$connection = Get-DevConnectionString $saPassword

if ($PSCmdlet.ShouldProcess('local Spacecraft database (127.0.0.1,14333)', 'Drop and recreate')) {
    # The dotnet-ef local tool manifest lives under server/, so run from there and restore the caller's location.
    Push-Location (Join-Path $RepoRoot 'server')
    $projectArgs = @('--project', 'src/Spacecraft.Infrastructure', '--startup-project', 'src/Spacecraft.Infrastructure')
    # Passed via environment (read by the design-time factory), not argv, so it is not visible in process listings.
    $env:ConnectionStrings__Default = $connection
    try {
        Invoke-Native dotnet @('tool', 'restore')
        Invoke-Native dotnet (@('ef', 'database', 'drop', '--force') + $projectArgs)
        Invoke-Native dotnet (@('ef', 'database', 'update') + $projectArgs)
    }
    finally {
        Remove-Item Env:\ConnectionStrings__Default -ErrorAction SilentlyContinue
        Pop-Location
    }
    Write-Ok 'Database recreated'
}