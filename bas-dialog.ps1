# Windows PowerShell 5.1. Read-only unless given an explicit, matching dialog action.
# Only examine visible top-level windows of the chosen local BAS installation.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

Add-Type -AssemblyName Accessibility
$dialogSource = @'
using Accessibility;
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static partial class BasDialogWindows {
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
    private static string Title(IntPtr window) {
        var title = new StringBuilder(128);
        GetWindowText(window, title, title.Capacity);
        return title.ToString().Replace(" ","").ToLowerInvariant();
    }
    public static bool BasTitle(IntPtr window) {
        return Title(window)=="browserautomationstudio";
    }
    public static int ResourceTitle(IntPtr window) {
        string name=Title(window);
        if (name=="\u043f\u043e\u0436\u0430\u043b\u0443\u0439\u0441\u0442\u0430\u0432\u0432\u0435\u0434\u0438\u0442\u0435\u0440\u0435\u0441\u0443\u0440\u0441\u044b") return 0;
        if (name=="pleasedefineresources" || name=="pleaseenterresources") return 1;
        return -1;
    }
    // BAS 31.3.4 uses Qt 5.6. UIA can expose an empty descendant list.
    // MSAA exposes the dialog button group even when UIA cannot see it.
    [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint id, ref Guid iid,
        [MarshalAs(UnmanagedType.Interface)] out IAccessible acc);
    [DllImport("oleacc.dll")] static extern int AccessibleChildren(IAccessible parent,int start,int length,
        [MarshalAs(UnmanagedType.LPArray, SizeParamIndex=2),Out] object[] children,out int count);
    static IEnumerable<IAccessible> Children(IAccessible parent,int max=64) {
        int length=parent.accChildCount,count;
        if(length<=0 || length>max) yield break;
        var children=new object[length];
        if(AccessibleChildren(parent,0,length,children,out count)<0) yield break;
        for(int i=0;i<count;i++) if(children[i] is IAccessible) yield return (IAccessible)children[i];
    }
    public static bool AnswerResources(IntPtr window,uint pid,bool accept) {
        if(ResourceTitle(window)<0) return false;
        IAccessible root=Root(window,18),ok=null,cancel=null;
        if(root==null) return false;
        foreach(var frame in Children(root)) {
            if ((int)frame.get_accRole(0)!=10 || frame.accChildCount!=1) continue;
            foreach(var group in Children(frame)) {
                if ((int)group.get_accRole(0)!=20 || group.accChildCount!=2) continue;
                if(ok!=null || cancel!=null) return false;
                foreach(var button in Children(group)) {
                    if ((int)button.get_accRole(0)!=43) continue;
                    string label=button.get_accName(0);
                    if (label=="OK Enter" || label=="OK") {
                        if(ok!=null || ((int)button.get_accState(0)&0x8001)!=0) return false;
                        ok=button;
                    }
                    if (label=="Cancel" && Available(button)) cancel=button;
                }
                if (cancel==null || ok==null) return false;
            }
        }
        var selected=accept?ok:cancel;
        if(!Available(selected) || !OwnedBy(window,pid) || !IsWindowEnabled(window) || ResourceTitle(window)<0) return false;
        selected.accDoDefaultAction(0);
        return true;
    }
    public static List<IntPtr> Candidates(uint pid) {
        var result = new List<IntPtr>();
        EnumWindows(delegate(IntPtr window, IntPtr unused) {
            if (OwnedBy(window,pid) && IsWindowEnabled(window)) {
                if (BasTitle(window) || ResourceTitle(window)>=0 || Modal(window,pid)) result.Add(window);
            }
            return result.Count < 8;
        }, IntPtr.Zero);
        return result;
    }
}
'@
$studioSource=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'studio-windows.cs') -Raw -Encoding utf8
Add-Type -ReferencedAssemblies 'Accessibility' -TypeDefinition ($dialogSource + [Environment]::NewLine + $studioSource)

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
            $language = [BasDialogWindows]::ResourceTitle($handle)
            if ($language -ge 0) {
                $file=[BasDialogWindows]::ProjectFile($app.Id)
                $id = Get-DialogId $app $handle ('resource/'+$language+'/'+$file)
                if ($request.readForm -and $request.controlId -ceq $id) {
                    $form=[BasDialogWindows]::ReadForm($handle,$app.Id)
                    if ($form) { return @{state='form';pid=$app.Id;controlId=$id;form=$form} }
                    return @{state='unrecognized_form'}
                }
                $answer=$request.studioAction
                if ($answer -in @('confirm_resources','cancel_resources') -and $request.targetPid -eq $app.Id -and
                    $request.controlId -ceq $id -and [string]$request.projectName -ceq [string]$file) {
                    try {
                        if ([BasDialogWindows]::AnswerResources($handle,$app.Id,($answer -eq 'confirm_resources'))) {
                            return @{state='invoked';controlId=$id}
                        }
                    } catch { return @{state='result_unknown'} }
                }
                return @{state='resource_input';pid=$app.Id;resourceId=$id;projectName=$file}
            }
            if ($modal -and [BasDialogWindows]::ReportTitle($handle)) {
                $summary=[BasDialogWindows]::Report($handle,$app.Id,$false)
                if ($null -ne $summary) {
                    $file=[BasDialogWindows]::ProjectFile($app.Id)
                    $id=Get-DialogId $app $handle ('report/'+$file)
                    if ($request.studioAction -eq 'dismiss_report' -and $request.targetPid -eq $app.Id -and
                        $request.controlId -ceq $id -and [string]$request.projectName -ceq [string]$file) {
                        try {
                            if ($null -ne [BasDialogWindows]::Report($handle,$app.Id,$true)) {
                                return @{state='invoked';controlId=$id}
                            }
                        } catch { return @{state='result_unknown'} }
                    }
                    return @{state='run_report';pid=$app.Id;controlId=$id;projectName=$file;successes=$summary[0];failures=$summary[1]}
                }
            }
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
    if ($apps.Count -eq 1 -and $request.recordFile -and $apps[0].Id -eq $request.recordPid) {
        $app=$apps[0]
        $handle=[BasDialogWindows]::ProjectWindow($app.Id,$true)
        $record=[BasDialogWindows]::ReadRecordFile($handle,$app.Id,$request.recordFile)
        if ($record) {
            $id=Get-DialogId $app $handle ('record-save/'+$request.recordFile)
            if ($request.recordSaveId) {
                if ($record.Modified -and $request.recordSaveId -ceq $id) {
                    try {
                        if ([BasDialogWindows]::InvokeRecordSave($handle,$app.Id,$request.recordFile)) {
                            return @{state='invoked';pid=$app.Id;controlId=$id}
                        }
                    } catch {return @{state='result_unknown'}}
                }
                return @{state='not_started'}
            }
            return @{state='clear';pid=$app.Id;recordModified=$record.Modified;controlId=$id}
        }
    }
    if ($apps.Count -eq 1 -and $request.studio) {
        $app=$apps[0]
        $handle=[BasDialogWindows]::ProjectWindow($app.Id,$false)
        $bar=[BasDialogWindows]::ReadToolbar($handle,$app.Id)
        if ($bar) {
            $id=Get-DialogId $app $handle ('toolbar/'+$bar.Action+'/'+$bar.Name+'/'+$bar.ProjectPath+'/'+$bar.CanRecord)
            $allowed=$request.studioAction -ceq $bar.Action -or ($request.studioAction -ceq 'record' -and $bar.CanRecord)
            if ($request.targetPid -eq $app.Id -and $allowed -and
                $request.controlId -ceq $id -and $request.projectName -ceq $bar.Name) {
                try {
                    if ([BasDialogWindows]::InvokeToolbar($handle,$app.Id,$bar.Name,$request.studioAction,$bar.ProjectPath)) {
                        return @{state='invoked';controlId=$id}
                    }
                } catch { return @{state='result_unknown'} }
            }
            return @{state='toolbar';pid=$app.Id;controlId=$id;projectName=$bar.Name;action=$bar.Action;canRecord=$bar.CanRecord;projectPath=$bar.ProjectPath}
        }
        $titleHandle=[BasDialogWindows]::ProjectWindow($app.Id,$true)
        if ($titleHandle -ne [IntPtr]::Zero) {
            return @{state='clear';pid=$app.Id;recordName=[BasDialogWindows]::RecordTitle($titleHandle);recordModified=[BasDialogWindows]::TitleModified($titleHandle)}
        }
    }
    if ($apps.Count -eq 1) { return @{state='clear';pid=$apps[0].Id} }
    return @{state='clear'}
}

while ($null -ne ($line = [Console]::ReadLine())) {
    try {
        $request = ConvertFrom-Json -InputObject $line
        $result = Find-BasPrompt $request
        [Console]::WriteLine((ConvertTo-Json -Depth 6 -Compress -InputObject $result))
    } catch { [Console]::WriteLine('{"state":"unavailable"}') }
}
