<#
.SYNOPSIS
    Fails if any direct or transitive NuGet package has a High or Critical advisory (CLAUDE.md section 7 A06).
.EXAMPLE
    ./scripts/check-vulnerable-packages.ps1
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$solution = Join-Path (Split-Path -Parent $PSScriptRoot) 'server/Spacecraft.slnx'
$json = dotnet list $solution package --vulnerable --include-transitive --format json | Out-String
if ($LASTEXITCODE -ne 0) { throw 'dotnet list package failed.' }
$report = $json | ConvertFrom-Json

$findings = foreach ($project in $report.projects) {
    foreach ($framework in @($project.frameworks)) {
        foreach ($pkg in @($framework.topLevelPackages) + @($framework.transitivePackages)) {
            foreach ($vuln in @($pkg.vulnerabilities)) {
                if ($vuln -and $vuln.severity -in @('High', 'Critical')) {
                    [pscustomobject]@{ Project = Split-Path $project.path -Leaf; Package = "$($pkg.id) $($pkg.resolvedVersion)"; Severity = $vuln.severity; Advisory = $vuln.advisoryurl }
                }
            }
        }
    }
}

if ($findings) {
    $findings | Format-Table -AutoSize | Out-String | Write-Host
    Write-Error 'High/Critical vulnerable NuGet packages found.'
    exit 1
}
Write-Host 'No High/Critical vulnerable NuGet packages.' -ForegroundColor Green