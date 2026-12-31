[CmdletBinding()]
param([ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version = '0.3.1', [switch]$BundleWebView2, [switch]$Isolated)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'PackageLayout.ps1')
$layout = Get-FrameBackPackageLayout -Version $Version -BundleWebView2:$BundleWebView2

$artifacts = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\artifacts')).Path
$setup = $layout.Setup
$publish = Join-Path $artifacts "publish\FrameBack-$Version"
$runDir = Join-Path $artifacts ('verification\install-' + [guid]::NewGuid().ToString('N'))
$destination = Join-Path $runDir 'FrameBack'
$regKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{C4289E90-6491-4EA7-B424-EB54394AA582}_is1'
$startLink = Join-Path ([Environment]::GetFolderPath('Programs')) 'FrameBack.lnk'
$desktopLink = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'FrameBack.lnk'
$existing = @("HKCU:\$regKey", "HKLM:\$regKey", $destination, $startLink, $desktopLink, "$env:LOCALAPPDATA\Programs\FrameBack")
if ($Isolated) {
    $testId = [guid]::NewGuid().ToString('B')
    $testKey = "Software\Microsoft\Windows\CurrentVersion\Uninstall\$($testId)_is1"
    $existing = @("HKCU:\$testKey", "HKLM:\$testKey", $destination)
}
foreach ($candidate in $existing) {
    if (Test-Path -LiteralPath $candidate) { throw "Existing installation or link found: $candidate" }
}
# Only the isolated variant may run alongside an existing installation.
foreach ($process in Get-Process -Name FrameBack -ErrorAction SilentlyContinue) {
    if (!$Isolated -or !$process.Path -or $process.Path.StartsWith($destination + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Cannot isolate the installation test from a running FrameBack process.'
    }
}

# Do not change the operating system's WebView2 runtime in this smoke test.
$runtime = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
$runtimeVersion = @("HKLM:\SOFTWARE\WOW6432Node\$runtime", "HKLM:\SOFTWARE\$runtime", "HKCU:\SOFTWARE\$runtime") |
    ForEach-Object { Get-ItemPropertyValue -LiteralPath $_ -Name 'pv' -ErrorAction SilentlyContinue } |
    Where-Object { $_ -and $_ -ne '0.0.0.0' } | Select-Object -First 1
if (!$runtimeVersion) { throw 'This test requires WebView2 to be installed already.' }

& (Join-Path $PSScriptRoot 'Verify-FrameBackPackage.ps1') -Version $Version -BundleWebView2:$BundleWebView2 | Out-Null
if (!('FrameBackWindowProbe' -as [type])) { Add-Type -Path (Join-Path $PSScriptRoot 'WindowProbe.cs') }
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
New-Item -ItemType Directory -Path $runDir | Out-Null
$resultName = 'verification\install-cycle.json'
if ($Isolated) {
    # Use a separate identity and omit shortcuts. Keep the exact release payload.
    $compiler = Join-Path $artifacts 'tools\InnoSetup-7.1.1-x64\ISCC.exe'
    $signature = Get-AuthenticodeSignature -LiteralPath $compiler
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Pyrsys B\.V\.') { throw 'Unverified ISCC' }
    $script = Join-Path $runDir 'isolated.iss'
    $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'FrameBack.iss') -Raw
    $source = $source.Replace('AppId={{C4289E90-6491-4EA7-B424-EB54394AA582}', "AppId={$testId")
    if (!$source.Contains("AppId={$testId")) { throw 'Isolated identity missing' }
    $source = $source -replace '(?ms)^\[Icons\].*?^\[Run\]', '[Run]'
    $source = $source -replace '(?m)^DefaultDirName=.*$', "DefaultDirName=$destination"
    Set-Content -LiteralPath $script -Value $source -Encoding utf8BOM
    $icon = Join-Path $PSScriptRoot '..\assets\FrameBack.ico'
    & $compiler --quiet "--output-dir=$runDir" --output-filename=isolated "/DAppVersion=$Version" "/DPublishDir=$publish" "/DRuntimePath=$($layout.Runtime)" "/DIconPath=$icon" $script
    if ($LASTEXITCODE) { throw "Isolated compile failed: $LASTEXITCODE" }
    $setup = Join-Path $runDir 'isolated.exe'
    $resultName = 'verification\isolated-cycle.json'
}
$exe = Join-Path $destination 'FrameBack.exe'
$uninstall = Join-Path $destination 'unins000.exe'
$setupLog = Join-Path $runDir 'install.log'
$removeLog = Join-Path $runDir 'uninstall.log'
$flags = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NOCLOSEAPPLICATIONS /NORESTARTAPPLICATIONS'
$checked = 0

try {
    $options = "$flags /SP- /CURRENTUSER /NOICONS /TASKS="""" /DIR=""$destination"" /LOG=""$setupLog"""
    $process = Start-Process -FilePath $setup -WindowStyle Hidden -Wait -PassThru -ArgumentList $options
    if ($process.ExitCode -ne 0) { throw "Setup exit $($process.ExitCode). See $setupLog" }
    if (!(Test-Path -LiteralPath $exe) -or !(Test-Path -LiteralPath $uninstall)) { throw "Incomplete installation: $destination" }
    if (!(Select-String -LiteralPath $setupLog -SimpleMatch 'WebView2 detected. Skipping runtime installer.' -Quiet)) {
        throw "WebView2 detection not confirmed in $setupLog"
    }
    foreach ($file in Get-ChildItem -LiteralPath $publish -Recurse -File) {
        if ($file.Extension -eq '.pdb' -or $file.Name -like 'Microsoft.Web.WebView2.*.xml') { continue }
        $copy = Join-Path $destination ([IO.Path]::GetRelativePath($publish, $file.FullName))
        if ((Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
            throw "Installed file differs: $copy"
        }
        $checked++
    }
    Assert-FrameBackPublishTree $destination
    Write-Output "Installed files match: $checked"
    $probe = [Action[IntPtr]]{
        param([IntPtr]$handle)
        & (Join-Path $PSScriptRoot 'Test-InstalledTcp.ps1') -Handle $handle -Evidence (Join-Path $artifacts 'verification')
    }
    $oldArgs = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
    $oldProfile = $env:WEBVIEW2_USER_DATA_FOLDER
    try {
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "$oldArgs --force-renderer-accessibility"
        $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $runDir 'TestProfile'
        $launch = [FrameBackWindowProbe]::Run($exe,$probe)
    } finally {
        [Environment]::SetEnvironmentVariable('WEBVIEW2_USER_DATA_FOLDER',$oldProfile)
        [Environment]::SetEnvironmentVariable('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS',$oldArgs)
    }
    Write-Output $launch
    Write-Output 'Installed TCP: two manual requests and one CRC timer verified. Both local terminals returned the computed results.'
} finally {
    # Run only the uninstaller created in this unique, previously absent test path.
    if (Test-Path -LiteralPath $uninstall) {
        $process = Start-Process -FilePath $uninstall -WindowStyle Hidden -Wait -PassThru -ArgumentList "$flags /LOG=""$removeLog"""
        if ($process.ExitCode -ne 0) { throw "Uninstall exit $($process.ExitCode). See $removeLog" }
    }
}
foreach ($candidate in $existing) {
    if (Test-Path -LiteralPath $candidate) { throw "Unexpected remaining installation item: $candidate" }
}
[ordered]@{
    setup = [IO.Path]::GetFileName($setup)
    sha256 = (Get-FileHash -LiteralPath $setup).Hash
    runtime = $runtimeVersion
    windows = [Environment]::OSVersion.VersionString
    matchingFiles = $checked
    launch = $launch
    installedTCP = 'Passed'
    installedTimerCRC = 'Passed'
    installedTerminals = 'Passed'
    uninstall = 'Passed'
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $artifacts $resultName) -Encoding utf8NoBOM
Write-Output 'Silent install, installed launch and uninstall passed.'
