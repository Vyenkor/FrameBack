using System;
using System.IO;
using System.IO.Ports;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

public class App : Form {
    public readonly WebView2 View=new WebView2 { Dock=DockStyle.Fill, AllowExternalDrop=false };
    readonly JavaScriptSerializer json=new JavaScriptSerializer();
    readonly Dictionary<int,Transport> links=new Dictionary<int,Transport>();
    public App() {
        Text="轻量通讯助手";
        Width=1280; Height=820; MinimumSize=new System.Drawing.Size(820,600);
        StartPosition=FormStartPosition.CenterScreen;
        Controls.Add(View);
        FormClosing+=(s,e)=>{foreach(var link in links.Values)link.Close();};
    }
    public async System.Threading.Tasks.Task Init() {
        var folder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"LightComm","WebView2");
        var env=await CoreWebView2Environment.CreateAsync(null,folder);
        await View.EnsureCoreWebView2Async(env);
        var core=View.CoreWebView2;
        core.Settings.AreDevToolsEnabled=false;
        core.Settings.AreDefaultContextMenusEnabled=false;
        core.Settings.AreBrowserAcceleratorKeysEnabled=false;
        core.Settings.AreHostObjectsAllowed=false;
        bool initial=true;
        core.NavigationStarting+=(s,e)=> {e.Cancel=!initial;initial=false;};
        core.NewWindowRequested+=(s,e)=>e.Handled=true;
        core.WebMessageReceived+=(s,e)=> {
            if(e.Source!="about:blank")return;
            var cmd=json.Deserialize<Request>(e.WebMessageAsJson);
            if(cmd.op=="ports") {
                core.PostWebMessageAsJson(json.Serialize(new {kind="ports",ports=SerialPort.GetPortNames()}));
                return;
            }
            int id=cmd.id;
            Transport link;
            links.TryGetValue(id,out link);
            if(cmd.op=="open" && link==null) {
                link=new Transport(cmd,(kind,value)=>{
                    if(IsDisposed||!IsHandleCreated)return;
                    try { BeginInvoke((Action)(()=>{
                        if(IsDisposed||!links.ContainsKey(id)||links[id]!=link)return;
                        if(kind=="closed")links.Remove(id);
                        core.PostWebMessageAsJson(json.Serialize(new {id,kind,value}));
                    })); } catch(InvalidOperationException) {}
                });
                links.Add(id,link);
                link.Start();
            } else if(link!=null) {
                if(cmd.op=="close")link.Close();
                if(cmd.op=="send") {
                    try {link.Send(cmd.hex);}
                    catch(Exception ex) {core.PostWebMessageAsJson(json.Serialize(new {id,kind="failed",value=ex.Message}));}
                }
            }
        };
        using(var file=new StreamReader(typeof(App).Assembly.GetManifestResourceStream("ui.html")))
            core.NavigateToString(file.ReadToEnd());
    }
    [STAThread] public static void Main() {
        Application.EnableVisualStyles();
        var app=new App();
        app.Shown+=async (s,e)=>{
            try { await app.Init(); }
            catch(Exception ex){MessageBox.Show("请检查 WebView2 运行环境。\n"+ex.Message,app.Text);app.Close();}
        };
        Application.Run(app);
    }
}
