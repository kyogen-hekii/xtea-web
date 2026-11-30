using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

// Own one command's entire tree. Assign the suspended root before it can spawn
// anything. No breakaway flags; closing our only job handle kills the tree.
public static class XteaGateJob {
    [StructLayout(LayoutKind.Sequential)] struct Basic {
        public long processTime, jobTime;
        public uint flags;
        public UIntPtr minWorkingSet, maxWorkingSet;
        public uint activeLimit;
        public UIntPtr affinity;
        public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct Limits {
        public Basic basic;
        public ulong read, write, other, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
        public long user, kernel, periodUser, periodKernel;
        public uint faults, total, active, terminated;
    }
    [StructLayout(LayoutKind.Sequential)] struct Startup {
        public uint size;
        public IntPtr reserved, desktop, title;
        public uint x, y, xSize, ySize, xCount, yCount, fill, flags;
        public ushort show, reservedSize;
        public IntPtr reservedBytes, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct Child {
        public IntPtr process, thread;
        public uint pid, tid;
    }
    [StructLayout(LayoutKind.Sequential)] struct Security {
        public int size;
        public IntPtr descriptor;
        public int inherit;
    }
    [DllImport("kernel32", SetLastError=true)] static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
    [DllImport("kernel32", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int type, ref Limits value, int size);
    [DllImport("kernel32", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int type, out Accounting value, int size, IntPtr unused);
    [DllImport("kernel32", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int type, out Limits value, int size, IntPtr unused);
    [DllImport("kernel32", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int type, IntPtr buffer, int size, IntPtr unused);
    [DllImport("kernel32", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32", SetLastError=true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
    [DllImport("kernel32", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32", SetLastError=true)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32", SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr handle, out uint code);
    [DllImport("kernel32")] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateFileW(string name, uint access, uint share, ref Security security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcessW(string application, StringBuilder line, IntPtr processAttrs, IntPtr threadAttrs, bool inherit, uint flags, IntPtr env, IntPtr dir, ref Startup startup, out Child child);

    static void Check(bool ok, string operation) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), operation + " failed (Win32 " + Marshal.GetLastWin32Error() + ")");
    }
    static Accounting Usage(IntPtr job) {
        Accounting usage;
        Check(QueryInformationJobObject(job, 1, out usage, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero), "query job accounting");
        return usage;
    }
    static ulong WorkingSet(IntPtr job, IntPtr buffer, int capacity) {
        Check(QueryInformationJobObject(job, 3, buffer, capacity, IntPtr.Zero), "query job members");
        ulong rss = 0;
        for (int i = 0; i < Marshal.ReadInt32(buffer, 4); ++i) {
            int pid = checked((int)Marshal.ReadIntPtr(buffer, 8 + i * IntPtr.Size).ToInt64());
            try {
                using (var proc = Process.GetProcessById(pid)) {
                    bool member;
                    Check(IsProcessInJob(proc.Handle, job, out member), "verify job member");
                    if (member) rss += (ulong)proc.WorkingSet64;
                }
            } catch (ArgumentException) { /* Member exited during sampling. */ }
              catch (InvalidOperationException) { /* Member exited during sampling. */ }
        }
        return rss;
    }
    public static int Run(string line, ulong bytes) {
        var job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        Check(job != IntPtr.Zero, "create job");
        var child = new Child();
        var input = new IntPtr(-1);
        bool assigned = false;
        int capacity = 8 + 2048 * IntPtr.Size;
        var buffer = Marshal.AllocHGlobal(capacity);
        var watch = Stopwatch.StartNew();
        ulong peak = 0;
        try {
            var limits = new Limits();
            limits.basic.flags = 0x2200; // KILL_ON_JOB_CLOSE | JOB_MEMORY (commit)
            limits.jobMemory = new UIntPtr(bytes);
            Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits))), "set job limits");
            var attrs = new Security { size = Marshal.SizeOf(typeof(Security)), inherit = 1 };
            input = CreateFileW("NUL", 0x80000000, 3, ref attrs, 3, 0, IntPtr.Zero);
            Check(input != new IntPtr(-1), "open child stdin");
            var startup = new Startup { size = (uint)Marshal.SizeOf(typeof(Startup)), flags = 0x100,
                input = input, output = GetStdHandle(-11), error = GetStdHandle(-12) };
            // Clear cancellation even during startup: the parent holds its stdin
            // writer open and closes it on cancellation or controller death.
            var cancelled = Task.Factory.StartNew(() => Console.ReadLine(), TaskCreationOptions.LongRunning);
            Check(CreateProcessW(null, new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, true, 4,
                IntPtr.Zero, IntPtr.Zero, ref startup, out child), "create suspended command");
            Check(AssignProcessToJobObject(job, child.process), "assign command to job");
            assigned = true;
            if (cancelled.IsCompleted) throw new OperationCanceledException();
            Check(ResumeThread(child.thread) != uint.MaxValue, "resume command");
            while (true) {
                if (cancelled.IsCompleted) throw new OperationCanceledException();
                peak = Math.Max(peak, WorkingSet(job, buffer, capacity));
                if (peak > bytes) throw new InvalidOperationException("Job working-set budget exceeded: " + peak + " > " + bytes);
                uint wait = WaitForSingleObject(child.process, 1000);
                if (wait == 0) break;
                Check(wait == 258, "wait for command");
            }
            uint code;
            Check(GetExitCodeProcess(child.process, out code), "read command exit code");
            return unchecked((int)code);
        } finally {
            try {
                if (assigned) {
                    Check(TerminateJobObject(job, 1), "terminate job descendants");
                    var drain = Stopwatch.StartNew();
                    Accounting usage;
                    while ((usage = Usage(job)).active != 0) {
                        if (drain.ElapsedMilliseconds > 15000) throw new InvalidOperationException("Job descendants did not exit after termination");
                        Thread.Sleep(25);
                    }
                    Limits final;
                    Check(QueryInformationJobObject(job, 9, out final, Marshal.SizeOf(typeof(Limits)), IntPtr.Zero), "query job limits");
                    Console.Error.WriteLine("OVERLAP job peakSampledRssBytes={0} peakCommitBytes={1} cpuSeconds={2:F3} wallSeconds={3:F3}", peak, final.peakJobMemory.ToUInt64(), (usage.user + usage.kernel) / 1e7, watch.Elapsed.TotalSeconds);
                } else if (child.process != IntPtr.Zero) {
                    TerminateProcess(child.process, 1);
                    WaitForSingleObject(child.process, 15000);
                }
            } finally {
                if (child.thread != IntPtr.Zero) CloseHandle(child.thread);
                if (child.process != IntPtr.Zero) CloseHandle(child.process);
                if (input != new IntPtr(-1)) CloseHandle(input);
                Marshal.FreeHGlobal(buffer);
                CloseHandle(job);
            }
        }
    }
}
