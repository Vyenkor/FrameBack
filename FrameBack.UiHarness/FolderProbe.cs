using FrameBack.Desktop;
using System.Runtime.InteropServices;
using System.Text;

namespace FrameBack.UiHarness;

// Shell dialogs cannot inherit WebView2's off-screen client rectangle.
// Bind this short-lived test process to its own, never-displayed desktop
// before creating a WinForms handle. Only inspect this thread's own dialog.
internal sealed class FolderProbe(string path) : MainWindow
{
    private delegate bool Visitor(nint handle, nint unused);

    [DllImport("user32.dll")]
    private static extern nint GetThreadDesktop(uint thread);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool GetUserObjectInformation(nint desktop, int index, StringBuilder value, int bytes, out int needed);
    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")]
    private static extern bool EnumThreadWindows(uint thread, Visitor visitor, nint unused);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(nint handle, StringBuilder text, int capacity);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(nint handle, StringBuilder text, int capacity);
    [DllImport("user32.dll")]
    private static extern nint GetDlgItem(nint dialog, int id);
    [DllImport("user32.dll")]
    private static extern bool PostMessage(nint handle, uint message, nint command, nint button);
    [DllImport("user32.dll")]
    private static extern bool IsWindowEnabled(nint handle);

    internal static void Run(string path)
    {
        var name = new StringBuilder(120);
        if (!GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()), 2, name, name.Capacity * 2, out _)
            || !name.ToString().StartsWith("FrameBackPick", StringComparison.Ordinal) || !Directory.Exists(path))
        {
            Environment.ExitCode = 3;
            return;
        }
        ApplicationConfiguration.Initialize();
        using var form = new FolderProbe(Path.GetFullPath(path)) { ShowInTaskbar = false, Opacity = 0 };
        using var timeout = new System.Threading.Timer(_ => {
            Console.Error.WriteLine("Native folder selection timeout");
            Environment.Exit(form._stage == 0 ? 9 : form._stage);
        }, null, 20000, Timeout.Infinite);
        Application.Run(form);
        Environment.ExitCode = form._stage;
    }

    // Failure code tens: select (1), cancel (2). Units: 0 waiting, 1 dialog
    // found, 2 title verified, 3 posted, 4 wrong result, 5–8 API exception.
    private volatile int _stage = 10;
    protected override async void OnShown(EventArgs e)
    {
        try
        {
            foreach (var command in new[] { 1, 2 }) // IDOK, IDCANCEL
            {
                using var timer = new System.Windows.Forms.Timer { Interval = 500 };
                _stage = command * 10;
                var posted = false;
                timer.Tick += (_, _) => EnumThreadWindows(GetCurrentThreadId(), (handle, _) =>
                {
                    var text = new StringBuilder(120);
                    GetClassName(handle, text, text.Capacity);
                    if (text.ToString() != "#32770") return true;
                    _stage = command * 10 + 1;
                    GetWindowText(handle, text, text.Capacity);
                    if (text.ToString() != "选择工作目录") return true;
                    _stage = command * 10 + 2;
                    var button = GetDlgItem(handle, command);
                    if (button != 0 && !IsWindowEnabled(button)) return true;
                    if (PostMessage(handle, 0x0111, command, button))
                    {
                        _stage = command * 10 + 3;
                        posted = true;
                        timer.Stop();
                    }
                    return false;
                }, 0);
                timer.Start();
                var result = await BrowseDirectoryAsync(path);
                if (!posted || (command == 1 ? !string.Equals(path, result, StringComparison.OrdinalIgnoreCase) : result != null))
                {
                    _stage = command * 10 + 4;
                    return;
                }
            }
            _stage = 0;
        }
        catch (Exception) { _stage += 5; }
        finally { Close(); }
    }
}
