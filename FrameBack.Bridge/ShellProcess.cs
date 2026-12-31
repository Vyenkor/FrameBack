using System.ComponentModel;
using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace FrameBack.Bridge;

// Each terminal owns one Windows job. Both output handles share one pipe so
// diagnostics cannot arrive after the prompt that completes their command.
internal sealed class ShellProcess : IDisposable
{
    private readonly SafeFileHandle _job;
    public AnonymousPipeServerStream Input { get; }
    public AnonymousPipeServerStream Output { get; }
    public Process Process { get; }

    public ShellProcess(string executable, string arguments, string directory)
    {
        _job = CreateJobObjectW(0, null);
        if (_job.IsInvalid) throw new Win32Exception();
        try
        {
            const int extendedLimits = 9;
            const uint killOnJobClose = 0x2000;
            var limits = new JobLimits { Flags = killOnJobClose };
            if (!SetInformationJobObject(_job, extendedLimits, ref limits, Marshal.SizeOf<JobLimits>()))
                throw new Win32Exception();
            Input = new(PipeDirection.Out, HandleInheritability.Inheritable);
            Output = new(PipeDirection.In, HandleInheritability.Inheritable);
            Process = Start(executable, arguments, directory);
            Input.DisposeLocalCopyOfClientHandle();
            Output.DisposeLocalCopyOfClientHandle();
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    public void Stop() => _job.Dispose();

    public IReadOnlySet<int> CaptureProcessIds() => new HashSet<int>(ProcessIds());

    // Redirected shells cannot receive console Ctrl+C events. Ending the
    // command's descendant processes returns control to the persistent shell.
    public int Interrupt(IReadOnlySet<int>? beforeCommand)
    {
        var stopped = 0;
        foreach (var id in ProcessIds())
        {
            if (id == Process.Id || beforeCommand?.Contains(id) == true) continue;
            try
            {
                using var descendant = Process.GetProcessById(id);
                descendant.Kill(entireProcessTree: true);
                stopped++;
            }
            catch (Exception ex) when (ex is ArgumentException or InvalidOperationException
                or Win32Exception or NotSupportedException) { }
        }
        return stopped;
    }

    private int[] ProcessIds()
    {
        const int basicProcessIdList = 3;
        var capacity = 16;
        while (true)
        {
            var size = checked(2 * sizeof(uint) + capacity * nint.Size);
            var buffer = Marshal.AllocHGlobal(size);
            try
            {
                if (!QueryInformationJobObject(_job, basicProcessIdList, buffer, (uint)size, out _))
                    throw new Win32Exception();
                var assigned = Marshal.ReadInt32(buffer);
                var copied = Marshal.ReadInt32(buffer, sizeof(uint));
                if (assigned <= copied)
                {
                    var ids = new int[copied];
                    for (var i = 0; i < copied; i++)
                        ids[i] = checked((int)Marshal.ReadIntPtr(buffer, 2 * sizeof(uint) + i * nint.Size));
                    return ids;
                }
                capacity = assigned;
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }
    }

    public void Dispose()
    {
        Stop();
        Process?.Dispose();
        Input?.Dispose();
        Output?.Dispose();
    }

    private Process Start(string executable, string arguments, string directory)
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
                if (!AssignProcessToJobObject(_job, info.Process)) throw new Win32Exception();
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

    private const string Kernel = "kernel32.dll";
    [DllImport(Kernel, SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern SafeFileHandle CreateJobObjectW(nint security, string? name);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref JobLimits limits, int size);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, nint process);
    [DllImport(Kernel, SetLastError = true)]
    private static extern bool QueryInformationJobObject(SafeFileHandle job, int kind, nint info, uint length, out uint returned);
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
