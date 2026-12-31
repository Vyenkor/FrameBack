#Requires -Version 7.2
[CmdletBinding()]
param(
    [switch]$Offline,
    [switch]$BuildInstaller,
    [switch]$InstallCycle
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (!$IsWindows) { throw 'Desktop tests require Windows x64 and Microsoft Edge.' }
if ($InstallCycle -and !$BuildInstaller) { throw 'Include -BuildInstaller so the install cycle uses the tested source.' }

function Invoke-FrameBackCheck {
    param([string]$File, [string[]]$Arguments)
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed ($LASTEXITCODE)" }
}

$before = @{}
foreach ($key in 'NODE_PATH','PREVIEW','LAB_PREVIEW','SINGLE_LAYOUT','DOTNET_CLI_TELEMETRY_OPTOUT','DOTNET_NOLOGO') {
    $before[$key] = [Environment]::GetEnvironmentVariable($key)
}
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
    $env:DOTNET_NOLOGO = '1'
    Remove-Item -LiteralPath 'Env:PREVIEW','Env:LAB_PREVIEW','Env:SINGLE_LAYOUT' -ErrorAction SilentlyContinue
    $output = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'artifacts\verification'))
    $reports = Join-Path $output 'tests'
    New-Item -ItemType Directory -Force -Path $reports | Out-Null
    $resultPath = Join-Path $output 'test-summary.json'
    $withLab = Test-Path -LiteralPath 'Agent\Codex\FrameBack-Graphite.html'
    $result = [ordered]@{
        status = 'Running'
        startedAt = (Get-Date).ToString('O')
        prototypeSha256 = if ($withLab) { (Get-FileHash -LiteralPath 'Agent\Codex\FrameBack-Graphite.html' -Algorithm SHA256).Hash.ToLowerInvariant() } else { $null }
        dotnet = [ordered]@{}
        node = [ordered]@{}
        frontend = 0
        installer = $false
        installCycle = $false
        physicalRtu = 'Pending'
        bootstrapWithoutRuntime = 'Pending'
        designRevision = '806fa0d'
    }
    if ((Test-Path -LiteralPath '.git') -and (Get-Command git.exe -ErrorAction SilentlyContinue)) {
        $result['sourceRevision'] = (git.exe rev-parse HEAD)
        $result['sourceModified'] = [bool]@(git.exe status --porcelain -- . 'Agent\Codex\FrameBack-Graphite.html' 'assets' 'Agent\Codex\tests').Count
    }
    $result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $resultPath -Encoding utf8NoBOM

    if ($withLab) {
        foreach ($file in Get-ChildItem -LiteralPath 'Agent\Codex\tests' -Filter 'Test-*.ps1') { & $file.FullName }
    }
    & .\installer\Test-InstallerScripts.ps1
    $npmMode = if ($Offline) { '--offline' } else { '--prefer-offline' }
    Push-Location web
    try {
        Invoke-FrameBackCheck 'npm.cmd' @('ci',$npmMode,'--ignore-scripts','--no-audit','--no-fund')
        Invoke-FrameBackCheck 'npm.cmd' @('run','build')
        $testFile = Join-Path $reports 'vitest.json'
        Invoke-FrameBackCheck 'npm.cmd' @('test','--','--reporter=json',"--outputFile=$testFile")
        $tests = Get-Content -LiteralPath $testFile -Raw | ConvertFrom-Json
        $expectedSkips = if ($withLab) { 0 } else { 2 }
        if (!$tests.success -or !$tests.numPassedTests -or ($tests.numPassedTests + $expectedSkips) -ne $tests.numTotalTests) {
            throw 'Some frontend tests failed or were skipped.'
        }
        $result.frontend = $tests.numPassedTests
    } finally { Pop-Location }

    $restoreArgs = @('restore','FrameBack.slnx','--verbosity','quiet')
    if ($Offline) {
        $nuget = if ($env:NUGET_PACKAGES) { $env:NUGET_PACKAGES } else { Join-Path $env:USERPROFILE '.nuget\packages' }
        $restoreArgs += @('--source',$nuget,'-p:NuGetAudit=false')
    }
    Invoke-FrameBackCheck 'dotnet.exe' $restoreArgs
    Invoke-FrameBackCheck 'dotnet.exe' @('build','FrameBack.slnx','--no-restore','-c','Release','-v','quiet','-warnaserror')
    foreach ($project in 'FrameBack.Protocol.Tests','FrameBack.Transport.Tests','FrameBack.Bridge.Tests','acceptance\serial\SerialPeer.Tests.csproj') {
        $name = [IO.Path]::GetFileName($project).Replace('.csproj','')
        Invoke-FrameBackCheck 'dotnet.exe' @('test',$project,'--no-build','-c','Release','-v','quiet',
            '--results-directory',$reports,'--logger',"trx;LogFileName=$name.trx")
        [xml]$run = Get-Content -LiteralPath (Join-Path $reports "$name.trx") -Raw
        $counts = $run.TestRun.ResultSummary.Counters
        if ([int]$counts.passed -le 0 -or $counts.passed -ne $counts.total) { throw "Check $name results" }
        $result.dotnet[$name] = [int]$counts.passed
    }
    Invoke-FrameBackCheck 'dotnet.exe' @('run','--project','acceptance\serial\SerialPeer.csproj','-c','Release','--no-build','--','--self-test')

    if (!('FrameBackWindowProbe' -as [type])) { Add-Type -Path '.\installer\WindowProbe.cs' }
    $harness = (Resolve-Path '.\FrameBack.UiHarness\bin\Release\net10.0-windows\FrameBack.UiHarness.exe').Path
    $pickerPath = Join-Path $output ('工作目录 ' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $pickerPath | Out-Null
    try {
        [FrameBackWindowProbe]::VerifyPicker($harness, $pickerPath)
        Write-Output 'Windows folder chooser: select and cancel passed.'
    } finally { [IO.Directory]::Delete($pickerPath) }
    $result['folderPicker'] = 'Passed'

    $env:NODE_PATH = (Resolve-Path -LiteralPath 'web\node_modules').Path
    foreach ($script in 'Agent\Codex\tests\brand.cjs','Agent\Codex\tests\prototype.cjs','Agent\Codex\tests\graphite.cjs','web\tests\smoke.mjs','web\tests\native-window.mjs',
        'web\tests\desktop.mjs','web\tests\interactions.mjs','web\tests\dialog.mjs',
        'web\tests\workspace.mjs','web\tests\transactions.mjs','web\tests\tools.mjs','web\tests\responsive.mjs',
        'web\tests\library.mjs','web\tests\server-targets.mjs',
        'web\tests\timer-1000.mjs','web\tests\motion-parity.mjs',
        'web\tests\parity.mjs','web\tests\report.mjs') {
        if (!$withLab -and $script -match '^(Agent|.*(motion-parity|parity|report)\.mjs$)') { continue }
        Invoke-FrameBackCheck 'node.exe' @($script)
        $result.node[[IO.Path]::GetFileName($script)] = 'Passed'
    }
    $result['timer'] = (Get-Content -LiteralPath (Join-Path $output 'timer-1000.json') -Raw | ConvertFrom-Json).stats
    if ($withLab) {
        $visuals = @(Get-Content -LiteralPath (Join-Path $output 'parity.json') -Raw | ConvertFrom-Json)
        $result['visuals'] = [ordered]@{
            comparisons = $visuals.Count
            comparedPixels = ($visuals | Measure-Object -Property compared -Sum).Sum
            differentPixels = ($visuals | Measure-Object -Property different -Sum).Sum
            components = ($visuals | Measure-Object -Property components -Sum).Sum
        }
    } else { $result['visuals'] = 'Prototype excluded from source archive' }
    if ($BuildInstaller) {
        & .\installer\Build-FrameBack.ps1 -Offline:$Offline
        & .\installer\Verify-FrameBackPackage.ps1
        $metadata = Get-Content -LiteralPath 'artifacts\package.json' -Raw | ConvertFrom-Json
        $result['installerSha256'] = $metadata.SHA256
        $result.installer = $true
    }
    if ($InstallCycle) {
        & .\installer\Test-InstallCycle.ps1
        $cycle = Get-Content -LiteralPath (Join-Path $output 'install-cycle.json') -Raw | ConvertFrom-Json
        if ($cycle.sha256 -ne $result.installerSha256 -or $cycle.installedTCP -ne 'Passed' -or
            $cycle.installedTimerCRC -ne 'Passed' -or $cycle.installedTerminals -ne 'Passed' -or $cycle.uninstall -ne 'Passed') {
            throw 'Installed package does not match the verified package or did not pass the install cycle.'
        }
        $result.installCycle = $true
    }
    $result.status = 'Passed'
} catch {
    if (Test-Path Variable:result) { $result.status = 'Failed' }
    throw
} finally {
    if (Test-Path Variable:result) {
        $result['finishedAt'] = (Get-Date).ToString('O')
        $result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $resultPath -Encoding utf8NoBOM
        Write-Output "Results: $resultPath"
    }
    foreach ($key in $before.Keys) { [Environment]::SetEnvironmentVariable($key,$before[$key]) }
    Pop-Location
}
