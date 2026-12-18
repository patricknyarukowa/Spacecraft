<#
.SYNOPSIS
    Fails if line coverage of the Domain and Application assemblies is below the threshold (CLAUDE.md section 8: 80%).

.DESCRIPTION
    Reads every Cobertura report under -Path (one per test project), merges line hits per source line across
    reports (a line counts as covered if any test project covered it), then computes coverage per package.

.EXAMPLE
    dotnet test --solution server/Spacecraft.slnx -- --coverage --coverage-output-format cobertura
    ./scripts/check-coverage.ps1
#>
[CmdletBinding()]
param(
    # dotnet test writes TestResults under the directory it runs from: the repo root (README) or server/ (CI).
    # Defaults to the repository's TestResults and server folders (set below: Windows PowerShell 5.1 leaves
    # $PSScriptRoot empty in parameter defaults).
    [string[]] $Path = @(),
    [string[]] $Packages = @('Spacecraft.Domain', 'Spacecraft.Application'),
    [double] $Threshold = 0.80
)

$ErrorActionPreference = 'Stop'
if (-not $Path) {
    $root = Split-Path -Parent $PSScriptRoot
    $Path = @((Join-Path $root 'TestResults'), (Join-Path $root 'server'))
}
$reports = $Path | Where-Object { Test-Path $_ } |
    ForEach-Object { Get-ChildItem -Path $_ -Recurse -Filter '*.cobertura.xml' } |
    Where-Object { $_.FullName -match 'TestResults' }
if (-not $reports) { throw "No Cobertura reports found under $Path. Run the tests with --coverage first." }

$lines = @{}
foreach ($report in $reports) {
    [xml] $xml = Get-Content $report.FullName -Raw
    foreach ($package in $xml.coverage.packages.package) {
        if ($Packages -notcontains $package.name) { continue }
        foreach ($class in $package.classes.class) {
            foreach ($line in $class.lines.line) {
                $key = "$($package.name)|$($class.filename)|$($line.number)"
                $hits = [int] $line.hits
                if (-not $lines.ContainsKey($key) -or $lines[$key] -lt $hits) { $lines[$key] = $hits }
            }
        }
    }
}

$failed = $false
foreach ($name in $Packages) {
    $entries = $lines.Keys | Where-Object { $_.StartsWith("$name|") }
    $total = @($entries).Count
    if ($total -eq 0) { Write-Host "$name : no coverable lines" -ForegroundColor Yellow; continue }
    $covered = @($entries | Where-Object { $lines[$_] -gt 0 }).Count
    $rate = $covered / $total
    $msg = '{0}: {1:P1} ({2}/{3} lines)' -f $name, $rate, $covered, $total
    if ($rate -lt $Threshold) { Write-Host "FAIL $msg < $('{0:P0}' -f $Threshold)" -ForegroundColor Red; $failed = $true }
    else { Write-Host "OK   $msg" -ForegroundColor Green }
}
if ($failed) { exit 1 }