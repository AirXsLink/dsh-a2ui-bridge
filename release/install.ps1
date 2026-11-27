[CmdletBinding()]
param(
    [string]$Profile = 'web'
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Resolve-Dsh {
    if ($env:DSH_CLI -and (Test-Path $env:DSH_CLI)) { return (Resolve-Path $env:DSH_CLI).Path }
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'),
        'C:\Program Files\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd',
        (Join-Path $env:ProgramFiles 'DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd')
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path $candidate)) { return $candidate }
    }
    throw 'dsh.cmd not found. Set $env:DSH_CLI to its absolute path and re-run.'
}

$dsh = Resolve-Dsh
$agui = Join-Path $here 'dsh-ag-ui-0.1.0-r3-fixed.tgz'
$interceptor = Join-Path $here 'dsh-a2ui-interceptor-0.0.1.tgz'
foreach ($file in @($agui, $interceptor)) {
    if (-not (Test-Path $file)) { throw "missing $file" }
}

Write-Host "dsh: $dsh"
Write-Host "profile: $Profile"
Write-Host ''

Write-Host '[1/2] installing dsh-ag-ui r3-fixed ...'
& $dsh plugin --profile $Profile add $agui
if ($LASTEXITCODE -ne 0) { throw "dsh plugin add failed for $agui (exit $LASTEXITCODE)" }

Write-Host '[2/2] installing dsh-a2ui-interceptor ...'
& $dsh plugin --profile $Profile add $interceptor
if ($LASTEXITCODE -ne 0) { throw "dsh plugin add failed for $interceptor (exit $LASTEXITCODE)" }

Write-Host ''
Write-Host 'Installed. Set the three variables before booting:'
Write-Host '  set "DSH_AG_UI_PROVIDER=<provider id registered in this profile>"'
Write-Host '  set "DSH_AG_UI_MODEL=<model id>"'
Write-Host '  set "DSH_AG_UI_SHARED_SECRET=<at least 16 bytes>"'
Write-Host ''
Write-Host "  `"$dsh`" --profile $Profile web"
Write-Host ''
Write-Host 'Verify without model spend: see probe-agui-thread.mjs in README.md'
