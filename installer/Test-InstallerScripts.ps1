[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$buildPath = Join-Path $scriptDir 'Build-FrameBack.ps1'
$verifyPath = Join-Path $scriptDir 'Verify-FrameBackPackage.ps1'
$issPath = Join-Path $scriptDir 'FrameBack.iss'
$repoRoot = (Resolve-Path (Join-Path $scriptDir '..')).Path
$artifactRoot = Join-Path $repoRoot 'artifacts'
. (Join-Path $scriptDir 'PackageLayout.ps1')
$standard = Get-FrameBackPackageLayout -Version '0.3.1'
$full = Get-FrameBackPackageLayout -Version '0.3.1' -BundleWebView2
if ($standard.Setup -eq $full.Setup -or $standard.Runtime -eq $full.Runtime -or $standard.Metadata -eq $full.Metadata) { throw 'Package variants must not overwrite each other.' }
if ($standard.Setup -ne (Join-Path $repoRoot 'release\FrameBack-0.3.1-x64-Setup.exe')) { throw 'Unexpected release path' }
$fixture = Join-Path $artifactRoot ('layout-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture | Out-Null
try {
    foreach ($name in 'Agent','AGENTS.md') {
        $kind = if ($name -eq 'Agent') { 'Directory' } else { 'File' }
        $forbidden = New-Item -ItemType $kind -Path (Join-Path $fixture $name)
        try {
            Assert-FrameBackPublishTree $fixture
            throw "$name accepted for release"
        } catch {
            if ($_.Exception.Message -notlike 'Unexpected release item:*') { throw }
        } finally { Remove-Item -LiteralPath $forbidden.FullName }
    }
} finally { [IO.Directory]::Delete($fixture) }
$build = Get-Content -LiteralPath $buildPath -Raw
$iss = Get-Content -LiteralPath $issPath -Raw
$verify = Get-Content -LiteralPath $verifyPath -Raw

foreach ($path in @($buildPath, $verifyPath, $MyInvocation.MyCommand.Path,
        (Join-Path $scriptDir 'Test-InstallCycle.ps1'), (Join-Path $scriptDir 'Test-InstalledTcp.ps1'))) {
    $tokens = $null
    $parseErrors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count -gt 0) { throw "PowerShell parse errors in '$path': $($parseErrors -join '; ')" }
}

$app = Split-Path $scriptDir -Parent
$version = ([xml](Get-Content -LiteralPath (Join-Path $app 'FrameBack.Desktop\FrameBack.Desktop.csproj') -Raw)).Project.PropertyGroup.Version
$web = Get-Content -LiteralPath (Join-Path $app 'web\package.json') -Raw | ConvertFrom-Json
$lock = Get-Content -LiteralPath (Join-Path $app 'web\package-lock.json') -Raw | ConvertFrom-Json -AsHashtable
$cycle = Get-Content -LiteralPath (Join-Path $scriptDir 'Test-InstallCycle.ps1') -Raw
$checks = [ordered]@{
    'README downloads match the desktop version' = (Get-Content -LiteralPath (Join-Path $repoRoot 'README.md') -Raw).Contains("releases/download/v$version/FrameBack-$version-x64-Setup.exe.sha256")
    'Release versions match the desktop manifest' = $web.version -eq $version -and $lock.version -eq $version -and $lock.packages[''].version -eq $version -and $verify.Contains("'$version'") -and $build.Contains("'$version'") -and $cycle.Contains("'$version'")
    'No prototype terminal, Lab HTML or scenario selector in publish' = $verify.Contains('模拟终端') -and $verify.Contains('(?:-Lab)?') -and $verify.Contains('模拟场景')
    'The packaged UI must include the new tools' = $verify.Contains('字节对比') -and $verify.Contains('历史会话') -and $verify.Contains('CRC-16/MODBUS')
    'Web dependencies use npm ci and the configured user npm cache' = $build.Contains('ci') -and $build.Contains('npm_config_cache')
    'Web assets are built before desktop publish' = ($build.IndexOf('run build') -lt $build.IndexOf('dotnet.Source publish'))
    'Publish targets self-contained win-x64' = $build.Contains('--runtime win-x64 --self-contained true')
    'Publish preserves discrete files and checks wwwroot assets' = $build.Contains("'FrameBack.exe'") -and $build.Contains("'wwwroot'") -and -not $build.Contains('PublishSingleFile')
    'Publish uses unique staging then version-scoped artifacts' = $build.Contains('[guid]::NewGuid()') -and $build.Contains('FrameBack-$Version') -and $verify.Contains('FrameBack-$Version')
    'WebView2 standalone package is downloaded from Microsoft, signature checked, and size checked' = $build.Contains('go.microsoft.com/fwlink/?LinkId=2124701') -and $build.Contains("'Microsoft Corporation'") -and $build.Contains('-lt 100MB')
    'Standard setup uses the signed bootstrapper' = $build.Contains('LinkId=2124703') -and $build.Contains('-gt 10MB') -and $verify.Contains('-gt 60MB')
    'No Agent folder in release' = $build.Contains('Assert-FrameBackPublishTree') -and $verify.Contains('Assert-FrameBackPublishTree') -and $iss.Contains('Excludes: "Agent,')
    'Actions uses the pinned compiler' = $build.Contains("GITHUB_ACTIONS -ne 'true'")
    'Inno Setup package is version-pinned and signature checked' = $build.Contains('innosetup-7.1.1-x64.exe') -and $build.Contains("'Pyrsys B.V.'")
    'Inno Setup extraction is silent and scoped to artifacts' = $build.Contains('/PORTABLE=1 /SILENT /CURRENTUSER') -and $build.Contains('/DIR=') -and $build.Contains('$toolDir = Join-Path $artifactRoot') -and $build.Contains('InnoSetup-7.1.1-x64')
    'Installer uses the supplied FrameBack icon' = $iss.Contains('SetupIconFile={#IconPath}')
    'Installer defaults to current-user scope' = $iss.Contains('PrivilegesRequired=lowest') -and $iss.Contains('{localappdata}')
    'Runtime install skips machines that already have WebView2' = $iss.Contains('if IsWebView2RuntimeInstalled then') -and $iss.Contains('dontcopy nocompression')
    'Runtime install runs silently' = $iss.Contains('/silent /install') -and $iss.Contains('SW_HIDE, ewWaitUntilTerminated')
    'Runtime is checked before copying the app and after installing the prerequisite' = $iss.Contains('function PrepareToInstall') -and $iss.Contains('else if not IsWebView2RuntimeInstalled then')
    'Offline builds use the local package caches' = $build.Contains('--offline') -and $build.Contains('--source') -and $build.Contains('Offline build needs cached prerequisite')
    'Application and runtime are both included in installer' = $iss.Contains('{#PublishDir}\*') -and $iss.Contains('{#RuntimePath}') -and $iss.Contains('{#RuntimeName}')
}

$failures = @($checks.GetEnumerator() | Where-Object { -not $_.Value })
foreach ($check in $checks.GetEnumerator()) { Write-Output (('{0}: {1}' -f $(if ($check.Value) { 'PASS' } else { 'FAIL' }), $check.Key)) }
if ($failures.Count -gt 0) { throw "$($failures.Count) installer static check(s) failed." }

if (!('FrameBackRuntimePayload' -as [type])) { Add-Type -Path (Join-Path $scriptDir 'RuntimePayload.cs') }
[byte[]]$sample = [byte[]]::new(4096)
[Random]::new(42).NextBytes($sample)
[byte[]]$container = [byte[]]::new(1MB + 8000)
$sample.CopyTo($container, 1MB - 37)
$reference = [IO.MemoryStream]::new($sample)
$archive = [IO.MemoryStream]::new($container)
try {
    if ([FrameBackRuntimePayload]::Verify($archive,$reference).Length -ne 64) { throw 'Missing embedded payload hash.' }
    $container[1MB + 3000] = $container[1MB + 3000] -bxor 1
    $rejected = $false
    try { [void][FrameBackRuntimePayload]::Verify($archive,$reference) }
    catch [IO.InvalidDataException] { $rejected = $true }
    if (!$rejected) { throw 'Changed payload accepted.' }
    Write-Output 'PASS: Embedded payload verification detects changes across block boundaries'
} finally { $reference.Dispose(); $archive.Dispose() }

$isccPath = Join-Path $artifactRoot 'tools\InnoSetup-7.1.1-x64\ISCC.exe'
if (-not (Test-Path -LiteralPath $isccPath)) {
    $systemIscc = Get-Command 'ISCC.exe' -ErrorAction SilentlyContinue
    if ($systemIscc) { $isccPath = $systemIscc.Source }
}
$runtimePath = Join-Path $artifactRoot 'installer-cache\MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
$iconPath = Join-Path $repoRoot 'assets\FrameBack.ico'
if ((Test-Path -LiteralPath $isccPath) -and (Test-Path -LiteralPath $runtimePath) -and (Test-Path -LiteralPath $iconPath)) {
    $scratchDir = Join-Path $artifactRoot ('installer-iss-check-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $scratchDir | Out-Null
    Set-Content -LiteralPath (Join-Path $scratchDir 'FrameBack.exe') -Value 'validation placeholder' -NoNewline
    $oldEnv = @{
        FRAMEBACK_VERSION = $env:FRAMEBACK_VERSION
        FRAMEBACK_PUBLISH_DIR = $env:FRAMEBACK_PUBLISH_DIR
        FRAMEBACK_RUNTIME_PATH = $env:FRAMEBACK_RUNTIME_PATH
        FRAMEBACK_ICON_PATH = $env:FRAMEBACK_ICON_PATH
    }
    try {
        $env:FRAMEBACK_VERSION = '0.3.1'
        $env:FRAMEBACK_PUBLISH_DIR = $scratchDir
        $env:FRAMEBACK_RUNTIME_PATH = $runtimePath
        $env:FRAMEBACK_ICON_PATH = $iconPath
        & $isccPath --output=no --quiet-progress $issPath *> $null
        if ($LASTEXITCODE -ne 0) { throw "ISCC script validation failed with exit code $LASTEXITCODE." }
        Write-Output 'PASS: ISCC compiled FrameBack.iss with output disabled'
    } finally {
        foreach ($name in $oldEnv.Keys) {
            if ($null -eq $oldEnv[$name]) { Remove-Item -LiteralPath "Env:\$name" -ErrorAction SilentlyContinue }
            else { Set-Item -LiteralPath "Env:\$name" -Value $oldEnv[$name] }
        }
        $scratch = Get-Item -LiteralPath $scratchDir
        if ($scratch.Parent.FullName -ne $artifactRoot -or $scratch.LinkType -or
            $scratch.Name -notmatch '^installer-iss-check-[a-f0-9]{32}$') { throw 'Unexpected installer scratch folder.' }
        Remove-Item -LiteralPath (Join-Path $scratch.FullName 'FrameBack.exe')
        [IO.Directory]::Delete($scratch.FullName)
    }
}

$workflow = Get-Content -LiteralPath (Join-Path $repoRoot '.github/workflows/windows.yml') -Raw
foreach ($required in 'workflow_dispatch:', 'Build-FrameBack.ps1', 'Verify-FrameBackPackage.ps1',
    'npm test', 'dotnet test', 'needs: package', "github.event_name == 'push' && github.ref_type == 'tag'",
    'sha256sum', '--verify-tag', 'gh release create') {
    if (!$workflow.Contains($required)) { throw "Missing release step: $required" }
}
Write-Output 'PASS: Release requires a version tag and verified package'
