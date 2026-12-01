<#
.SYNOPSIS
    Stops the local Docker services. Data volumes are kept unless -RemoveData is passed.

.EXAMPLE
    ./scripts/dev-down.ps1
    ./scripts/dev-down.ps1 -RemoveData   # also deletes the local database and blob volumes
#>
[CmdletBinding()]
param(
    [switch] $RemoveData
)

. (Join-Path $PSScriptRoot '_common.ps1')
Set-Location $RepoRoot

if ($RemoveData) {
    Write-Step 'Stopping services and deleting volumes'
    Invoke-Docker compose --profile azure down --volumes
}
else {
    Write-Step 'Stopping services'
    Invoke-Docker compose --profile azure down
}
Write-Ok 'Done'