[CmdletBinding()]
param([ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version = '0.3.1', [switch]$BundleWebView2)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'PackageLayout.ps1')
$layout = Get-FrameBackPackageLayout -Version $Version -BundleWebView2:$BundleWebView2
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = (Resolve-Path (Join-Path $scriptDir '..')).Path
$artifactRoot = Join-Path $repoRoot 'artifacts'
$setupPath = $layout.Setup
$appPath = Join-Path $artifactRoot "publish\FrameBack-$Version\FrameBack.exe"
$runtimePath = $layout.Runtime

foreach ($path in @($setupPath, $appPath, $runtimePath)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Required package file is missing: $path" }
}

$publishDir = Split-Path -Parent $appPath
$executable = [IO.File]::ReadAllBytes($appPath)
if ($executable.Length -lt 1024 -or [BitConverter]::ToUInt16($executable, 0) -ne 0x5A4D) {
    throw 'FrameBack.exe is not a Windows executable.'
}
$offset = [BitConverter]::ToInt32($executable, 0x3C)
if ([BitConverter]::ToUInt32($executable, $offset) -ne 0x4550 -or [BitConverter]::ToUInt16($executable, $offset + 4) -ne 0x8664) {
    throw 'FrameBack.exe must target x64.'
}
if ((Get-Item -LiteralPath $appPath).VersionInfo.FileVersion -ne "$Version.0") { throw 'Unexpected FrameBack version.' }
if ((Get-Item -LiteralPath $setupPath).Length -le (Get-Item -LiteralPath $runtimePath).Length) {
    throw 'Installer is smaller than its WebView2 prerequisite.'
}
foreach ($name in 'FrameBack.dll','FrameBack.Bridge.dll','FrameBack.Transport.dll','FrameBack.Protocol.dll',
        'hostfxr.dll','coreclr.dll','System.IO.Ports.dll','System.Windows.Forms.dll','WebView2Loader.dll',
        'Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','wwwroot\index.html') {
    if (-not (Test-Path -LiteralPath (Join-Path $publishDir $name) -PathType Leaf)) { throw "Missing $name" }
}
$config = Get-Content -LiteralPath (Join-Path $publishDir 'FrameBack.runtimeconfig.json') -Raw | ConvertFrom-Json
if ($config.runtimeOptions.tfm -ne 'net10.0' -or $config.runtimeOptions.includedFrameworks.name -notcontains 'Microsoft.WindowsDesktop.App') {
    throw 'Expected a self-contained .NET 10 desktop application.'
}
Assert-FrameBackPublishTree $publishDir
if (!$BundleWebView2 -and (Get-Item $setupPath).Length -gt 60MB) { throw 'Standard setup exceeds 60 MiB.' }
$files = Get-ChildItem -LiteralPath $publishDir -File -Recurse
if ($files.Name -match 'FrameBack(?:-Lab)?\.html|UiHarness|SerialPeer|\.Tests\.|playwright') { throw 'Test files found in release.' }
$html = Get-Content -LiteralPath (Join-Path $publishDir 'wwwroot\index.html') -Raw
$assets = [regex]::Matches($html, '(?:href|src)="\./(assets/[^"]+)"')
if ($assets.Count -lt 2) { throw 'Expected bundled JavaScript and CSS.' }
$webCode = ''
foreach ($asset in $assets) {
    $file = Join-Path $publishDir ('wwwroot/' + $asset.Groups[1].Value)
    $source = Get-Content -LiteralPath $file -Raw -Encoding UTF8
    if ($file.EndsWith('.js')) { $webCode += $source }
    if ($source -match '模拟终端|未模拟此命令|模拟场景|模拟模式|模拟回显|模拟回复|仅模拟收发|原型设置|交互原型|id:"scene"') {
        throw "Prototype-only content in $file"
    }
}
foreach ($feature in '新建标签页','历史会话','PowerShell','CMD','工作目录','清除筛选','双击还原','字节对比','撤销','定时发送','发送格式','报文显示格式','TCP 主站','TCP 从站','ModbusCRC16','创建会话时自动连接','CRC-16/MODBUS') {
    if (!$webCode.Contains($feature)) { throw "Missing product feature $feature" }
}
$hash = (Get-FileHash -LiteralPath $setupPath -Algorithm SHA256).Hash.ToLowerInvariant()
$manifest = (Get-Content -LiteralPath "$setupPath.sha256" -Raw -Encoding ascii).Trim()
if ($manifest -cne ($hash + '  ' + [IO.Path]::GetFileName($setupPath))) { throw 'Installer SHA-256 mismatch.' }
$runtimeSignature = Get-AuthenticodeSignature -LiteralPath $runtimePath
if ($runtimeSignature.Status -ne [System.Management.Automation.SignatureStatus]::Valid -or
    $runtimeSignature.SignerCertificate.Subject -notmatch 'Microsoft Corporation') {
    throw "WebView2 installer Authenticode validation failed: $($runtimeSignature.Status), $($runtimeSignature.SignerCertificate.Subject)"
}

if (!('FrameBackRuntimePayload' -as [type])) { Add-Type -Path (Join-Path $scriptDir 'RuntimePayload.cs') }
$installer = [IO.File]::OpenRead($setupPath)
try {
    $runtime = [IO.File]::OpenRead($runtimePath)
    try { $runtimeHash = [FrameBackRuntimePayload]::Verify($installer, $runtime) }
    finally { $runtime.Dispose() }
} finally { $installer.Dispose() }
$summary = [pscustomobject]@{
    Version = $Version
    Architecture = 'win-x64'
    Setup = $setupPath
    SetupBytes = (Get-Item -LiteralPath $setupPath).Length
    Application = $appPath
    ApplicationBytes = (Get-Item -LiteralPath $appPath).Length
    Runtime = $config.runtimeOptions.includedFrameworks[0].version
    SHA256 = $hash
    SetupSignature = (Get-AuthenticodeSignature -LiteralPath $setupPath).Status.ToString()
    ApplicationSignature = (Get-AuthenticodeSignature -LiteralPath $appPath).Status.ToString()
    BundledWebView2 = [bool]$BundleWebView2
    WebView2Installer = $runtimePath
    WebView2Publisher = $runtimeSignature.SignerCertificate.Subject
    WebView2Signature = $runtimeSignature.Status.ToString()
    EmbeddedWebView2SHA256 = $runtimeHash
}
$summary | ConvertTo-Json | Set-Content -LiteralPath $layout.Metadata -Encoding utf8NoBOM
$summary | Format-List
