<#
.SYNOPSIS
    Runs the real rooms-from-photos analysis on local photos and prints the photo check and the proposal.

.DESCRIPTION
    Uses the same code as a job on the server (upload re-encoding, OWLv2 on ONNX Runtime, the photo check rules and
    furniture placement) through server/tools/Spacecraft.VisionCheck. Everything runs on this machine; photos are
    not uploaded anywhere. Needs the model files from scripts/export-models.ps1.

.PARAMETER Length
    Room length in millimetres (along walls w1 and w3).

.PARAMETER Width
    Room width in millimetres (along walls w2 and w4).

.PARAMETER Photo
    One or more "path=wall" pairs. Walls of a rectangle are w1 to w4, counter-clockwise seen from above.

.EXAMPLE
    ./scripts/test-vision.ps1 -Length 5000 -Width 5500 -Photo 'C:\photos\bed1.jpg=w1','C:\photos\bed2.jpg=w2'
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidateRange(1000, 30000)] [int] $Length,
    [Parameter(Mandatory)] [ValidateRange(1000, 30000)] [int] $Width,
    [Parameter(Mandatory)] [string[]] $Photo
)

. (Join-Path $PSScriptRoot '_common.ps1')
foreach ($pair in $Photo) {
    if ($pair -notmatch '^(?<path>.+)=(?<wall>w[1-4])$') { throw "'$pair' is not path=w1..w4." }
    if (-not (Test-Path -LiteralPath $Matches.path)) { throw "Photo not found: $($Matches.path)" }
}

$project = Join-Path $RepoRoot 'server/tools/Spacecraft.VisionCheck'
$models = Join-Path $RepoRoot '.data/models'
$catalogue = Join-Path $RepoRoot 'assets/catalogue/manifest.json'
Write-Step 'Analysing the photos with the real model (this machine only)'
Invoke-Native dotnet (@('run', '--project', $project, '-c', 'Release', '--', $models, $catalogue, "$Length", "$Width") + $Photo)
