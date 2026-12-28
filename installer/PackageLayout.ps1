function Get-FrameBackPackageLayout {
    param([string]$Version, [switch]$BundleWebView2)
    $root = Split-Path $PSScriptRoot -Parent
    $variant = if ($BundleWebView2) { '-Offline' } else { '' }
    $runtime = if ($BundleWebView2) { 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe' } else { 'MicrosoftEdgeWebview2Setup.exe' }
    $name = "FrameBack-$Version-x64$variant-Setup"
    [pscustomobject]@{
        Name = $name
        Setup = Join-Path $root "release\$name.exe"
        Runtime = Join-Path $root "artifacts\installer-cache\$runtime"
        Metadata = Join-Path $root "artifacts\package$variant.json"
    }
}

function Assert-FrameBackPublishTree {
    param([string]$Directory)
    foreach ($item in Get-ChildItem -LiteralPath $Directory -Recurse -Force) {
        if ($item.LinkType -or $item.Name -match '^(Agent|AGENTS\.md|node_modules|\.git|tests?|artifacts|installer|web)$|FrameBack(?:-Lab)?\.html|UiHarness|SerialPeer|\.Tests\.|playwright|\.(ps1|cs|ts|vue|map|pdb)$') {
            throw "Unexpected release item: $($item.FullName)"
        }
    }
}
