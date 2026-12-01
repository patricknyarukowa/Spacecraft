<#
.SYNOPSIS
    Regenerates the OpenAPI document and the TypeScript API types (ADR-023).

.DESCRIPTION
    1. Builds Spacecraft.Api with build-time OpenAPI generation -> server/openapi/spacecraft-api.json
    2. Runs openapi-typescript (isolated toolchain in tools/openapi) -> libs/shared/models/src/lib/api.generated.ts
    Both outputs are committed. CI runs this script with -Check and fails if anything changed.

.PARAMETER Check
    Fail (exit 1) if the regenerated files differ from what is committed.

.EXAMPLE
    ./scripts/gen-api-types.ps1
#>
[CmdletBinding()]
param(
    [switch] $Check
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = Split-Path -Parent $PSScriptRoot
$openApiJson = Join-Path $root 'server/openapi/spacecraft-api.json'
$output = Join-Path $root 'libs/shared/models/src/lib/api.generated.ts'
$tools = Join-Path $root 'tools/openapi'

Write-Host '==> Generating OpenAPI document' -ForegroundColor Cyan
dotnet build (Join-Path $root 'server/src/Spacecraft.Api') -c Release -p:OpenApiGenerateDocuments=true --nologo -v quiet
if ($LASTEXITCODE -ne 0) { throw 'dotnet build failed.' }

if (-not (Test-Path (Join-Path $tools 'node_modules'))) {
    Write-Host '==> Installing openapi tools (locked)' -ForegroundColor Cyan
    npm ci --prefix $tools --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm ci (tools/openapi) failed.' }
}

Write-Host '==> Generating TypeScript types' -ForegroundColor Cyan
node (Join-Path $tools 'node_modules/openapi-typescript/bin/cli.js') $openApiJson --output $output --root-types --root-types-no-schema-prefix
if ($LASTEXITCODE -ne 0) { throw 'openapi-typescript failed.' }

Push-Location $root
try {
    npx prettier --write $output $openApiJson --log-level warn
    if ($LASTEXITCODE -ne 0) { throw 'prettier failed.' }

    if ($Check) {
        git diff --exit-code -- $output $openApiJson
        if ($LASTEXITCODE -ne 0) {
            Write-Error 'Generated API types are out of date. Run ./scripts/gen-api-types.ps1 and commit the result.'
            exit 1
        }
        Write-Host 'API types are up to date.' -ForegroundColor Green
    }
}
finally {
    Pop-Location
}
