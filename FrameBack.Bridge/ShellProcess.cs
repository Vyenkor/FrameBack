using System.ComponentModel;
using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace FrameBack.Bridge;

// The outer job owns the session. Both output handles share one pipe so
// diagnostics cannot arrive after the prompt that completes their command.
internal sealed class ShellProcess : IDisposable
{
    private SafeFileHandle _job;
    public AnonymousPipeServerStream Input { get; }
    public AnonymousPipeServerStream Output { get; }
    public Process Process { get; }

    public static SafeFileHandle CreateSessionJob()
    {
        var job = CreateJobObjectW(0, null);
        if (job.IsInvalid) throw new Win32Exception();
        const int extendedLimits = 9;
        const uint killOnJobClose = 0x2000;
        var limits = new JobLimits { Flags = killOnJobClose };
        if (SetInformationJobObject(job, extendedLimits, ref limits, Marshal.SizeOf<JobLimits>()))
            return job;
        var error = new Win32Exception();
        job.Dispose();
        throw error;
    }

    public ShellProcess(SafeFileHandle session, string executable, string arguments, string directory)
    {
        _job = CreateJobObjectW(0, null);
        if (_job.IsInvalid) throw new Win32Exception();
        try
        {
            Input = new(PipeDirection.Out, HandleInheritability.Inheritable);
            Output = new(PipeDirection.In, HandleInheritability.Inheritable);
            Process = Start(session, executable, arguments, directory);
            Input.DisposeLocalCopyOfClientHandle();
            Output.DisposeLocalCopyOfClientHandle();
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    // A surviving child belongs to an earlier command. Nest the interpreter
    // in an empty job *before* writing the next line. The earlier child and all
    // its future descendants stay in the parent, even if process IDs are reused.
    public void IsolateCommand()
    {
        const int basicAccounting = 1;
        if (!QueryInformationJobObject(_job, basicAccounting, out var info, Marshal.SizeOf<Accounting>(), 0))
            throw new Win32Exception();
        if (info.ActiveProcesses <= 1) return;
        var next = CreateJobObjectW(0, null);
        if (next.IsInvalid || !AssignProcessToJobObject(next, Process.SafeHandle))
        {
            var error = new Win32Exception();
            next.Dispose();
            throw error;
        }
        // Only the outer session job has KILL_ON_JOB_CLOSE.
        _job.Dispose();
        _job = next;
    }

    public void InterruptCmd()
    {
        if (!TerminateJobObject(_job, 1)) throw new Win32Exception();
    }

    // Stopping a PowerShell pipeline cancels Start-Process -Wait's wait, but
    // its executable can survive. Only clean up after the pipeline has stopped,
    // so terminating a native command cannot unblock the rest of the line.
    public bool StopPowerShellChildren()
    {
        const int processIdList = 3, moreData = 234;
        const uint terminate = 1, queryLimitedInformation = 0x1000;
        var deadline = Environment.TickCount64 + 1500;
        // JOBOBJECT_BASIC_PROCESS_ID_LIST has two DWORDs followed by ULONG_PTRs.
        var buffer = new byte[8 + 16 * nint.Size];
        do
        {
            if (!QueryInformationJobObject(_job, processIdList, buffer, buffer.Length, 0))
            {
                if (Marshal.GetLastWin32Error() != moreData || buffer.Length >= 1024 * 1024) return false;
                Array.Resize(ref buffer, buffer.Length * 2);
                continue;
            }
            var assigned = BitConverter.ToInt32(buffer, 0);
            var listed = BitConverter.ToInt32(buffer, 4);
            var pending = listed < assigned;
            foreach (var id in MemoryMarshal.Cast<byte, nint>(buffer.AsSpan(8))[..listed])
            {
                if (id == Process.Id) continue;
                pending = true;
                // A PID can be reused after enumeration. Check job membership and
                // terminate through the same handle. Never signal an unverified PID.
                using var handle = OpenProcess(terminate | queryLimitedInformation, false, (int)id);
                if (!handle.IsInvalid && IsProcessInJob(handle, _job, out bool member) && member)
                    TerminateProcess(handle, 1);
            }
            if (!pending) return true;
            // Termination is asynchronous. Recheck for descendants born during cleanup.
            Thread.Sleep(10);
        } while (Environment.TickCount64 < deadline);
        return false;
    }

    public void Dispose()
    {
        _job.Dispose();
        Process?.Dispose();
        Input?.Dispose();
        Output?.Dispose();
    }

    private Process Start(SafeFileHandle session, string executable, string arguments, string directory)
    {
        const int useStandardHandles = 0x100;
        const int handleList = 0x20002;
        const int noWindow = 0x08000000, extendedStartupInfo = 0x00080000, suspended = 4;
        // Restrict inheritance to this session's two pipe ends. Other terminals
        // and the host may be launching their own children at the same time.
        nint size = 0;
        InitializeProcThreadAttributeList(0, 1, 0, ref size);
        if (size == 0) throw new Win32Exception();
        var attributes = Marshal.AllocHGlobal(size);
        var handles = Marshal.AllocHGlobal(2 * nint.Size);
        bool initialized = false;
        try
        {
            initialized = InitializeProcThreadAttributeList(attributes, 1, 0, ref size);
            if (!initialized) throw new Win32Exception();
            var startup = new StartupInfo
            {
                Size = Marshal.SizeOf<StartupInfo>(),
                Flags = useStandardHandles,
                Input = Input.ClientSafePipeHandle.DangerousGetHandle(),
                Output = Output.ClientSafePipeHandle.DangerousGetHandle(),
                Error = Output.ClientSafePipeHandle.DangerousGetHandle(),
                Attributes = attributes
            };
            Marshal.WriteIntPtr(handles, startup.Input);
            Marshal.WriteIntPtr(handles, nint.Size, startup.Output);
            if (!UpdateProcThreadAttribute(attributes, 0, handleList, handles, 2 * nint.Size, 0, 0))
                throw new Win32Exception();
            var commandLine = new StringBuilder($"\"{executable}\" {arguments}");
            if (!CreateProcessW(executable, commandLine, 0, 0, true,
                    noWindow | extendedStartupInfo | suspended, 0, directory, ref startup, out var info))
                throw new Win32Exception();

            Process? process = null;
            try
            {
                // Assign before the first instruction: even a short-lived shell
                // cannot leave a grandchild running outside the job.
                if (!AssignProcessToJobObject(session, info.Process) || !AssignProcessToJobObject(_job, info.Process)) throw new Win32Exception();
                process = Process.GetProcessById(info.ProcessId);
                _ = process.SafeHandle;
                if (ResumeThread(info.Thread) == uint.MaxValue) throw new Win32Exception();
                return process;
            }
            catch
            {
                TerminateProcess(info.Process, 1);
                process?.Dispose();
                throw;
            }
            finally
            {
                CloseHandle(info.Thread);
                CloseHandle(info.Process);
            }
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(attributes);
            Marshal.FreeHGlobal(handles);
            Marshal.FreeHGlobal(attributes);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfo
    {
        public int Size;
        public nint Reserved, Desktop, Title;
        public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public short Show, ReservedLength;
        public nint ReservedBuffer, Input, Output, Error, Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public nint Process, Thread;
        public int ProcessId, ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public nuint MinimumWorkingSet, MaximumWorkingSet;
        public uint ActiveProcesses;
        public nuint Affinity;
        public uint Priority, Scheduling;
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        public nuint ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Accounting
    {
        public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }

    [DllImport(Kernel, SetLastError = true)]
    private static extern bool QueryInformationJobObject(SafeFileHandle job, int kind, out Accounting info, int size, nint returned);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool QueryInformationJobObject(SafeFileHandle job, int kind, [Out] byte[] info, int size, nint returned);
    [DllImport(Kernel, SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, int processId);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool IsProcessInJob(SafeProcessHandle process, SafeFileHandle job, out bool member);
    [DllImport(Kernel)]
    private static extern bool TerminateProcess(SafeProcessHandle process, uint exitCode);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool TerminateJobObject(SafeFileHandle job, uint exitCode);

    private const string Kernel = "kernel32.dll";
    [DllImport(Kernel, SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern SafeFileHandle CreateJobObjectW(nint security, string? name);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref JobLimits limits, int size);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, nint process);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, SafeProcessHandle process);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(nint list, int count, int flags, ref nint size);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(nint list, int flags, nint attribute,
        nint value, nint length, nint previous, nint returned);
    [DllImport(Kernel)]
    private static extern void DeleteProcThreadAttributeList(nint list);
    [DllImport(Kernel, SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool CreateProcessW(string executable, StringBuilder commandLine, nint processSecurity,
        nint threadSecurity, bool inherit, int flags, nint environment, string directory,
        ref StartupInfo startup, out ProcessInfo process);
    [DllImport(Kernel, SetLastError = true)]
    private static extern uint ResumeThread(nint thread);
    [DllImport(Kernel)]
    private static extern bool TerminateProcess(nint process, uint exitCode);
    [DllImport(Kernel)]
    private static extern bool CloseHandle(nint handle);
}
