# 轻量通讯助手

Windows x64 桌面程序，使用 .NET Framework 4.8 和 Microsoft Edge WebView2 Runtime。解压完整的 `LightComm-win-x64.zip`，保留同目录 DLL，运行 `LightComm.exe`。

1. TCP 主站填设备 IPv4 和端口，点击连接。RTU 主站选择系统串口并核对波特率、数据位、校验位和停止位，点击打开串口。
2. 原始报文直接粘贴完整 HEX，点击纸飞机发送一次。TCP 报文头和 RTU 校验均按输入保留。辅助组帧可根据功能码和参数生成标准帧。
3. 向上箭头是发送，向下箭头是接收。2 秒内无数据提示超时。程序不自动重发。发送前核对目标和报文，写入超时后先读取设备状态。

每个会话保留最近 2000 条记录。程序持续接收数据。标准 Modbus TCP 优先按长度拆分，其他字节流按接收间隔分行。自定义报文的一行不一定对应设备的一次发送。

## 构建与验证

在 Windows x64 上使用 PowerShell 7。需要 .NET Framework 4.8、WebView2 Runtime 和 NuGet 本地缓存中的 Microsoft.Web.WebView2 1.0.4078.44。首次构建可在临时 .NET 项目中执行 `dotnet add package Microsoft.Web.WebView2 --version 1.0.4078.44` 还原依赖。

运行 `./build.ps1 -Test` 构建程序并执行文档检查和本机 TCP 集成测试。测试不打开现场串口。输出在 `Agent\Codex\LightComm` 及同级压缩包。界面内嵌于程序，需用桌面程序运行。
