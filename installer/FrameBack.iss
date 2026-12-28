#ifndef AppVersion
  #define AppVersion GetEnv('FRAMEBACK_VERSION')
#endif
#ifndef PublishDir
  #define PublishDir GetEnv('FRAMEBACK_PUBLISH_DIR')
#endif
#ifndef RuntimePath
  #define RuntimePath GetEnv('FRAMEBACK_RUNTIME_PATH')
#endif
#ifndef IconPath
  #define IconPath GetEnv('FRAMEBACK_ICON_PATH')
#endif

#define RuntimeName ExtractFileName(RuntimePath)

[Setup]
AppId={{C4289E90-6491-4EA7-B424-EB54394AA582}
AppName=FrameBack
AppVersion={#AppVersion}
AppPublisher=FrameBack
DefaultDirName={localappdata}\Programs\FrameBack
DefaultGroupName=FrameBack
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=commandline
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=.
OutputBaseFilename=FrameBack-{#AppVersion}-x64-Setup
SetupIconFile={#IconPath}
UninstallDisplayIcon={app}\FrameBack.exe
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
DisableProgramGroupPage=yes
Uninstallable=yes

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "快捷方式："; Flags: unchecked

[Files]
Source: "{#RuntimePath}"; Flags: dontcopy nocompression
Source: "{#PublishDir}\*"; DestDir: "{app}"; Excludes: "Agent,Agent\*,*.pdb,Microsoft.Web.WebView2.*.xml"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\FrameBack"; Filename: "{app}\FrameBack.exe"; IconFilename: "{app}\FrameBack.exe"
Name: "{autodesktop}\FrameBack"; Filename: "{app}\FrameBack.exe"; IconFilename: "{app}\FrameBack.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\FrameBack.exe"; Description: "启动 FrameBack"; Flags: nowait postinstall skipifsilent

[Code]
const
  RuntimeClient = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

function HasRuntimeVersion(const RootKey: Integer; const Key: String): Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(RootKey, Key, 'pv', Version) and
    (Version <> '') and (Version <> '0.0.0.0');
end;

function IsWebView2RuntimeInstalled: Boolean;
begin
  Result := HasRuntimeVersion(HKLM, 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\' + RuntimeClient) or
    HasRuntimeVersion(HKLM, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\' + RuntimeClient) or
    HasRuntimeVersion(HKCU, 'Software\Microsoft\EdgeUpdate\Clients\' + RuntimeClient);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ExitCode: Integer;
begin
  Result := '';
  if IsWebView2RuntimeInstalled then
  begin
    Log('WebView2 detected. Skipping runtime installer.');
    Exit;
  end;
  Log('Installing WebView2 using {#RuntimeName}.');
  ExtractTemporaryFile('{#RuntimeName}');
  if not Exec(ExpandConstant('{tmp}\{#RuntimeName}'),
              '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, ExitCode) then
    Result := '无法启动 WebView2 安装程序。' + SysErrorMessage(ExitCode)
  else if not IsWebView2RuntimeInstalled then
    Result := 'WebView2 安装未完成，请检查网络和安装权限，或使用离线安装包。返回码 ' + IntToStr(ExitCode);
end;
