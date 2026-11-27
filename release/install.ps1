[CmdletBinding()]
param(
    [string]$Profile = 'web',
    [switch]$WithA2UI,
    [switch]$SkipAgUi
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

function Get-ProfileBundles([string]$profileName) {
    $manifest = Join-Path $env:USERPROFILE ".dsh\profiles\$profileName\package.json"
    if (-not (Test-Path $manifest)) { return @() }
    try {
        $json = Get-Content $manifest -Raw | ConvertFrom-Json
        return @($json.dsh.profile.bundles)
    } catch {
        return @()
    }
}

$dsh = Resolve-Dsh
$agui = Join-Path $here 'dsh-ag-ui-0.1.0-r3-fixed.tgz'
$interceptor = Join-Path $here 'dsh-a2ui-interceptor-0.0.1.tgz'
foreach ($file in @($agui, $interceptor)) {
    if (-not (Test-Path $file)) { throw "missing $file" }
}

Write-Host "dsh:     $dsh"
Write-Host "profile: $Profile"
Write-Host ''

$bundles = Get-ProfileBundles $Profile

# --- prerequisite 1: dsh-a2ui (the source of [A2UI action] messages) ---
if ($bundles -contains 'dsh-a2ui') {
    Write-Host '[check] dsh-a2ui: present'
} elseif ($WithA2UI) {
    Write-Host '[check] dsh-a2ui: missing -> installing from npm (dsh-a2ui) ...'
    & $dsh plugin --profile $Profile add dsh-a2ui
    if ($LASTEXITCODE -ne 0) { throw "installing dsh-a2ui failed (exit $LASTEXITCODE)" }
    Write-Host '[check] dsh-a2ui: installed'
} else {
    Write-Host '[check] dsh-a2ui: MISSING' -ForegroundColor Yellow
    Write-Host "        The bridge will load, but nothing will produce [A2UI action] messages."
    Write-Host "        Install it first:  dsh plugin --profile $Profile add dsh-a2ui"
    Write-Host "        Or re-run this script with -WithA2UI"
    Write-Host ''
}

# --- prerequisite 2: dsh-ag-ui exposing projectDelivery ---
if ($SkipAgUi) {
    if ($bundles -contains 'dsh-ag-ui') {
        Write-Host '[check] dsh-ag-ui: present, kept as-is (-SkipAgUi)'
        Write-Host '        Only a build exposing projectDelivery works; the official 0.1.0 does not.'
    } else {
        Write-Host '[check] dsh-ag-ui: missing but -SkipAgUi was passed' -ForegroundColor Yellow
        Write-Host '        The interceptor will call a method that does not exist; install a projectDelivery build.'
    }
} else {
    if ($bundles -contains 'dsh-ag-ui') {
        Write-Host '[check] dsh-ag-ui: present -> replacing with the r3-fixed build (adds projectDelivery)'
    } else {
        Write-Host '[check] dsh-ag-ui: missing -> installing the r3-fixed build'
    }
    Write-Host '[1/2] dsh-ag-ui r3-fixed ...'
    & $dsh plugin --profile $Profile add $agui
    if ($LASTEXITCODE -ne 0) { throw "installing dsh-ag-ui failed (exit $LASTEXITCODE)" }
}

# --- the bridge itself ---
Write-Host '[2/2] dsh-a2ui-interceptor ...'
& $dsh plugin --profile $Profile add $interceptor
if ($LASTEXITCODE -ne 0) { throw "installing dsh-a2ui-interceptor failed (exit $LASTEXITCODE)" }

Write-Host ''
Write-Host 'Installed bundles:'
foreach ($name in (Get-ProfileBundles $Profile)) { Write-Host "  - $name" }

Write-Host ''
Write-Host 'Next, set the three Gateway variables before booting:'
Write-Host '  set "DSH_AG_UI_PROVIDER=<provider id registered in this profile>"'
Write-Host '  set "DSH_AG_UI_MODEL=<model id>"'
Write-Host '  set "DSH_AG_UI_SHARED_SECRET=<at least 16 bytes>"'
Write-Host ''
Write-Host "  `"$dsh`" --profile $Profile web"
Write-Host ''
Write-Host 'Verify without model spend: see probe-agui-thread.mjs in README.md'
