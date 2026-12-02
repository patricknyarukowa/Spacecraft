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

if ($RemoveData) {
    Write-Step 'Stopping services and deleting volumes'
    Invoke-Compose --profile azure down --volumes
}
else {
    Write-Step 'Stopping services'
    Invoke-Compose --profile azure down
}
Write-Ok 'Done'