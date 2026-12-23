# Windows PowerShell 5.1. Read-only unless given an explicit, matching dialog action.
# Only examine visible top-level windows of the chosen local BAS installation.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class BasDialogWindows {
    private delegate bool Visitor(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Visitor callback, IntPtr data);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder name, int length);
    public static bool OwnedBy(IntPtr window, uint pid) {
        uint actual;
        GetWindowThreadProcessId(window, out actual);
        return pid == actual && IsWindowVisible(window);
    }
    public static bool Modal(IntPtr window, uint pid) {
        IntPtr owner = GetWindow(window, 4); // GW_OWNER
        return owner != IntPtr.Zero && OwnedBy(owner,pid) && !IsWindowEnabled(owner);
    }
    public static bool BasTitle(IntPtr window) {
        var title = new StringBuilder(128);
        GetWindowText(window, title, title.Capacity);
        return title.ToString().Replace(" ","").Equals("BrowserAutomationStudio",StringComparison.OrdinalIgnoreCase);
    }
    public static List<IntPtr> Candidates(uint pid) {
        var result = new List<IntPtr>();
        EnumWindows(delegate(IntPtr window, IntPtr unused) {
            if (OwnedBy(window,pid) && IsWindowEnabled(window)) {
                if (BasTitle(window) || Modal(window,pid)) result.Add(window);
            }
            return result.Count < 8;
        }, IntPtr.Zero);
        return result;
    }
}
'@

function Normalize-Label([string]$label) {
    return ($label -replace '[&\s\u200B\u00AD]','').ToLowerInvariant()
}

function Get-DialogId($app, $handle, $lang) {
    $identity = "$($app.Id)/$($app.StartTime.Ticks)/$handle/$lang"
    $hash = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($identity))).Replace('-','').ToLowerInvariant() }
    finally { $hash.Dispose() }
}

function Find-BasPrompt($request) {
    $apps = @(Get-Process -Name BrowserAutomationStudio -ErrorAction SilentlyContinue |
        Where-Object { (!$request.pid -or $_.Id -eq $request.pid) -and $_.Path -eq $env:BAS_DIALOG_EXE })
    if ($apps.Count -gt 1) {
        # Never assign one installation's prompt to a different editor.
        if (!$request.port) { return @{state='ambiguous'} }
        $ownerIds = @(Get-NetTCPConnection -State Listen -LocalPort $request.port -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty OwningProcess -Unique)
        $apps = @($apps | Where-Object { $_.Id -in $ownerIds })
        if ($apps.Count -ne 1) { return @{state='ambiguous'} }
    }
    foreach ($app in $apps) {
        foreach ($handle in [BasDialogWindows]::Candidates($app.Id)) {
            $modal = [BasDialogWindows]::Modal($handle,$app.Id)
            $hits = @()
            $buttons = @{}
            $text = ''
            $complete = $false
            try {
                Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
                $element = [Windows.Automation.AutomationElement]::FromHandle($handle)
                if ($element.Current.ProcessId -ne $app.Id) { continue }
                $labels = [Collections.Generic.List[string]]::new()
                $labels.Add($element.Current.Name)
                $labels.Add($element.Current.HelpText)
                # Some accessibility providers expose labels and buttons as
                # panes. Never query edit values or return arbitrary window text.
                $controls = $element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
                $complete = $true
                foreach ($c in $controls) {
                    if ($c.Current.ProcessId -eq $app.Id -and
                        $c.Current.ControlType.ProgrammaticName -in @('ControlType.Text','ControlType.Button','ControlType.Pane','ControlType.Custom')) {
                        $labels.Add($c.Current.Name)
                        if ($c.Current.ControlType -eq [Windows.Automation.ControlType]::Text) {
                            $text += Normalize-Label $c.Current.Name
                        }
                        if ($c.Current.ControlType -eq [Windows.Automation.ControlType]::Button) {
                            $name = Normalize-Label $c.Current.Name
                            if ($buttons.ContainsKey($name)) { $buttons[$name] = $null }
                            else { $buttons[$name] = $c }
                        }
                    }
                    if ($labels.Count -ge 40) { $complete = $false; break }
                }
                # Qt can split a wrapped warning into adjacent text runs.
                $labels.Add([string]::Join('', $labels.ToArray()))
                foreach ($label in $labels) {
                    $s = Normalize-Label $label
                    for ($i=0; $i -lt $request.terms.Count; $i++) {
                        if ($s -eq $request.terms[$i] -or ($i -lt 2 -and $s.Contains($request.terms[$i]))) {
                            $hits += $i
                        }
                    }
                }
            } catch {
                $complete = $false
                if (!$modal -and [BasDialogWindows]::OwnedBy($handle,$app.Id)) { return @{state='unavailable'} }
                if (!$modal) { continue }
            }
            if (![BasDialogWindows]::OwnedBy($handle,$app.Id)) { continue }
            $pair = ((2 -in $hits -and 3 -in $hits) -or (4 -in $hits -and 5 -in $hits))
            if (0 -in $hits -or 1 -in $hits -or $pair -or $modal) {
                $result = @{state='candidate';pid=$app.Id;modal=$modal;hits=$hits}
                # Recognition can be partial. Invocation requires the exact warning
                # and two distinct, enabled UIA buttons from this same window.
                if (!$complete -or !$pair -or ![BasDialogWindows]::BasTitle($handle) -or !$element.Current.IsEnabled) { return $result }
                $lang = [Array]::IndexOf($request.terms,$text)
                if ($lang -notin @(0,1)) { return $result }
                $patterns = @{}
                $index = 2 + 2 * $lang
                foreach ($choice in @('restart','continue_without_restart')) {
                    $button = $buttons[$request.terms[$index]]
                    $invoke = $null
                    if (!$button -or !$button.Current.IsEnabled -or
                        !$button.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)) {
                        return $result
                    }
                    $patterns[$choice] = $invoke
                    $index++
                }
                $result.dialogId = Get-DialogId $app $handle $lang
                if (!$request.choice -or !$patterns.ContainsKey($request.choice) -or
                    $request.dialogId -cne $result.dialogId) { return $result }
                if (![BasDialogWindows]::OwnedBy($handle,$app.Id) -or !$element.Current.IsEnabled) { return $result }
                try {
                    $patterns[$request.choice].Invoke()
                    return @{state='invoked';pid=$app.Id;dialogId=$result.dialogId}
                } catch { return @{state='result_unknown'} }
            }
        }
    }
    if ($apps.Count -eq 1) { return @{state='clear';pid=$apps[0].Id} }
    return @{state='clear'}
}

while ($null -ne ($line = [Console]::ReadLine())) {
    try {
        $request = ConvertFrom-Json -InputObject $line
        $result = Find-BasPrompt $request
        [Console]::WriteLine((ConvertTo-Json -Compress -InputObject $result))
    } catch { [Console]::WriteLine('{"state":"unavailable"}') }
}
