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

. (Join-Path $PSScriptRoot '_common.ps1')
$root = $RepoRoot
$openApiJson = Join-Path $root 'server/openapi/spacecraft-api.json'
$output = Join-Path $root 'libs/shared/models/src/lib/api.generated.ts'
$tools = Join-Path $root 'tools/openapi'

Write-Host '==> Generating OpenAPI document' -ForegroundColor Cyan
Invoke-Native dotnet @('build', (Join-Path $root 'server/src/Spacecraft.Api'), '-c', 'Release', '-p:OpenApiGenerateDocuments=true', '--nologo', '-v', 'quiet')

# Descriptions come from XML comments, with the line ends of the checkout: the same document on Windows and Linux.
$document = [IO.File]::ReadAllText($openApiJson).Replace('\r\n', '\n')
[IO.File]::WriteAllText($openApiJson, $document, (New-Object Text.UTF8Encoding $false))

if (-not (Test-Path (Join-Path $tools 'node_modules'))) {
    Write-Host '==> Installing openapi tools (locked)' -ForegroundColor Cyan
    Invoke-Native npm @('ci', '--prefix', $tools, '--no-audit', '--no-fund')
}

Write-Host '==> Generating TypeScript types' -ForegroundColor Cyan
Invoke-Native node @((Join-Path $tools 'node_modules/openapi-typescript/bin/cli.js'), $openApiJson, '--output', $output, '--root-types', '--root-types-no-schema-prefix')

Push-Location $root
try {
    Invoke-Native npx @('prettier', '--write', $output, $openApiJson, '--log-level', 'warn')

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
