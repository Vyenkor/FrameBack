using namespace System.Windows.Automation

[CmdletBinding()]
param(
    [Parameter(Mandatory)][IntPtr]$Handle,
    [Parameter(Mandatory)][string]$Evidence
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = [AutomationElement]::FromHandle($Handle)

# Every lookup is confined to the specific window created by WindowProbe.
function Find-FrameBackControl {
    param([string]$Id, [switch]$ByName, [switch]$Enabled)
    $property = if ($ByName) { [AutomationElement]::NameProperty } else { [AutomationElement]::AutomationIdProperty }
    $condition = [PropertyCondition]::new($property,$Id)
    $watch = [Diagnostics.Stopwatch]::StartNew()
    do {
        $element = $root.FindFirst([TreeScope]::Descendants,$condition)
        if ($element -and (!$Enabled -or $element.Current.IsEnabled)) { return $element }
        Start-Sleep -Milliseconds 50
    } while ($watch.Elapsed.TotalSeconds -lt 6)
    throw "Installed UI control unavailable: $Id"
}

function Invoke-FrameBackControl {
    param([string]$Id, [switch]$ByName)
    $button = Find-FrameBackControl $Id -Enabled -ByName:$ByName
    $button.GetCurrentPattern([InvokePattern]::Pattern).Invoke()
}

function Set-FrameBackValue([string]$Id, [string]$Text) {
    $inputField = Find-FrameBackControl $Id -Enabled
    $value = $inputField.GetCurrentPattern([ValuePattern]::Pattern)
    $value.SetValue($Text)
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while ($value.Current.Value -cne $Text) {
        if ($watch.Elapsed.TotalSeconds -gt 3) { throw "Incorrect text in $Id" }
        Start-Sleep -Milliseconds 40
    }
}

function Get-FrameBackRecords([string]$Id = 'records') {
    $records = Find-FrameBackControl $Id
    $items = $records.FindAll([TreeScope]::Descendants, [Condition]::TrueCondition)
    foreach ($item in $items) {
        $name = $item.Current.Name
        if ($name) { $name }
    }
}

$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
$client = $null
try {
    $port = $listener.LocalEndpoint.Port
    $accept = $listener.AcceptTcpClientAsync()
    [void](Find-FrameBackControl 'newTab')
    foreach ($name in 'TCP','RTU','PowerShell','CMD') {
        [void](Find-FrameBackControl $name -ByName -Enabled)
    }
    if ($root.FindFirst([TreeScope]::Descendants,[PropertyCondition]::new([AutomationElement]::AutomationIdProperty,'scene'))) {
        throw 'Found a scenario selector in the installed application.'
    }
    Invoke-FrameBackControl 'TCP' -ByName
    Set-FrameBackValue 'new-ip' '127.0.0.1'
    Set-FrameBackValue 'new-port' ([string]$port)
    Invoke-FrameBackControl 'confirm'
    [void](Find-FrameBackControl "127.0.0.1:$port" -ByName)
    foreach ($field in 'ip','port') {
        $value = (Find-FrameBackControl $field).GetCurrentPattern([ValuePattern]::Pattern).Current.Value
        $expected = if ($field -eq 'ip') { '127.0.0.1' } else { [string]$port }
        if ($value -cne $expected) { throw 'Unexpected connection target.' }
    }
    [void](Find-FrameBackControl 'transactions')
    $frames = (Find-FrameBackControl 'frames' -Enabled).GetCurrentPattern([TogglePattern]::Pattern)
    if ($frames.Current.ToggleState -ne [ToggleState]::Off) { throw 'Expected transaction view at startup' }
    $frames.Toggle()
    if (@(Get-FrameBackRecords | Where-Object { $_ -ne '点击下方发送第一条报文' }).Count) { throw 'New session contains previous records.' }
    Invoke-FrameBackControl 'connect'
    if (!$accept.Wait(5000)) { throw 'The local TCP peer received no connection.' }
    $client = $accept.Result
    $stream = $client.GetStream()
    $stream.ReadTimeout = 3500
    $stream.WriteTimeout = 3500
    [void](Find-FrameBackControl '断开' -ByName)
    Set-FrameBackValue 'raw' '00 00 a57e 00ff'
    $trace = [Collections.Generic.List[object]]::new()
    $expectedPayloads = [Collections.Generic.List[string]]::new()
    foreach ($response in '00 A4 FF 5A','00 56 32 01','01 03 04 00 0C 00 01 FB F0') {
        $expected = '00 00 A5 7E 00 FF'
        if ($response.StartsWith('01 ')) {
            Set-FrameBackValue 'raw' '01 03 00 00 00 02'
            $shield = (Find-FrameBackControl 'crc' -Enabled).GetCurrentPattern([TogglePattern]::Pattern)
            if ($shield.Current.ToggleState -ne [ToggleState]::Off) { throw 'CRC must default to off' }
            $shield.Toggle()
            $expected = '01 03 00 00 00 02 C4 0B'
            [void](Find-FrameBackControl 'send' -Enabled)
            Invoke-FrameBackControl 'timer'
            Set-FrameBackValue 'interval' '500'
            Set-FrameBackValue 'times' '1'
            Invoke-FrameBackControl 'start'
        } else {
            Invoke-FrameBackControl 'send'
        }
        $data = [byte[]]::new($expected.Split(' ').Length)
        $offset = 0
        while ($offset -lt $data.Length) {
            $n = $stream.Read($data,$offset,$data.Length-$offset)
            if (!$n) { throw 'TCP closed before receipt of all bytes.' }
            $offset += $n
        }
        $received = [BitConverter]::ToString($data).Replace('-',' ')
        if ($received -cne $expected) { throw "Incorrect installed TX: $received" }
        $trace.Add([ordered]@{time=(Get-Date).ToString('O'); direction='RX'; hex=$received})
        $payload = [Convert]::FromHexString($response.Replace(' ',''))
        $stream.Write($payload,0,$payload.Length)
        $trace.Add([ordered]@{time=(Get-Date).ToString('O'); direction='TX'; hex=$response})
        # Highlighted Modbus fields expose a separate text node for each byte.
        $watch = [Diagnostics.Stopwatch]::StartNew()
        do {
            $lines = @(Get-FrameBackRecords)
            $hex = @()
            foreach ($line in $lines) {
                if ($line -in '发送（TX）','接收（RX）') { $hex += '' }
                elseif ($hex.Count -and $line.Trim() -cmatch '^[0-9A-F]{2}( [0-9A-F]{2})*$') {
                    $hex[-1] = ($hex[-1] + ' ' + $line.Trim()).Trim()
                }
            }
            if ($hex.Count -eq ($expectedPayloads.Count + 2) -and $hex[-1] -ceq $response) { break }
            if ($watch.Elapsed.TotalSeconds -gt 6) { throw "Unexpected installed UI: $($lines -join ', ')" }
            Start-Sleep -Milliseconds 60
        } while ($true)
        $expectedPayloads.Add($received)
        $expectedPayloads.Add($response)
        Start-Sleep -Milliseconds 160
        if ($client.Available) { throw 'Unexpected extra TCP data after one user action.' }
    }
    $lines = @(Get-FrameBackRecords)
    if (($hex -join '|') -cne ($expectedPayloads -join '|')) { throw "Installed application log mismatch: $($lines -join ', ')" }
    $directions = @($lines | Where-Object { $_ -in '发送（TX）','接收（RX）' })
    if (($directions -join ',') -cne '发送（TX）,接收（RX）,发送（TX）,接收（RX）,发送（TX）,接收（RX）') { throw 'Unexpected TX/RX order.' }
    $times = @($lines | Where-Object { $_ -match '^\d{2}:\d{2}:\d{2}\.\d{3}$' })
    if ($times.Count -ne 6) { throw 'Expected six millisecond timestamps.' }
    [ordered]@{
        application = 'FrameBack.exe'
        endpoint = "127.0.0.1:$port"
        peer = $trace
        installedUi = $lines
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Evidence 'installed-tcp.json') -Encoding utf8NoBOM

    $shells = [ordered]@{}
    foreach ($name in 'PowerShell','CMD') {
        Invoke-FrameBackControl 'newTab'
        Invoke-FrameBackControl $name -ByName
        $directory = (Find-FrameBackControl 'new-cwd').GetCurrentPattern([ValuePattern]::Pattern)
        $watch = [Diagnostics.Stopwatch]::StartNew()
        while (!$directory.Current.Value) {
            if ($watch.Elapsed.TotalSeconds -gt 6) { throw "$name missing initial directory" }
            Start-Sleep -Milliseconds 40
        }
        $cwd = $directory.Current.Value
        if (!(Test-Path -LiteralPath (Join-Path $cwd 'FrameBack.exe') -PathType Leaf)) { throw 'Check installed working directory' }
        Invoke-FrameBackControl 'confirm'
        $command = if ($name -eq 'PowerShell') { '103 * 47' } else { 'set /a 106*43' }
        $answer = if ($name -eq 'PowerShell') { '4841' } else { '4558' }
        Set-FrameBackValue 'command' $command
        Invoke-FrameBackControl '提交命令' -ByName
        $watch.Restart()
        do {
            $output = (Get-FrameBackRecords 'console') -join ' '
            if ($output.Contains($answer)) { break }
            if ($watch.Elapsed.TotalSeconds -gt 8) { throw "$name output did not contain $answer, received $output" }
            Start-Sleep -Milliseconds 80
        } while ($true)
        $shells[$name] = [ordered]@{command=$command; result=$answer; output=$output; defaultDirectoryMatches=$true}
    }
    $shells | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Evidence 'installed-terminals.json') -Encoding utf8NoBOM
} finally {
    if ($client) { $client.Dispose() }
    $listener.Stop()
}
