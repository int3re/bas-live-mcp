# Windows PowerShell 5.1. No command strings or desktop names from MCP clients.
param(
    [Parameter(Mandatory=$true)]
    [ValidateSet('record','studio','run','runtime','demo','dialog','fields','check')]
    [string]$Kind,
    [Parameter(Mandatory=$true)][Guid]$SessionId,
    [int]$StudioPid=0
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
    Add-Type -Path (Join-Path $PSScriptRoot 'background-desktop.cs')
    if ($Kind -eq 'check') {
        if ($StudioPid -le 0 -or ![BasBackground]::CheckStudio($SessionId,$StudioPid)) { exit 1 }
        exit 0
    }
    $reader = $Kind -in @('dialog','fields')
    $cwd = $PWD.Path
    $owner = 0
    if ($reader) {
        $exe = Join-Path $PSHOME 'powershell.exe'
        $file = if ($Kind -eq 'dialog') { 'bas-dialog.ps1' } else { 'test\record-fields.ps1' }
        $argLine = '-NoLogo -NoProfile -NonInteractive -File "' + (Join-Path $PSScriptRoot $file) + '"'
        if ($Kind -eq 'fields') {
            if ($StudioPid -le 0) { throw 'Expected a test Studio PID' }
            $argLine += ' ' + $StudioPid
        }
    } elseif ($Kind -in @('record','studio','run')) {
        $exe = Join-Path $env:BAS_STUDIO_ROOT 'BrowserAutomationStudio.exe'
        if ($env:BAS_MCP_TEST_OWNER) { $owner = [uint32]$env:BAS_MCP_TEST_OWNER }
        $env:BAS_MCP_TEST_OWNER = $null
        $argLine = '--notasksingleinstance'
        if ($Kind -eq 'record') { $argLine = '--autostart-record ' + $argLine }
    } else {
        $name = 'FastExecuteScript.exe'
        if ($Kind -eq 'demo') {
            $folder = Split-Path -Leaf $cwd
            if ($folder -cnotmatch '^McpLab[0-9a-f]{8}$') { throw 'Unexpected fixture directory' }
            $name = $folder + '.exe'
        }
        $exe = Join-Path $cwd $name
        $argLine = '--silent'
    }
    $code = [BasBackground]::Run($SessionId.ToString('D'),$exe,$argLine,$cwd,$reader,$owner)
    exit $code
} catch {
    [Console]::Error.WriteLine('BAS private desktop unavailable.')
    exit 125
}
