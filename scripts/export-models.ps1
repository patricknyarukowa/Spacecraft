<#
.SYNOPSIS
    Creates the rooms-from-photos model files (ADR-109, ADR-113) in .data/models.

.DESCRIPTION
    1. Creates tools/model-export/.venv (Python 3.13) and installs the exact versions in requirements.lock.txt
       (PyTorch CPU build from the PyTorch index).
    2. Downloads OWLv2 at the pinned commit from Hugging Face and exports it to ONNX:
       .data/models/owlv2.onnx and owlv2-queries.npy (about 370 MB together; the download cache is .data/model-cache).
    3. Compares the files with models/manifest.json, which the server has built in and checks before loading.

    Needs about 5 GB of free disk space while it runs (PyTorch and the download). Nothing is sent anywhere: the
    script only downloads. Photos are never involved.

.PARAMETER QueriesOnly
    Work out only the text queries (owlv2-queries.npy) and keep the existing .data/models/owlv2.onnx, for a change to
    the detection labels (ADR-118). The model takes the queries as an input, so its file and hash don't change.

.PARAMETER UpdateManifest
    Copy the new manifest over models/manifest.json when the files differ (a new model or export). Review the
    change like any dependency update: the server will then accept only the new files.

.EXAMPLE
    ./scripts/export-models.ps1

.EXAMPLE
    ./scripts/export-models.ps1 -QueriesOnly -UpdateManifest
#>
[CmdletBinding()]
param(
    [switch] $QueriesOnly,
    [switch] $UpdateManifest
)

. (Join-Path $PSScriptRoot '_common.ps1')
$tool = Join-Path $RepoRoot 'tools/model-export'
$venv = Join-Path $tool '.venv'
$python = Join-Path $venv 'Scripts/python.exe'
$out = Join-Path $RepoRoot '.data/models'
$committed = Join-Path $RepoRoot 'models/manifest.json'

if (-not (Test-Path $python)) {
    Write-Step 'Creating the Python environment (tools/model-export/.venv)'
    $launcher = Get-Command py -ErrorAction SilentlyContinue
    if ($launcher) {
        Invoke-Native $launcher.Source @('-3.13', '-m', 'venv', $venv)
    }
    else {
        $system = Get-Command python -ErrorAction SilentlyContinue
        if (-not $system) { throw 'Python 3.13 was not found. Install it with: winget install Python.Python.3.13' }
        Invoke-Native $system.Source @('-m', 'venv', $venv)
    }
}

# No double quotes inside the argument: Windows PowerShell 5.1 drops them when calling native programs.
$version = & $python -I -c "import sys; print('%d.%d' % sys.version_info[:2])"
if ($version -ne '3.13') { throw "tools/model-export/.venv uses Python $version; delete the folder and run again with Python 3.13." }

Write-Step 'Installing the pinned packages'
$env:PIP_NO_CACHE_DIR = '1'
$env:PIP_DISABLE_PIP_VERSION_CHECK = '1'
Invoke-Native $python @('-I', '-m', 'pip', 'install', '--quiet', '--no-deps', '--extra-index-url', 'https://download.pytorch.org/whl/cpu',
    '-r', (Join-Path $tool 'requirements.lock.txt'))

$env:HF_HOME = Join-Path $RepoRoot '.data/model-cache'
$env:HF_HUB_DISABLE_TELEMETRY = '1'
$arguments = @('-I', (Join-Path $tool 'export.py'), $out)
if ($QueriesOnly) {
    Write-Step 'Working out the text queries (the model file is kept)'
    $arguments += '--queries-only'
}
else {
    Write-Step 'Exporting OWLv2 to ONNX (several minutes)'
}
Push-Location $RepoRoot
try {
    Invoke-Native $python $arguments
}
finally {
    Pop-Location
}

Write-Step 'Comparing with models/manifest.json'
$expected = Get-Content $committed -Raw | ConvertFrom-Json
$actual = Get-Content (Join-Path $out 'manifest.json') -Raw | ConvertFrom-Json
$different = @()
foreach ($file in $expected.files.PSObject.Properties) {
    $mine = $actual.files.PSObject.Properties[$file.Name]
    if (-not $mine -or $mine.Value.sha256 -ne $file.Value.sha256 -or $mine.Value.bytes -ne $file.Value.bytes) { $different += $file.Name }
}
if (($expected.labels -join ',') -ne ($actual.labels -join ',')) { $different += 'labels' }

if ($different.Count -eq 0) {
    Write-Ok 'The files match the manifest the server expects. Rooms from photos will work after an API restart.'
}
elseif ($UpdateManifest) {
    Copy-Item (Join-Path $out 'manifest.json') $committed -Force
    Write-Ok "models/manifest.json updated ($($different -join ', ')). Rebuild the API so it embeds the new manifest, and commit the change."
}
else {
    throw "The exported files differ from models/manifest.json ($($different -join ', ')). The server will refuse them. " +
        'If this is an intended model change, run again with -UpdateManifest and review the change.'
}
