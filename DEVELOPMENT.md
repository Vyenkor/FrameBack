# FrameBack 0.3.0

FrameBack 在 Windows x64 上提供 Modbus TCP、Modbus RTU、PowerShell 和 CMD 四类会话。启动时没有会话，历史会话在本机保留 30 条配置和打开时间。退出时清空报文、草稿和命令。侧边栏、动效偏好、常用会话、常用报文和变量表模板保存在本机 WebView2 用户配置中。

## 标签与终端

启动页直接打开对应参数，侧栏加号先选类型。点击底部齿轮调整动效，或导出、导入包含常用会话、常用报文和变量表模板的 JSON 配置。Ctrl+T 新建标签页。切换标签时侧栏同步选中，历史会话按最后使用时间排列。Ctrl+W 关闭标签页，连接和进程保留。右键侧栏项可重命名、复制会话、保存常用会话或关闭会话，也可在该项按 Delete 结束会话。复制会话保留连接参数、输入草稿和变量配置，但不复制报文记录或实时连接。

PowerShell 和 CMD 以当前用户身份执行本机命令。工作目录默认指向软件目录，可输入路径、选择文件夹或恢复默认。长路径悬停查看原文。按 Enter 提交单行命令，上下键调用历史，「清屏」只清显示。可运行无需交互输入的命令和脚本。CMD 使用本机代码页，字符无法表示时请使用 PowerShell。命令执行中点击「停止终端」会结束当前进程及子进程，再次执行需新建终端。

## 连接与发送

1. 安装后打开 FrameBack，在启动页选择 TCP 或 RTU，填写参数并点击「创建」。协议在创建后固定。
2. TCP 填写设备 IPv4 地址和端口，点击「连接」。RTU 选择 Windows 识别到的串口，核对波特率、数据位、校验位和停止位，点击「打开串口」。按钮变为「关闭串口」表示本机已取得端口，设备应答以接收记录为准。
3. 在「原始十六进制」里输入连续或按字节分隔的 HEX。软件按输入的字节顺序发送，保留前导零。默认手动填写 TCP 报文头或 RTU 校验码。需要自动补齐 CRC 时打开盾牌按钮，已有正确校验码的报文保持原样。要自动组帧，选择「读取」或「写入」。
4. 核对目标、完整报文和写入值，再点击「发送」或按 Ctrl+Enter。键盘操作时先聚焦发送按钮，再按 Enter 或空格。每次确认只发送一次，等待回复期间锁定当前会话的请求。
5. 对照带有毫秒时间戳的发送和接收记录。写出后等待 3 秒，超时只追加事件。标准写操作超时后先手动读取核对。收到迟到数据仍保留原文，无法区分新旧请求时按提示重新连接。

「辅助组帧」的 01、02、03、04 用于读取，05、06 用于单项写入，0F、10 用于批量写入。批量写入在线圈值或寄存器值中用逗号分隔十进制整数，数量由列表长度确定。起始地址从 0 计。输入参数后自动生成只读 HEX 预览，提示输入有误时，修正草稿后再发送。原始报文允许自定义功能码。

在报文区向上翻阅或选中文字时，接收新数据会保留阅读位置。点击下箭头回到最新记录。拖动发送卡片上沿调整高度，双击还原。关闭会话或退出应用会释放连接并丢弃该会话的草稿和记录。

## 报文工具

- 在「事务」中展开一行，核对请求、响应和寄存器值。寄存器支持 16、32、64 位整数、浮点、十六进制和二进制，并可选择大端、字交换、字节交换或小端。点击地址可修改连接参数并重新连接。Ctrl+F 搜索，点击「导出」保存筛选结果。
- 在「原始帧」表头按时间片段、方向和连续字节筛选。拖动分隔线调整列宽，双击还原。选择「对比」，选两条报文并点击「查看差异」，按偏移量核对「差异」或「全部」。
- 双击历史原文填入原始报文，5 秒内可撤销。「报文」弹窗保存并复用常用 HEX 报文。「转换」支持 HEX、ASCII、十进制和二进制，点击「填入原始报文」后再手动发送。
- 「定时发送」接受 100 至 60000 毫秒和 1 至 1000 次。点击「开始」后立即发送。上一条未结束时顺延。切换会话、点击停止或断开连接会取消后续请求，已写出的字节保留在记录中。请先核对写入目标、数值和次数。
- 在报文视图选择「变量」配置读取变量。每行设置站号或单元、01 至 04 功能、地址、数据类型、字节序、比例和单位。轮询间隔为 200 至 60000 毫秒。点击「开始」后按行依次读取，值变化时高亮。变量监控运行时手动发送和定时发送禁用，断开连接或关闭会话会停止轮询。「变量表」弹窗保存命名模板，并支持 CSV、Excel 导入导出；文件列为启用、名称、单元/站号、功能码、地址、数据类型、字节序、比例和单位。

## 工程

| 路径 | 作用 |
|---|---|
| [FrameBack.slnx](./FrameBack.slnx) | 桌面应用、通讯模块和测试工程 |
| [FrameBack.Desktop](./FrameBack.Desktop) | WinForms 窗口、系统缩放、WebView2 本地页面及生命周期 |
| [web](./web) | Vue 3 和 TypeScript 界面，Vite 构建至 `dist` |
| [FrameBack.Bridge](./FrameBack.Bridge) | 来源、命令、会话、连接标识、草稿版本校验和本机终端进程 |
| [FrameBack.Protocol](./FrameBack.Protocol) | HEX、TCP 报文头、RTU CRC16 和八种请求的双向转换 |
| [FrameBack.Transport](./FrameBack.Transport) | Socket、SerialPort、异步收发、分段处理和回复匹配 |
| [installer](./installer) | Windows 安装包、内嵌运行时校验和安装版实测 |
| [FrameBack.UiHarness](./FrameBack.UiHarness) | 隐藏的桌面测试窗口，仅用于开发验证 |
| [串口验收步骤](./acceptance/serial/验收步骤.md) | 使用独立对端核对 RTU 实际收发、占用、超时及拔出 |

桌面端只接受 `https://frameback.local/index.html` 的通讯命令。该地址映射到安装目录的 `wwwroot`，不启动 HTTP 服务。前端修改会生成新的草稿版本，原生端核对会话、连接标识、版本及完整字节，并在首次发送时消费该版本。TCP 部分写入失败只记录已确认的前缀。串口写入失败且无法确认长度时，记录失败原因，不推算字节数。接收按底层实际读取记录，分段或合并读取均保留原文。

## 构建与验证

开发环境使用 Windows x64、PowerShell 7、.NET 10 SDK、Node.js 24、npm、Edge 和 WebView2 Runtime。在当前目录运行下列命令。首次构建需要获取 NuGet 和 npm 依赖。完整工作区可执行原型对照测试。通过 git archive 导出的源码不含 Agent，自动跳过依赖原型的校验。安装程序构建脚本会获取并检查 Inno Setup 和微软 WebView2 安装程序的数字签名。标准包内置微软引导程序，缺少 WebView2 时联网安装。无网电脑使用离线包。两种安装包都包含 .NET 10 桌面运行时。

在仓库根目录执行打包命令。标准包和离线包分别生成校验文件。参数 `-Offline` 只控制构建机使用本地缓存，`-BundleWebView2` 决定安装包是否携带完整 WebView2。

```powershell
.\installer\Build-FrameBack.ps1
.\installer\Verify-FrameBackPackage.ps1
.\installer\Build-FrameBack.ps1 -BundleWebView2
.\installer\Verify-FrameBackPackage.ps1 -BundleWebView2
```

```powershell
# 构建 Release，运行单元、桌面、原型和界面对照测试
pwsh -NoProfile -File .\Test-FrameBack.ps1

# 额外构建 Windows x64 安装包并校验内容
pwsh -NoProfile -File .\Test-FrameBack.ps1 -BuildInstaller

# 缓存完备后，离线复跑并静默验证安装、启动、TCP 和卸载
pwsh -NoProfile -File .\Test-FrameBack.ps1 -Offline -BuildInstaller -InstallCycle
```

已安装旧版时，用 .\installer\Test-InstallCycle.ps1 -Isolated 验证相同的发布文件。测试版使用独立的安装标识和临时目录，不创建快捷方式。

原生文件夹选择验证在 Windows 独立桌面运行，核对包含中文和空格的工作目录及取消结果。安装验证在专用子目录运行。检测到已有 FrameBack 安装、无法隔离的进程或同名快捷方式时会退出，避免改动现有安装。该验证要求本机已有 WebView2。缺少运行时的电脑需分别验证标准包联网安装和离线包断网安装，并确认首次启动。

安装包和校验文件位于 `release`，测试汇总、对照页、截图和双端记录位于 `artifacts\verification`。界面对照使用独立配置的两个 WebView2 窗口，原型保持 `806fa0d` 原文件。只在参考窗口填入与实测一致的端点、时间和报文。两侧通过软件渲染逐像素比对共享区域。常规桌面尺寸 1280 × 800、1024 × 720 各覆盖 100%、125%、150% 缩放，另在 100% 下核对原型截图尺寸 906 × 905 和 1333 × 905。对照页标出窗口按钮和已移除的场景选项。弹窗等静帧对照使用「关闭动效」，在与正式版相同的 WebView2 软件合成设置下另验按压、悬停、过渡曲线及关键帧。1,000 次 TCP 回环结束后，先测报文区首次收放，再测侧栏和其他区域。帧间隔写入 timer-1000.json 的 folds 字段。

定时发送的边界测试会在回环连接上按 100 毫秒间隔执行 1000 次读取，逐条核对 2000 行收发记录及筛选结果。实测间隔受调度和回复耗时影响，结果写入 `timer-1000.json`。

自动化测试只访问本机回环地址，读取系统串口清单，并在 Windows 设备命名空间确认端口不存在后检验打开失败。测试不会打开清单中的设备。串口对端工具只在显式传入端口和日志路径后打开指定串口，独立于桌面应用和安装包。

产品边界见 [MVP 产品设计](./FrameBack-MVP产品设计.md)，界面以 [DESIGN.md](./DESIGN.md) 和 完整工作区内的 FrameBack-Graphite.html 为准。实现参照微软的 [WebView2 本地内容](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/working-with-local-content)、[安全建议](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security)及[运行时分发](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)说明。

## GitHub 自动打包

在 Actions 中选择 Windows x64，点击 Run workflow 即可试打包。完成后在该次运行的 Artifacts 下载 FrameBack-x64。手动运行不会发布。

正式发布时，同步桌面端、前端和安装脚本版本。从公开 main 的干净提交推送对应的 v主版本.次版本.修订号 标签。工作流校验标签、构建安装包并运行前端和 .NET 测试。通过后复核 SHA-256 并创建 GitHub Release。原型对照、隔离安装和实机串口验收在本地进行。
