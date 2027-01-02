// Windows PowerShell 5.1 helper. The calling window station stays unchanged.
// A private desktop is never made the input desktop, even during startup.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.IO;

public static class BasBackground {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Startup {
        public int size;
        public string reserved, desktop, title;
        public uint x, y, width, height, cols, rows, fill, flags;
        public ushort show, reservedSize;
        public IntPtr reservedBytes, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo {
        public IntPtr process, thread;
        public uint pid, tid;
    }

    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode,
                                        uint flags, uint access, IntPtr security);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr OpenDesktop(string name, uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", SetLastError=true)]
    static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder value,
                                                int bytes, out int needed);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
    delegate bool Visit(IntPtr hwnd,IntPtr data);
    [DllImport("user32.dll", SetLastError=true)]
    static extern bool EnumDesktopWindows(IntPtr desktop,Visit visit,IntPtr data);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcess(string application, StringBuilder command, IntPtr processSecurity,
        IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string directory,
        ref Startup startup, out ProcessInfo child);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int index);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool DuplicateHandle(IntPtr from, IntPtr value, IntPtr to, out IntPtr copy,
                                       uint access, bool inherit, uint options);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern IntPtr OpenProcess(uint rights, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool all, uint timeout);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetExitCodeProcess(IntPtr process, out int exitCode);

    static string DesktopName(IntPtr desktop) {
        var result=new StringBuilder(256);
        int needed;
        if (!GetUserObjectInformation(desktop,2,result,result.Capacity*2,out needed))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return result.ToString();
    }

    static void CheckIsolation(IntPtr desktop,string name) {
        var input=OpenInputDesktop(0,false,1);
        if (input==IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            if (DesktopName(desktop)!=name || String.Equals(DesktopName(input),name,StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("The private desktop is not isolated");
        } finally { CloseDesktop(input); }
    }

    // Read-only integration check. Never activate or move a window.
    public static bool CheckStudio(Guid id,uint pid) {
        string name="BasLiveMcp-"+id.ToString("D");
        IntPtr desktop=OpenDesktop(name,0,false,0x41);
        if (desktop==IntPtr.Zero) return false;
        try {
            CheckIsolation(desktop,name);
            uint foreground;
            GetWindowThreadProcessId(GetForegroundWindow(),out foreground);
            if (foreground==pid) return false;
            bool found=false;
            EnumDesktopWindows(desktop,delegate(IntPtr hwnd,IntPtr unused) {
                uint owner;
                GetWindowThreadProcessId(hwnd,out owner);
                if (owner==pid) found=true;
                return !found;
            },IntPtr.Zero);
            return found;
        } finally { CloseDesktop(desktop); }
    }

    static IntPtr Pipe(int index) {
        IntPtr self=GetCurrentProcess(), copy;
        IntPtr source=GetStdHandle(index);
        if (source==IntPtr.Zero || source==new IntPtr(-1) ||
            !DuplicateHandle(self,source,self,out copy,0,true,2))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return copy;
    }

    // Only the fixed dialog reader uses inherited stdio. Studio and test
    // executables never receive a handle to the caller's desktop or pipes.
    public static int Run(string id, string exe, string args, string directory, bool reader, uint testOwner) {
        Guid nonce;
        if (!Guid.TryParseExact(id,"D",out nonce) || !Path.IsPathRooted(exe) ||
            !File.Exists(exe) || !Directory.Exists(directory)) throw new ArgumentException();
        string name="BasLiveMcp-"+nonce.ToString("D");
        const uint access=0x0083; // READOBJECTS | CREATEWINDOW | WRITEOBJECTS
        IntPtr desktop=reader ? OpenDesktop(name,0,false,access)
            : CreateDesktop(name,IntPtr.Zero,IntPtr.Zero,0,access,IntPtr.Zero);
        if (desktop==IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        Startup start=new Startup();
        ProcessInfo task=new ProcessInfo();
        IntPtr owner=IntPtr.Zero;
        try {
            CheckIsolation(desktop,name);
            if (testOwner!=0) {
                owner=OpenProcess(0x00100000,false,testOwner); // SYNCHRONIZE only
                if (owner==IntPtr.Zero || WaitForSingleObject(owner,0)!=258)
                    throw new InvalidOperationException("Test runner unavailable");
            }
            start.size=Marshal.SizeOf(typeof(Startup));
            start.desktop=name;
            if (reader) {
                start.flags=0x100; // STARTF_USESTDHANDLES
                start.input=Pipe(-10);
                start.output=Pipe(-11);
                start.error=Pipe(-12);
            }
            var command=new StringBuilder("\""+exe+"\" "+args);
            const uint createNoWindow=0x08000000;
            if (!CreateProcess(exe,command,IntPtr.Zero,IntPtr.Zero,reader,createNoWindow,
                               IntPtr.Zero,directory,ref start,out task))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            if (!reader) {
                Console.WriteLine(task.pid);
                Console.Out.Flush();
            }
            // Keep the desktop alive until the target has exited. The bootstrap
            // process owns the process handle, so the PID cannot be recycled.
            if (owner!=IntPtr.Zero) {
                // Only a freshly launched disposable test copy is owned by a
                // runner. Never look up or stop an existing Studio by PID.
                uint result=WaitForMultipleObjects(2,new[]{task.process,owner},false,0xffffffff);
                if (result==1) TerminateProcess(task.process,0);
            }
            int code;
            if (WaitForSingleObject(task.process,0xffffffff)!=0 || !GetExitCodeProcess(task.process,out code))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            return code;
        } finally {
            foreach (IntPtr h in new [] {start.input,start.output,start.error,task.thread,task.process,owner})
                if (h!=IntPtr.Zero) CloseHandle(h);
            CloseDesktop(desktop);
        }
    }
}
