# Windows-only smoke test. Read roles and fixture label matches, never field values.
param([int]$StudioPid)
$ErrorActionPreference = 'Stop'
$app = Get-Process -Id $StudioPid
if ($app.Path -ne (Join-Path $env:BAS_RUNTIME BrowserAutomationStudio.exe)) { exit 1 }
Add-Type -AssemblyName Accessibility
Add-Type -ReferencedAssemblies 'Accessibility' -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Accessibility;

public static class RecordFields {
    delegate bool VisitWindow(IntPtr handle,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(VisitWindow visit,IntPtr data);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle,out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd,System.Text.StringBuilder text,int length);
    // Qt's main handle can still point at Studio behind the modal form.
    public static IntPtr Form(uint pid) {
        var found=new System.Collections.Generic.List<IntPtr>();
        EnumWindows(delegate(IntPtr handle,IntPtr data){
            uint owner;
            GetWindowThreadProcessId(handle,out owner);
            if(owner!=pid || !IsWindowVisible(handle))return true;
            var text=new System.Text.StringBuilder(128);
            GetWindowText(handle,text,text.Capacity);
            var title=text.ToString().Replace(" ","").ToLowerInvariant();
            if(title=="\u043f\u043e\u0436\u0430\u043b\u0443\u0439\u0441\u0442\u0430\u0432\u0432\u0435\u0434\u0438\u0442\u0435\u0440\u0435\u0441\u0443\u0440\u0441\u044b" ||
               title=="pleaseenterresources" || title=="pleasedefineresources")found.Add(handle);
            return true;
        },IntPtr.Zero);
        if(found.Count!=1)throw new Exception("No unique resource form");
        return found[0];
    }
    [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint id, ref Guid iid,
        [MarshalAs(UnmanagedType.Interface)] out IAccessible acc);
    [DllImport("oleacc.dll")] static extern int AccessibleChildren(IAccessible parent, int start, int count,
        [MarshalAs(UnmanagedType.LPArray, SizeParamIndex=2),Out] object[] children, out int fetched);
    static int[] counts = new int[10];
    static void Visit(IAccessible item, int depth) {
        if (depth > 20) throw new Exception();
        int role=(int)item.get_accRole(0);
        if (role==41) {
            for (int i=1;i<=6;i++) if (item.get_accName(0)=="RECORD_FIELD_"+i) counts[i-1]++;
        }
        if (role==44 && item.get_accName(0)=="SectionAlpha") counts[6]++;
        if (role==44 && item.get_accName(0)=="SectionBeta") counts[7]++;
        if (role==52) counts[8]++;
        if (role==42 && item.accChildCount==0) counts[9]++;
        int n=item.accChildCount, fetched;
        if (n==0) return;
        if (n>256) throw new Exception();
        object[] children=new object[n];
        if (AccessibleChildren(item,0,n,children,out fetched)<0) throw new Exception();
        for (int i=0;i<fetched;i++) if (children[i] is IAccessible) Visit((IAccessible)children[i],depth+1);
    }
    public static string Count(IntPtr handle) {
        IAccessible root;
        var iid=typeof(IAccessible).GUID;
        if (AccessibleObjectFromWindow(handle,0xfffffffc,ref iid,out root)!=0) throw new Exception();
        Visit(root,0);
        return String.Join(",",counts);
    }
}
'@
[RecordFields]::Count([RecordFields]::Form($StudioPid))
