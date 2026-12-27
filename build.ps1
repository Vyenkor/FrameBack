param([switch]$Test)
$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$pkg=Join-Path $env:USERPROFILE '.nuget/packages/microsoft.web.webview2/1.0.4078.44'
if(!(Test-Path "$pkg/lib/net462/Microsoft.Web.WebView2.Core.dll")){
    throw 'Restore Microsoft.Web.WebView2 1.0.4078.44 to the local NuGet cache first.'
}
$dest=Join-Path $PSScriptRoot 'Agent/Codex/LightComm'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$refs=@('Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll')
foreach($dll in $refs){Copy-Item "$pkg/lib/net462/$dll" $dest}
Copy-Item "$pkg/build/native/x64/WebView2Loader.dll","$pkg/LICENSE.txt","$pkg/NOTICE.txt" $dest
$csc="$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319/csc.exe"
$opts=@('/nologo','/platform:x64','/codepage:65001','/optimize+','/r:System.Web.Extensions.dll',"/lib:$dest",'/resource:src\ui.html,ui.html','src\App.cs','src\Transport.cs')
$opts+=$refs|ForEach-Object {"/r:$_"}
& $csc /target:winexe "/out:$dest/LightComm.exe" @opts
if($LASTEXITCODE){throw "Compilation failed"}
if($Test){
    Get-ChildItem Agent/Codex/tests/Test-*.ps1 | ForEach-Object { & $_.FullName }
    & $csc /codepage:65001 /nologo /platform:x64 "/lib:$dest" /r:LightComm.exe /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll "/out:$dest/Checks.exe" Agent\Codex\tests\Checks.cs
    if($LASTEXITCODE){throw "Test compilation failed"}
    try { & "$dest/Checks.exe"; if($LASTEXITCODE){throw 'Integration checks failed'} }
    finally { Remove-Item -LiteralPath "$dest/Checks.exe" }
}
Compress-Archive -Path "$dest/*" -DestinationPath 'Agent/Codex/LightComm-win-x64.zip' -Force
