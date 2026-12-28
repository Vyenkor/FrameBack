using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Launch the installed copy with STARTF_USESHOWWINDOW and SW_HIDE. WebView2
// requires the normal window station. Inspect only this test process's thread.
public static class FrameBackWindowProbe
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Startup
    {
        internal int cb;
        internal string reserved, desktop, title;
        internal int x, y, width, height, charsX, charsY, fill, flags;
        internal short show, reservedSize;
        internal IntPtr reservedBytes, input, output, error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Handles
    {
        internal IntPtr process, thread;
        internal int pid, tid;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr attributes);
    [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);

    private delegate bool EnumFn(IntPtr window, IntPtr context);
    [DllImport("user32.dll")] private static extern bool EnumThreadWindows(int tid, EnumFn callback, IntPtr context);
    [DllImport("user32.dll")] private static extern int GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr window, EnumFn callback, IntPtr context);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder value, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder value, int size);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, int message, IntPtr a, IntPtr b);
    [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, int flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessageTimeout(
        IntPtr window, int message, IntPtr length, StringBuilder text, int flags, int timeout, out IntPtr result);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] private static extern bool GetExitCodeProcess(IntPtr process, out int exitCode);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(string file, string arguments, IntPtr procAttrs, IntPtr threadAttrs, bool inherit,
        int flags, IntPtr environment, string cwd, ref Startup startup, out Handles handles);

    private static string ClassName(IntPtr hwnd)
    {
        var name = new StringBuilder(256);
        GetClassName(hwnd, name, name.Capacity);
        return name.ToString();
    }

    // A shell folder dialog must never take focus on the interactive desktop.
    public static void VerifyPicker(string file, string directory)
    {
        if (Path.GetFileName(file) != "FrameBack.UiHarness.exe" || !File.Exists(file) || !Directory.Exists(directory))
            throw new ArgumentException("Expected the local UI test executable and its test directory");
        var name = "FrameBackPick" + Guid.NewGuid().ToString("N");
        var desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0xc7, IntPtr.Zero);
        if (desktop == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        Handles handles = default;
        try
        {
            var startup = new Startup { cb = Marshal.SizeOf<Startup>(), desktop = name, flags = 1, show = 0 };
            if (!CreateProcess(file, $"\"{file}\" --test-folder \"{directory}\"", IntPtr.Zero, IntPtr.Zero, false,
                0x08000000, IntPtr.Zero, Path.GetDirectoryName(file), ref startup, out handles))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            using (var app = Process.GetProcessById(handles.pid))
            {
                if (!app.WaitForExit(25000))
                {
                    app.Kill();
                    throw new TimeoutException("Folder picker test did not exit");
                }
                if (!GetExitCodeProcess(handles.process, out int code) || code != 0)
                    throw new InvalidOperationException($"Native folder picker check failed ({code})");
            }
        }
        finally
        {
            if (handles.thread != IntPtr.Zero) CloseHandle(handles.thread);
            if (handles.process != IntPtr.Zero) CloseHandle(handles.process);
            CloseDesktop(desktop);
        }
    }

    public static string Run(string file, Action<IntPtr> verify = null)
    {
        if (Path.GetFileName(file) != "FrameBack.exe" || !File.Exists(file)) throw new ArgumentException("Expected installed FrameBack.exe");
        Handles handles = default;
        try
        {
            var startup = new Startup { cb = Marshal.SizeOf<Startup>(), flags = 1, show = 0 };
            if (!CreateProcess(file, null, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, Path.GetDirectoryName(file), ref startup, out handles))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            using (var app = Process.GetProcessById(handles.pid))
            {
                var timer = Stopwatch.StartNew();
                var classes = new HashSet<string>();
                IntPtr main = IntPtr.Zero;
                string dialog = null;
                try
                {
                    while (timer.Elapsed < TimeSpan.FromSeconds(35) && !app.HasExited)
                    {
                        classes.Clear();
                        EnumThreadWindows(handles.tid, (window, _) =>
                        {
                            GetWindowThreadProcessId(window, out int owner);
                            if (owner != handles.pid) return true;
                            string type = ClassName(window);
                            if (type == "#32770")
                            {
                                dialog = "";
                                EnumChildWindows(window, (child, ignored) =>
                                {
                                    if (ClassName(child) == "Static")
                                    {
                                        var block = new StringBuilder(2048);
                                        SendMessageTimeout(child, 0x000D, (IntPtr)block.Capacity, block, 2, 500, out var count);
                                        if (count != IntPtr.Zero) dialog += block.ToString();
                                    }
                                    return true;
                                }, IntPtr.Zero);
                            }
                            var title = new StringBuilder(256);
                            GetWindowText(window, title, title.Capacity);
                            if (title.ToString() == "FrameBack" && type.StartsWith("WindowsForms"))
                            {
                                if (main != window)
                                {
                                    // A WinForms host may show itself after SW_HIDE. Keep this
                                    // test instance offscreen and cloaked for its entire lifetime.
                                    int cloak = 1;
                                    DwmSetWindowAttribute(window, 13, ref cloak, sizeof(int));
                                    SetWindowPos(window, IntPtr.Zero, -24000, -24000, 0, 0, 0x15);
                                }
                                main = window;
                                EnumChildWindows(window, (child, ignored) =>
                                {
                                    classes.Add(ClassName(child));
                                    return true;
                                }, IntPtr.Zero);
                            }
                            return true;
                        }, IntPtr.Zero);
                        if (dialog != null) throw new InvalidOperationException("Startup error dialog: " + dialog);
                        if (main != IntPtr.Zero && classes.Contains("Chrome_RenderWidgetHostHWND") && timer.ElapsedMilliseconds > 2200)
                        {
                            bool runtime = false, webview = false, io = false;
                            foreach (ProcessModule module in app.Modules)
                            {
                                if (module.FileName == Path.Combine(Path.GetDirectoryName(file), "coreclr.dll")) runtime = true;
                                if (module.ModuleName.Equals("WebView2Loader.dll", StringComparison.OrdinalIgnoreCase)) webview = true;
                                if (module.ModuleName.Equals("FrameBack.Bridge.dll", StringComparison.OrdinalIgnoreCase)) io = true;
                            }
                            if (!runtime || !webview || !io) throw new InvalidOperationException($"Missing installed modules. CoreCLR={runtime}, WebView2={webview}, bridge={io}");
                            verify?.Invoke(main);
                            PostMessage(main, 0x0010, IntPtr.Zero, IntPtr.Zero);
                            if (!app.WaitForExit(8000) || !GetExitCodeProcess(handles.process, out int code) || code != 0)
                                throw new InvalidOperationException("Installed application failed to exit normally.");
                            return "Native window, bundled CoreCLR, communication bridge and WebView2 renderer started. Exit code 0.";
                        }
                        Thread.Sleep(main == IntPtr.Zero ? 5 : 120);
                    }
                    throw new InvalidOperationException("No installed WebView2 renderer. Windows: " + string.Join(", ", classes));
                }
                finally
                {
                    if (!app.HasExited)
                    {
                        if (main != IntPtr.Zero) PostMessage(main, 0x0010, IntPtr.Zero, IntPtr.Zero);
                        if (!app.WaitForExit(2000)) app.Kill();
                    }
                }
            }
        }
        finally
        {
            if (handles.thread != IntPtr.Zero) CloseHandle(handles.thread);
            if (handles.process != IntPtr.Zero) CloseHandle(handles.process);
        }
    }
}
