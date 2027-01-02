// Compiled with bas-dialog.ps1. Record Save is a separate, path-bound control.
public static partial class BasDialogWindows {
    static IAccessible Root(IntPtr window, int role) {
        IAccessible root;
        Guid iid=typeof(IAccessible).GUID;
        if(AccessibleObjectFromWindow(window,0xfffffffc,ref iid,out root)!=0 ||
           root==null || (int)root.get_accRole(0)!=role) return null;
        return root;
    }

    static bool Available(IAccessible item) {
        return item!=null && ((int)item.get_accState(0)&0x8001)==0;
    }

    static string ProjectName(IntPtr window, bool allowModified=false) {
        var title=new StringBuilder(512);
        GetWindowText(window,title,title.Capacity);
        const string suffix=" - Browser Automation Studio";
        var text=title.ToString();
        if(!text.EndsWith(suffix,StringComparison.OrdinalIgnoreCase)) return null;
        var name=text.Substring(0,text.Length-suffix.Length);
        if(allowModified && name.EndsWith("*",StringComparison.Ordinal)) name=name.Substring(0,name.Length-1);
        if(!name.EndsWith(".xml",StringComparison.OrdinalIgnoreCase) || name.Length>255 ||
           name.IndexOfAny(System.IO.Path.GetInvalidFileNameChars())>=0) return null;
        return name;
    }

    // Behind a resource prompt the Studio parent is disabled.
    public static IntPtr ProjectWindow(uint pid, bool allowModified=false) {
        var found=new List<IntPtr>();
        EnumWindows(delegate(IntPtr window, IntPtr unused) {
            if(OwnedBy(window,pid) && ProjectName(window,allowModified)!=null) found.Add(window);
            return found.Count<2;
        },IntPtr.Zero);
        return found.Count==1 ? found[0] : IntPtr.Zero;
    }
    public static string ProjectFile(uint pid) {
        var hwnd=ProjectWindow(pid,false);
        return hwnd==IntPtr.Zero ? null : ProjectName(hwnd);
    }
    // Read-only title probe. This must never authorize the Save button.
    public static string RecordTitle(IntPtr hwnd) { return ProjectName(hwnd,true); }
    public static bool TitleModified(IntPtr hwnd) { return ProjectName(hwnd,true)!=null && ProjectName(hwnd)==null; }

    public sealed class RecordFile {
        public bool Modified;
        internal IAccessible Save;
    }

    // Both Studio and Record expose a toolbar. Require the active Record controls
    // and the full working XML in the project label's accessibility description.
    // Never use a shortcut, a menu entry or Save As.
    public static RecordFile ReadRecordFile(IntPtr window, uint pid, string working) {
        if(window==IntPtr.Zero || !OwnedBy(window,pid) || !IsWindowEnabled(window) ||
           String.IsNullOrEmpty(working) || !System.IO.Path.IsPathRooted(working)) return null;
        string file=ProjectName(window,true);
        if(file==null || !String.Equals(file,System.IO.Path.GetFileName(working),StringComparison.OrdinalIgnoreCase)) return null;
        var root=Root(window,9);
        if(root==null) return null;
        RecordFile result=null;
        foreach(var bar in Children(root)) {
            if((int)bar.get_accRole(0)!=22 || !Available(bar)) continue;
            foreach(var group in Children(bar)) {
                if((int)group.get_accRole(0)!=10 || !Available(group)) continue;
                bool current=false,close=false,record=false;
                IAccessible save=null;
                foreach(var item in Children(group)) {
                    int role=(int)item.get_accRole(0);
                    if(role!=41 && role!=43) continue;
                    string label=item.get_accName(0)??"";
                    if(role==41) {
                        if(label=="Текущий проект: "+file || label=="Current project: "+file) {
                            string path=item.get_accDescription(0);
                            if(current || String.IsNullOrEmpty(path) || !String.Equals(path.Replace('/','\\'),
                               working.Replace('/','\\'),StringComparison.OrdinalIgnoreCase)) return null;
                            current=true;
                        }
                        continue;
                    }
                    if(item.accChildCount!=0) continue;
                    if(label=="Закрыть редактор" || label=="Close editor") close=Available(item);
                    if(label=="Откройте режим записи для редактирования или отладки проекта." ||
                       label=="Open Record mode to edit or debug your project.") record=!Available(item);
                    if(label=="Сохранить" || label=="Save") {
                        if(save!=null || !Available(item) || item.get_accDescription(0)!=label+" (Ctrl+S)") return null;
                        save=item;
                    }
                }
                if(!current || !close || !record || save==null) continue;
                if(result!=null) return null;
                result=new RecordFile{Modified=ProjectName(window)==null,Save=save};
            }
        }
        return result;
    }

    public static bool InvokeRecordSave(IntPtr window,uint pid,string working) {
        var info=ReadRecordFile(window,pid,working);
        if(info==null || !info.Modified || !Available(info.Save) || !OwnedBy(window,pid) ||
            !IsWindowEnabled(window) || ProjectName(window,true)==null || ProjectName(window)!=null) return false;
        info.Save.accDoDefaultAction(0);
        return true;
    }

    public sealed class Toolbar {
        public string Name;
        public string Action;
        public string ProjectPath;
        public bool CanRecord;
        internal IAccessible Record;
        internal IAccessible Button;
    }

    public static Toolbar ReadToolbar(IntPtr window,uint pid) {
        if(window==IntPtr.Zero || !OwnedBy(window,pid) || !IsWindowEnabled(window)) return null;
        string file=ProjectName(window);
        if(file==null) return null;
        var root=Root(window,9);
        if(root==null) return null;
        Toolbar match=null;
        foreach(var bar in Children(root)) {
            if((int)bar.get_accRole(0)!=22) continue;
            foreach(var group in Children(bar)) {
                if((int)group.get_accRole(0)!=10) continue;
                IAccessible run=null,stop=null,record=null;
                bool current=false,stoppable=false;
                string path=null;
                foreach(var item in Children(group)) {
                    int role=(int)item.get_accRole(0);
                    if(role!=41 && role!=43) continue;
                    string label=item.get_accName(0)??"";
                    if(role==41) {
                        if(label=="Текущий проект: "+file || label=="Current project: "+file) {
                            if(current)return null;
                            current=true;
                            path=item.get_accDescription(0);
                        }
                        continue;
                    }
                    if(item.accChildCount!=0) continue;
                    if(label=="Open Record mode to edit or debug your project." ||
                       label=="Откройте режим записи для редактирования или отладки проекта.") {
                        if(record!=null)return null;
                        record=item;
                    }
                    if(label=="Run the current project in multithreaded mode." ||
                       label=="Запустите текущий проект в многопоточном режиме.") {
                        if(run!=null) return null;
                        run=item;
                    }
                    bool now=label.StartsWith("Click to stop immediately.",StringComparison.Ordinal) ||
                             label.StartsWith("Нажмите для немедленной остановки.",StringComparison.Ordinal);
                    if(now || label=="Stop project" || label=="Остановить проект") {
                        if(stop!=null) return null;
                        stop=item;
                        stoppable=now;
                    }
                }
                if(!current || record==null || run==null || stop==null || Available(run)==Available(stop) ||
                   Available(stop)!=stoppable) continue;
                if(match!=null) return null;
                match=new Toolbar{Name=file,Action=stoppable?"stop":"run",Button=stoppable?stop:run,
                    ProjectPath=path,Record=record,CanRecord=!stoppable && Available(record) && Available(group) && Available(bar)};
            }
        }
        return match;
    }

    public static bool InvokeToolbar(IntPtr hwnd,uint pid,string file,string action,string expectedPath) {
        var bar=ReadToolbar(hwnd,pid);
        if(bar==null || bar.Name!=file || (bar.ProjectPath??"")!=(expectedPath??"") ||
            !OwnedBy(hwnd,pid) || !IsWindowEnabled(hwnd) || ProjectName(hwnd)!=file) return false;
        var target=action=="record" && bar.CanRecord ? bar.Record : (action==bar.Action ? bar.Button : null);
        if(!Available(target)) return false;
        target.accDoDefaultAction(0);
        return true;
    }

    public sealed class Field {
        public int sectionIndex;
        public string label,control;
    }
    public sealed class Form {
        public List<string> sections=new List<string>();
        public List<Field> fields=new List<Field>();
    }
    static string Label(IAccessible item) {
        string text=item.get_accName(0)??"";
        return text.Length>512?text.Substring(0,512):text;
    }

    // Follow the BAS 31.3.4 tab stack, including the inactive pages. Never
    // request accValue or the name of an input, combo item or help tooltip.
    static string InputKind(IAccessible group,int depth) {
        if(depth>7) return null;
        foreach(var item in Children(group)) {
            int role=(int)item.get_accRole(0);
            if(role==52) return "number";
            if(role==42) return "text";
            if(role==10) {
                var kind=InputKind(item,depth+1);
                if(kind!=null) return kind;
            }
        }
        return null;
    }
    static bool ReadRows(IAccessible page,int pageIndex,Form form) {
        if((int)page.get_accRole(0)!=10 || page.accChildCount>512) return false;
        int start=form.fields.Count;
        foreach(var row in Children(page,512)) {
            if((int)row.get_accRole(0)!=10 || row.accChildCount<4) continue;
            var parts=new List<IAccessible>(Children(row));
            if(parts.Count<4 || (int)parts[0].get_accRole(0)!=41 ||
                (int)parts[1].get_accRole(0)!=43 || (int)parts[3].get_accRole(0)!=10) return false;
            form.fields.Add(new Field{sectionIndex=pageIndex,label=Label(parts[0]),
                control=InputKind(parts[3],0)??"other"});
        }
        return form.fields.Count>start;
    }
    static bool FindPages(IAccessible group,int depth,Form form) {
        if(depth>6) return false;
        // A single unnamed section has no QTabBar or stacked pages.
        if(depth==3 && (int)group.get_accRole(0)==10 && group.accChildCount>=1) {
            var single=new Form();
            if(ReadRows(group,0,single)) {
                form.sections.Add("");
                form.fields=single.fields;
                return true;
            }
        }
        foreach(var item in Children(group)) {
            int role=(int)item.get_accRole(0);
            if(role==10 && FindPages(item,depth+1,form)) return true;
            if(role!=16) continue;
            foreach(var tab in Children(group)) if((int)tab.get_accRole(0)==44) form.sections.Add(Label(tab));
            int pageIndex=0;
            foreach(var page in Children(item)) {
                if(!ReadRows(page,pageIndex,form)) return false;
                pageIndex++;
            }
            if(pageIndex==1 && form.sections.Count==0) form.sections.Add("");
            return pageIndex==form.sections.Count && form.fields.Count>0;
        }
        return false;
    }
    public static Form ReadForm(IntPtr window,uint pid) {
        if(!OwnedBy(window,pid) || ResourceTitle(window)<0) return null;
        var root=Root(window,18);
        var form=new Form();
        if(root==null || !FindPages(root,0,form) || !OwnedBy(window,pid)) return null;
        return form;
    }

    public static bool ReportTitle(IntPtr window) {
        var title=Title(window);
        return title=="scriptreport" || title=="отчётоработескрипта" || title=="отчетоработескрипта";
    }

    // Read only the completed report's fixed summary. The tabs may contain
    // user output, filenames or resource values and are never traversed.
    public static int[] Report(IntPtr window,uint pid,bool dismiss) {
        if(!OwnedBy(window,pid) || !Modal(window,pid) || !ReportTitle(window)) return null;
        var root=Root(window,18);
        if(root==null) return null;
        int[] counts=null;
        IAccessible ok=null;
        bool finished=false;
        foreach(var item in Children(root)) {
            int role=(int)item.get_accRole(0);
            if(role==41) {
                var status=item.get_accName(0);
                if(status=="Finished" || status=="Завершён" || status=="Завершен") finished=true;
            }
            if(role==43 && Available(item)) {
                var label=item.get_accName(0);
                if(label=="OK Enter" || label=="OK" || label=="ОК Enter" || label=="ОК") {
                    if(ok!=null) return null;
                    ok=item;
                }
            }
            if(role!=10 || item.accChildCount!=4) continue;
            foreach(var summary in Children(item)) {
                if((int)summary.get_accRole(0)!=10 || summary.accChildCount!=5) continue;
                var values=new int[]{-1,-1,-1};
                foreach(var line in Children(summary)) {
                    if((int)line.get_accRole(0)!=41) continue;
                    var text=line.get_accName(0)??"";
                    var parts=text.Split(':');
                    int n;
                    if(parts.Length!=2 || !Int32.TryParse(parts[1],out n) || n<0) continue;
                    if(parts[0]=="Успешно" || parts[0]=="Successes") values[0]=n;
                    if(parts[0]=="Ошибок" || parts[0]=="Failures") values[1]=n;
                    if(parts[0]=="Потоков" || parts[0]=="Active") values[2]=n;
                }
                if(values[0]>=0 && values[1]>=0 && values[2]==0) counts=values;
            }
        }
        if(!finished || ok==null || counts==null) return null;
        if(dismiss) {
            if(!OwnedBy(window,pid) || !IsWindowEnabled(window) || !ReportTitle(window) || !Available(ok)) return null;
            ok.accDoDefaultAction(0);
        }
        return counts;
    }
}
