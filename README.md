# <img src="assets/FrameBack.png" width="40" alt=""> FrameBack

FrameBack 是一款面向 Windows x64 的工业通讯调试工具。你可以在同一个窗口里连接 Modbus TCP 和 Modbus RTU 设备，收发原始报文，切换到 PowerShell 或 CMD 检查本机网络和串口。

[下载 FrameBack 0.3.0（Windows x64）](https://github.com/Vyenkor/FrameBack/releases/download/v0.3.0/FrameBack-0.3.0-x64-Setup.exe)　[SHA-256 校验文件](https://github.com/Vyenkor/FrameBack/releases/download/v0.3.0/FrameBack-0.3.0-x64-Setup.exe.sha256)　[更新说明](https://github.com/Vyenkor/FrameBack/releases/tag/v0.3.0)

![FrameBack 连接本机 TCP 对端并读取保持寄存器](assets/frameback-tcp.png)

## 读取两个保持寄存器

以 Modbus TCP 为例，向单元标识为 `1` 的设备读取起始地址为 `0` 的两个保持寄存器。

1. 在启动页选择「TCP」，填写设备的 IPv4 地址和端口，创建会话并连接。
2. 在「原始十六进制」中粘贴以下完整请求，核对设备地址后点击「发送」。

   ```text
   00 01 00 00 00 06 01 03 00 00 00 02
   ```

3. 在报文区查看「接收」记录。如果设备返回以下报文，末尾的 `00 0C` 和 `00 01` 分别表示十进制的 12 和 1。

   ```text
   00 01 00 00 00 07 01 03 04 00 0C 00 01
   ```

使用 RTU 时，选择串口并核对串口参数。读取同样的寄存器时，输入 `01 03 00 00 00 02`，开启盾牌按钮自动追加 CRC-16/MODBUS。默认关闭时，软件按输入字节原样发送。

## 日常调试

| 任务 | 操作 |
| --- | --- |
| 组装请求 | 选择「读取」或「写入」，核对只读 HEX 预览。写入支持单个和多个线圈、保持寄存器。自定义功能码可在「原始十六进制」中直接发送。 |
| 连续采样 | 开启定时发送后立即发送第一条。上一条请求尚未结束时，下一条顺延。切换会话或断开连接会停止定时发送。 |
| 变量监控 | 在「变量」视图中配置读取变量、数据类型、字节序、比例和单位，按 200 至 60000 毫秒间隔持续轮询。变量表可保存为模板，或导入导出 CSV、Excel。 |
| 查看事务 | 展开查看请求、响应和寄存器值，支持 16、32、64 位整数、浮点和四种字节序。按功能码和结果筛选，导出 CSV。 |
| 排查数据变化 | 按时间、方向和报文内容组合筛选，选取两条报文，按字节偏移查看差异。双击历史报文可回填到发送区。常用报文可命名保存并重复填入。 |
| 切换设备和终端 | 用 `Ctrl+T` 新建标签页，`Ctrl+W` 关闭当前标签页。连接和终端进程仍会保留，右键侧栏可重命名、复制、保存常用会话或关闭会话。设置中可导入导出 JSON 配置。 |

## 安装与发布

在 Windows x64 上运行 `FrameBack-0.3.0-x64-Setup.exe`。标准包内含 .NET 10，已安装 WebView2 的电脑可直接使用。缺少 WebView2 时需要联网。安装包未签名。无网现场可按[打包说明](DEVELOPMENT.md)提前构建完整离线包。

正式工程从根目录的 `FrameBack.slnx` 打开。前端在 `web`，图标在 `assets`，安装脚本在 `installer`。安装包和 SHA-256 校验文件输出到 `release`。构建缓存和测试输出在 `artifacts`。

## 从源码启动

开发环境使用 Windows x64、PowerShell 7、.NET 10 SDK、Node.js 24、npm、Edge 和 WebView2 Runtime。在仓库根目录打开 PowerShell，依次执行以下命令。

```powershell
Set-Location web
npm ci
npm run build
Set-Location ..
dotnet run --project FrameBack.Desktop
```

## 验证与文档

0.3.0 已通过本机 TCP 对端收发测试。RTU 实机收发仍待接入串口对端验证，详见[串口验收步骤](acceptance/serial/验收步骤.md)。

- [操作说明、测试与打包](DEVELOPMENT.md)
- [MVP 产品设计](FrameBack-MVP产品设计.md)
- [产品技术栈](FrameBack-产品技术栈.md)
- [界面设计规范](DESIGN.md)

本项目采用 [MIT 许可证](LICENSE)。
