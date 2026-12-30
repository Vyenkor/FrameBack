using System.Runtime.InteropServices;
using System.Text.Json;
using FrameBack.Bridge;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace FrameBack.Desktop;

public class MainWindow : Form
{
    private readonly WebView2 _web = new() { Dock = DockStyle.Fill };
    private readonly DesktopBridge _bridge;
    private bool _closing;
    private bool _released;
    private bool _ready;

    public MainWindow()
    {
        Text = "FrameBack";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96, 96);
        BackColor = _web.DefaultBackgroundColor = Color.FromArgb(237, 238, 240);
        Controls.Add(_web);
        _bridge = new(Post, action => BeginInvoke(() => WindowAction(action)), BrowseDirectoryAsync);
    }

    // Defer modal UI until WebView2 has returned from WebMessageReceived.
    protected Task<string?> BrowseDirectoryAsync(string initialDirectory) => InvokeAsync(() =>
    {
        if (_closing) return null;
        using var dialog = new FolderBrowserDialog
        {
            InitialDirectory = initialDirectory,
            AddToRecent = false,
            Description = "选择工作目录",
            UseDescriptionForTitle = true
        };
        return dialog.ShowDialog(this) == DialogResult.OK ? dialog.SelectedPath : null;
    });

    protected override void OnLoad(EventArgs e)
    {
        // Measure after the OS has created the captionless frame on its actual
        // monitor. Before handle creation WinForms estimates a stock title bar.
        var work = Screen.FromHandle(Handle).WorkingArea;
        var border = Size - ClientSize;
        var gutter = LogicalToDeviceUnits(24);
        MinimumSize = LogicalToDeviceUnits(new Size(640, 480)) + border;
        Size = border + new Size(Math.Min(LogicalToDeviceUnits(1280), work.Width - border.Width - gutter),
            Math.Min(LogicalToDeviceUnits(800), work.Height - border.Height - gutter));
        if (StartPosition == FormStartPosition.CenterScreen)
            Location = new Point(work.Left + (work.Width - Width) / 2, work.Top + (work.Height - Height) / 2);
        base.OnLoad(e);
    }

    // Keep the OS sizing border, system menu and maximize bounds. The 52 px
    // WebView caption supplies drag regions and the three window commands.
    protected override CreateParams CreateParams
    {
        get
        {
            const int wsCaption = 0x00C00000;
            var cp = base.CreateParams;
            cp.Style &= ~wsCaption;
            return cp;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MinMaxInfo
    {
        public Point Reserved, MaxSize, MaxPosition, MinTrackSize, MaxTrackSize;
    }

    private bool _restoring;
    private int _reclaimedTop;

    protected override void SetBoundsCore(int x, int y, int width, int height, BoundsSpecified specified)
    {
        // WinForms restores the standard frame a second time after Windows
        // has already restored the correct bounds. Ignore only that delta.
        if (_restoring && width == Width && height == Height + _reclaimedTop)
            height = Height;
        base.SetBoundsCore(x, y, width, height, specified);
    }

    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr hwnd);

    protected override void WndProc(ref Message m)
    {
        // WS_THICKFRAME reserves a full sizing strip above a captionless
        // window on Windows 10. Extend the client to the very top, but keep
        // the system's off-screen inset when maximized.
        const int wmNcCalcSize = 0x0083;
        if (m.Msg == wmNcCalcSize && m.LParam != IntPtr.Zero)
        {
            // Both RECT and NCCALCSIZE_PARAMS begin with the proposed RECT.
            var top = Marshal.ReadInt32(m.LParam, sizeof(int));
            base.WndProc(ref m);
            if (!IsZoomed(m.HWnd))
            {
                _reclaimedTop = Math.Max(0, Marshal.ReadInt32(m.LParam, sizeof(int)) - top);
                Marshal.WriteInt32(m.LParam, sizeof(int), top);
            }
            return;
        }
        const int wmSize = 0x0005;
        const int wmWindowPosChanged = 0x0047;
        if (!_restoring && (m.Msg == wmWindowPosChanged || (m.Msg == wmSize && m.WParam == IntPtr.Zero)))
        {
            _restoring = true;
            try { base.WndProc(ref m); }
            finally { _restoring = false; }
            return;
        }
        base.WndProc(ref m);
        const int wmGetMinMaxInfo = 0x0024;
        if (m.Msg != wmGetMinMaxInfo || m.LParam == IntPtr.Zero) return;

        // A resizable window without WS_CAPTION defaults to the full monitor.
        // Preserve Windows' invisible sizing border while excluding the taskbar.
        var monitor = Screen.FromHandle(m.HWnd);
        var work = monitor.WorkingArea;
        var info = Marshal.PtrToStructure<MinMaxInfo>(m.LParam);
        var dx = Math.Max(0, -info.MaxPosition.X);
        var dy = Math.Max(0, -info.MaxPosition.Y);
        info.MaxPosition = new Point(work.Left - monitor.Bounds.Left - dx, work.Top - monitor.Bounds.Top - dy);
        info.MaxSize = new Point(work.Width + 2 * dx, work.Height + 2 * dy);
        Marshal.StructureToPtr(info, m.LParam, false);
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        try
        {
            var root = Path.Combine(AppContext.BaseDirectory, "wwwroot");
            if (!File.Exists(Path.Combine(root, "index.html")))
            {
                ShowError("未找到界面文件，请重新安装 FrameBack。");
                return;
            }
            var environment = await CreateEnvironment();
            if (_closing) return;
            await _web.EnsureCoreWebView2Async(environment);
            if (_closing) return;
            var core = _web.CoreWebView2;
            _web.AllowExternalDrop = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDefaultScriptDialogsEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.ContextMenuRequested += (_, args) =>
            {
                // Keep standard text editing, without browser navigation, web
                // searches, or facilities for saving the local application page.
                var menu = args.MenuItems;
                for (var i = menu.Count - 1; i >= 0; i--)
                    if (menu[i].Name is not ("undo" or "redo" or "cut" or "copy" or "paste" or "selectAll")
                        || (menu[i].Name == "selectAll" && !args.ContextMenuTarget.IsEditable))
                        menu.RemoveAt(i);
                args.Handled = menu.Count == 0;
            };
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsPinchZoomEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsBuiltInErrorPageEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsNonClientRegionSupportEnabled = true;
            core.Profile.PreferredColorScheme = CoreWebView2PreferredColorScheme.Light;
            core.SetVirtualHostNameToFolderMapping(Origin.Host, root, CoreWebView2HostResourceAccessKind.Deny);
            core.NavigationStarting += (_, args) => args.Cancel = _ready || !Origin.Trusted(args.Uri);
            core.FrameNavigationStarting += (_, args) => args.Cancel = true;
            core.NewWindowRequested += (_, args) => args.Handled = true;
            core.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
            core.DownloadStarting += (_, args) =>
            {
                // Only workspace-generated CSV, Excel and JSON exports can use WebView2's download UI.
                var file = Path.GetFileName(args.ResultFilePath);
                var allowed = System.Text.RegularExpressions.Regex.IsMatch(file,
                    @"^FrameBack(?:-[0-9]+\.csv|配置-[0-9]+\.json|变量表-[0-9]+\.(?:csv|xlsx))$");
                args.Cancel = !Origin.Trusted(core.Source)
                    || !args.DownloadOperation.Uri.StartsWith("blob:https://frameback.local/", StringComparison.Ordinal)
                    || !allowed;
            };
            core.ProcessFailed += (_, args) =>
            {
                if (args.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited
                    or CoreWebView2ProcessFailedKind.RenderProcessExited)
                    ShowError("界面进程已退出，请重新打开 FrameBack。");
            };
            core.WebMessageReceived += Receive;
            core.NavigationCompleted += (_, args) =>
            {
                if (_closing || _ready) return;
                if (!args.IsSuccess || !Origin.Trusted(core.Source))
                {
                    ShowError("界面加载失败，请重新安装 FrameBack。");
                    return;
                }
                _ready = true;
                PublishWindowState();
                if (ActiveForm == this) _web.Focus();
            };
            core.Navigate(Origin.Page);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            ShowError("未找到 WebView2 运行时，请重新运行 FrameBack 安装程序。");
        }
        catch (Exception ex) when (!_closing)
        {
            ShowError("无法打开 FrameBack。" + Environment.NewLine + ex.Message);
        }
        catch (Exception) when (_closing) { }
    }

    // The first accelerated layer promotion can stall longer than the entire
    // 140 ms fold. Keep software compositing local to FrameBack's WebView.
    protected static CoreWebView2EnvironmentOptions RenderingOptions(string extra = "") =>
        new(("--disable-gpu-compositing " + extra).TrimEnd());

    protected virtual Task<CoreWebView2Environment> CreateEnvironment()
    {
        var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "FrameBack", "WebView2");
        return CoreWebView2Environment.CreateAsync(userDataFolder: profile, options: RenderingOptions());
    }

    private async void Receive(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (_closing || !Origin.Trusted(e.Source) || !Origin.Trusted(_web.CoreWebView2.Source)) return;
        try { await _bridge.DispatchAsync(e.Source, e.WebMessageAsJson); }
        catch (Exception ex)
        {
            ShowError("通讯服务已停止。" + Environment.NewLine + ex.Message);
        }
    }

    private void Post(string json)
    {
        if (_closing || !IsHandleCreated) return;
        try
        {
            BeginInvoke(() =>
            {
                var core = _web.CoreWebView2;
                if (_closing || core is null || !Origin.Trusted(core.Source)) return;
                core.PostWebMessageAsJson(json);
            });
        }
        catch (InvalidOperationException) when (_closing || IsDisposed) { }
    }

    private void WindowAction(string action)
    {
        if (_closing) return;
        switch (action)
        {
            case "close": Close(); break;
            case "minimize": WindowState = FormWindowState.Minimized; break;
            case "maximize": WindowState = WindowState == FormWindowState.Maximized
                ? FormWindowState.Normal : FormWindowState.Maximized; break;
        }
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        if (_ready) PublishWindowState();
    }

    private void PublishWindowState() => Post(JsonSerializer.Serialize(new
    {
        type = "window", maximized = WindowState == FormWindowState.Maximized
    }));

    private void ShowError(string message)
    {
        if (_closing) return;
        BeginInvoke(() =>
        {
            if (_closing) return;
            DisplayError(message);
            Close();
        });
    }

    protected virtual void DisplayError(string message) =>
        MessageBox.Show(this, message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);

    protected override async void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (_released) return;
        e.Cancel = true;
        if (_closing) return;
        _closing = true;
        Hide();
        try { await _bridge.DisposeAsync(); }
        finally
        {
            _web.Dispose();
            _released = true;
            BeginInvoke(Close);
        }
    }
}
