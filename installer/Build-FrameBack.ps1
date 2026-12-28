[CmdletBinding()]
param(
    [ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version = '0.2.1', [switch]$BundleWebView2,
    [ValidateSet('Debug', 'Release')][string]$Configuration = 'Release',
    [switch]$RefreshWebView2,
    [switch]$Offline
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'PackageLayout.ps1')
$layout = Get-FrameBackPackageLayout -Version $Version -BundleWebView2:$BundleWebView2

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = (Resolve-Path (Join-Path $scriptDir '..')).Path
$artifactRoot = Join-Path $repoRoot 'artifacts'
$cacheDir = Join-Path $artifactRoot 'installer-cache'
$toolDir = Join-Path $artifactRoot 'tools\InnoSetup-7.1.1-x64'
$webDir = Join-Path $repoRoot 'web'
$desktopProject = Join-Path $repoRoot 'FrameBack.Desktop\FrameBack.Desktop.csproj'
$icon = Join-Path $repoRoot 'assets\FrameBack.ico'
$iss = Join-Path $scriptDir 'FrameBack.iss'
$publishDir = Join-Path $artifactRoot "publish\FrameBack-$Version"
$stagingDir = Join-Path $artifactRoot ('staging\FrameBack-publish-' + [guid]::NewGuid().ToString('N'))
$setupDir = Split-Path $layout.Setup -Parent
$runtimePath = $layout.Runtime
$setupPath = $layout.Setup
$isccPath = $null

function Assert-AuthenticodePublisher {
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$Publisher)
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne [System.Management.Automation.SignatureStatus]::Valid) {
        throw "Authenticode validation failed for '$Path': $($signature.Status) $($signature.StatusMessage)"
    }
    if ($null -eq $signature.SignerCertificate -or $signature.SignerCertificate.Subject -notmatch [regex]::Escape($Publisher)) {
        throw "Unexpected Authenticode publisher for '$Path': $($signature.SignerCertificate.Subject)"
    }
}

function Get-OrDownloadSignedFile {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Uri,
        [Parameter(Mandatory)][string]$Publisher,
        [switch]$Refresh
    )
    if ($Refresh -or -not (Test-Path -LiteralPath $Path)) {
        if ($Offline) { throw "Offline build needs cached prerequisite: $Path" }
        Write-Host "Downloading signed build prerequisite: $([IO.Path]::GetFileName($Path))"
        $partial = "$Path.download.exe"
        Invoke-WebRequest -Uri $Uri -OutFile $partial -MaximumRedirection 10
        Assert-AuthenticodePublisher -Path $partial -Publisher $Publisher
        Move-Item -LiteralPath $partial -Destination $Path -Force
    }
    Assert-AuthenticodePublisher -Path $Path -Publisher $Publisher
}

New-Item -ItemType Directory -Force -Path $cacheDir, $toolDir, $setupDir, (Split-Path -Parent $publishDir), $stagingDir | Out-Null
if (-not (Test-Path -LiteralPath $desktopProject)) { throw "Desktop project not found: $desktopProject" }
if (-not (Test-Path -LiteralPath $webDir)) { throw "Web project not found: $webDir" }
if (-not (Test-Path -LiteralPath $icon)) { throw "Product icon not found: $icon" }

$npm = Get-Command 'npm.cmd' -ErrorAction SilentlyContinue
if (-not $npm) { throw 'npm.cmd is required to build the bundled web client.' }
Push-Location $webDir
try {
    if ($env:npm_config_cache) { Write-Host "Using npm cache: $env:npm_config_cache" }
    $cacheMode = if ($Offline) { '--offline' } else { '--prefer-offline' }
    & $npm.Source ci $cacheMode --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed with exit code $LASTEXITCODE." }
    & $npm.Source run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed with exit code $LASTEXITCODE." }
} finally {
    Pop-Location
}

$dotnet = Get-Command 'dotnet.exe' -ErrorAction Stop
Push-Location $repoRoot
try {
    $restore = @()
    if ($Offline) {
        $nuget = if ($env:NUGET_PACKAGES) { $env:NUGET_PACKAGES } else { Join-Path $env:USERPROFILE '.nuget\packages' }
        $restore = @('--source', $nuget, '-p:NuGetAudit=false')
    }
    & $dotnet.Source publish $desktopProject --configuration $Configuration --runtime win-x64 --self-contained true -p:DebugType=None -p:DebugSymbols=false --output $stagingDir "-p:Version=$Version" @restore
    if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed with exit code $LASTEXITCODE." }
} finally {
    Pop-Location
}
$appExe = Join-Path $stagingDir 'FrameBack.exe'
if (-not (Test-Path -LiteralPath $appExe)) { throw "Publish output is missing FrameBack.exe: $appExe" }
$wwwroot = Join-Path $stagingDir 'wwwroot'
if (-not (Test-Path -LiteralPath $wwwroot -PathType Container) -or -not (Get-ChildItem -LiteralPath $wwwroot -Recurse -File | Select-Object -First 1)) {
    throw "Publish output is missing embedded web assets under wwwroot: $wwwroot"
}
Assert-FrameBackPublishTree $stagingDir
$publishRoot = [IO.Path]::GetFullPath((Join-Path $artifactRoot 'publish'))
$canonicalPublish = [IO.Path]::GetFullPath($publishDir)
if ([IO.Path]::GetDirectoryName($canonicalPublish) -ne $publishRoot) { throw "Unexpected publish destination: $canonicalPublish" }
if (Test-Path -LiteralPath $publishDir) {
    if ((Get-Item -LiteralPath $publishDir).LinkType) { throw "Publish directory may not be a link: $canonicalPublish" }
    Remove-Item -LiteralPath $canonicalPublish -Recurse -Force
}
Move-Item -LiteralPath $stagingDir -Destination $publishDir

$runtimeUri = if ($BundleWebView2) { 'https://go.microsoft.com/fwlink/?LinkId=2124701' } else { 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' }
Get-OrDownloadSignedFile -Path $runtimePath -Uri $runtimeUri -Publisher 'Microsoft Corporation' -Refresh:$RefreshWebView2
if (!$BundleWebView2 -and (Get-Item -LiteralPath $runtimePath).Length -gt 10MB) { throw 'Unexpected WebView2 bootstrapper size.' }
if ($BundleWebView2 -and (Get-Item -LiteralPath $runtimePath).Length -lt 100MB) { throw 'The WebView2 file is too small for the offline Evergreen Standalone Installer; verify the Microsoft download link and cache.' }

$isccCommand = Get-Command 'ISCC.exe' -ErrorAction SilentlyContinue
if ($isccCommand) {
    $isccPath = $isccCommand.Source
} else {
    $innoInstaller = Join-Path $cacheDir 'innosetup-7.1.1-x64.exe'
    $innoUri = 'https://github.com/jrsoftware/issrc/releases/download/is-7_1_1/innosetup-7.1.1-x64.exe'
    Get-OrDownloadSignedFile -Path $innoInstaller -Uri $innoUri -Publisher 'Pyrsys B.V.'
    $isccPath = Join-Path $toolDir 'ISCC.exe'
    if (-not (Test-Path -LiteralPath $isccPath)) {
        Write-Host 'Extracting the verified Inno Setup compiler in artifacts.'
        $arguments = '/PORTABLE=1 /SILENT /CURRENTUSER /NOICONS /NORESTART /DIR="' + $toolDir + '"'
        $process = Start-Process -FilePath $innoInstaller -ArgumentList $arguments -Wait -PassThru -WindowStyle Hidden
        if ($process.ExitCode -ne 0) { throw "Inno Setup portable extraction failed with exit code $($process.ExitCode)." }
        if (-not (Test-Path -LiteralPath $isccPath)) { throw "ISCC.exe was not extracted to '$toolDir'." }
    }
}

$compilerSignature = Get-AuthenticodeSignature -LiteralPath $isccPath
if ($compilerSignature.Status -ne [System.Management.Automation.SignatureStatus]::Valid -or $compilerSignature.SignerCertificate.Subject -notmatch 'Pyrsys B\.V\.') {
    throw "ISCC.exe signature check failed: $($compilerSignature.Status), $($compilerSignature.SignerCertificate.Subject)"
}
$env:FRAMEBACK_VERSION = $Version
$env:FRAMEBACK_PUBLISH_DIR = $publishDir
$env:FRAMEBACK_RUNTIME_PATH = $runtimePath
$env:FRAMEBACK_ICON_PATH = $icon
try {
    & $isccPath --quiet "--output-dir=$setupDir" "--output-filename=$($layout.Name)" $iss
    if ($LASTEXITCODE -ne 0) { throw "ISCC.exe failed with exit code $LASTEXITCODE." }
} finally {
    Remove-Item Env:\FRAMEBACK_VERSION, Env:\FRAMEBACK_PUBLISH_DIR, Env:\FRAMEBACK_RUNTIME_PATH, Env:\FRAMEBACK_ICON_PATH -ErrorAction SilentlyContinue
}

if (-not (Test-Path -LiteralPath $setupPath)) { throw "Installer output not found: $setupPath" }
$setupHash = (Get-FileHash -LiteralPath $setupPath -Algorithm SHA256).Hash.ToLowerInvariant()
$setupHash + '  ' + [IO.Path]::GetFileName($setupPath) | Set-Content -LiteralPath "$setupPath.sha256" -Encoding ascii
Write-Host "Created $setupPath"
