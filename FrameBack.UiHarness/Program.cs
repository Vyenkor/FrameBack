using FrameBack.Desktop;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

namespace FrameBack.UiHarness;

// Only the test executable creates an invisible, isolated instance of the
// real application window. The installed app has no test command-line mode.
internal static class Program
{
    private sealed class SilentWindow(string folder, string options, string? reference) : MainWindow
    {
        protected override bool ShowWithoutActivation => true;
        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
                return cp;
            }
        }
        protected override Task<CoreWebView2Environment> CreateEnvironment() =>
            CoreWebView2Environment.CreateAsync(userDataFolder: folder,
                options: RenderingOptions(options));
        protected override void DisplayError(string message) => Console.Error.WriteLine(message);

        protected override async void OnShown(EventArgs e)
        {
            if (reference is null)
            {
                base.OnShown(e);
                return;
            }
            // The visual reference runs in a second process and profile. Never
            // register the desktop bridge for the designer's original HTML.
            try
            {
                var file = Path.GetFullPath(reference);
                if (Path.GetFileName(file) != "FrameBack-Graphite.html" || !File.Exists(file))
                    throw new FileNotFoundException("Missing FrameBack reference.");
                var web = Controls.OfType<WebView2>().Single();
                await web.EnsureCoreWebView2Async(await CreateEnvironment());
                web.CoreWebView2.Settings.IsWebMessageEnabled = false;
                web.CoreWebView2.Settings.AreHostObjectsAllowed = false;
                web.CoreWebView2.Profile.PreferredColorScheme = CoreWebView2PreferredColorScheme.Light;
                web.CoreWebView2.NewWindowRequested += (_, args) => args.Handled = true;
                web.CoreWebView2.Navigate(new Uri(file).AbsoluteUri);
                await Task.Run(Console.ReadLine);
            }
            catch (Exception ex) { DisplayError(ex.Message); }
            if (!IsDisposed) Close();
        }
    }

    [STAThread]
    private static void Main(string[] args)
    {
        if (args is ["--test-folder", var path])
        {
            try { FolderProbe.Run(path); }
            catch (Exception) { Environment.ExitCode = 4; }
            return;
        }
        ApplicationConfiguration.Initialize();
        Console.OutputEncoding = System.Text.Encoding.UTF8;
        using var form = new SilentWindow(args[2], args[3], args.Length > 4 ? args[4] : null)
        {
            ShowInTaskbar = false,
            Opacity = 0,
            StartPosition = FormStartPosition.Manual,
            Location = new Point(-24000, -24000)
        };
        form.Load += (_, _) =>
        {
            var work = Screen.FromHandle(form.Handle).WorkingArea;
            Console.WriteLine($"DEFAULT {form.ClientSize.Width} {form.ClientSize.Height} {form.DeviceDpi} {work.Width} {work.Height}");
            if (args[0] == "0") return;
            var size = new Size(int.Parse(args[0]), int.Parse(args[1]));
            // WebView2 can render at a different DPI than the host monitor.
            // Match the window minimum to the requested scale for both surfaces.
            const string prefix = "--force-device-scale-factor=";
            var option = args[3].Split(' ').SingleOrDefault(x => x.StartsWith(prefix, StringComparison.Ordinal));
            if (option is not null)
            {
                var scale = double.Parse(option[prefix.Length..], System.Globalization.CultureInfo.InvariantCulture);
                var border = form.Size - form.ClientSize;
                form.MinimumSize = new Size((int)Math.Ceiling(640 * scale), (int)Math.Ceiling(480 * scale)) + border;
            }
            form.Size = size + (form.Size - form.ClientSize);
        };
        var web = form.Controls.OfType<WebView2>().Single();
        web.CoreWebView2InitializationCompleted += (_, e) =>
        {
            Console.WriteLine($"WEBVIEW {e.IsSuccess} {e.InitializationException?.Message}");
            if (!e.IsSuccess) return;
            web.CoreWebView2.ProcessFailed += (_, args) => Console.Error.WriteLine(
                $"{args.ProcessFailedKind} {args.Reason} {args.ExitCode} {args.ProcessDescription}");
            web.CoreWebView2.NavigationCompleted += (_, args) =>
            {
                Console.WriteLine($"PAGE {args.IsSuccess} {web.CoreWebView2.Source}");
                // Capture the app's final text menu without opening a system popup.
                web.CoreWebView2.ContextMenuRequested += (_, menu) =>
                {
                    Console.WriteLine("MENU " + string.Join(",", menu.MenuItems.Select(item => item.Name)));
                    menu.Handled = true;
                };
            };
        };
        form.Shown += (_, _) =>
        {
            Console.WriteLine($"READY {form.ClientSize.Width}x{form.ClientSize.Height}");
            Console.WriteLine($"TOP_INSET {web.PointToScreen(Point.Empty).Y - form.Top}");
        };
        form.Resize += (_, _) =>
        {
            if (form.WindowState == FormWindowState.Minimized) Console.WriteLine("MINIMIZED");
            if (form.WindowState == FormWindowState.Maximized)
            {
                var client = form.RectangleToScreen(form.ClientRectangle);
                Console.WriteLine($"MAXIMUM {client.X} {client.Y} {client.Width} {client.Height} {form.Bounds}");
            }
        };
        Application.Run(form);
    }
}
