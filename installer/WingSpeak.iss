; WingSpeak - installer (Inno Setup 6), on the FluxOMT model.
; Built by:  bun run build      (ISCC /DAppVersion=x.y.z installer\WingSpeak.iss)
; Output:    dist\installer\WingSpeak-Setup-x.y.z.exe, the file attached to a GitHub release.
;
; Installs for the current user by default (no administrator rights, so the application can
; update itself); "for all users" remains possible from the first dialog.
; The application updates itself by running this installer with
;   /SILENT /NORESTART /RELAUNCH=WingSpeak.exe
; which closes the running application, replaces the files and starts it again.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\dist\app"
#endif
#ifndef OutputDir
  #define OutputDir "..\dist\installer"
#endif

[Setup]
; identifies the application across versions: never change it
AppId={{F4D1D65C-D415-488E-B7B2-00AF2B19A812}
AppName=WingSpeak
AppVersion={#AppVersion}
AppVerName=WingSpeak {#AppVersion}
AppPublisher=WingSpeak
AppPublisherURL=https://github.com/ElementV2/wingspeak
AppSupportURL=https://github.com/ElementV2/wingspeak/issues
AppUpdatesURL=https://github.com/ElementV2/wingspeak/releases
VersionInfoVersion={#AppVersion}
DefaultDirName={autopf}\WingSpeak
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=WingSpeak-Setup-{#AppVersion}
SetupIconFile=..\assets\app.ico
UninstallDisplayIcon={app}\WingSpeak.exe
UninstallDisplayName=WingSpeak
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; the running application is closed before its files are replaced
CloseApplications=force
RestartApplications=no

[Languages]
Name: "french"; MessagesFile: "compiler:Languages\French.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#SourceDir}\WingSpeak.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\WingSpeak"; Filename: "{app}\WingSpeak.exe"
Name: "{autodesktop}\WingSpeak"; Filename: "{app}\WingSpeak.exe"; Tasks: desktopicon

[Registry]
; "Lancer WingSpeak au démarrage de Windows" (set by the application): gone with the application
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueName: "WingSpeak"; ValueType: none; Flags: uninsdeletevalue dontcreatekey

[Run]
; installed by hand: offer to start it
Filename: "{app}\WingSpeak.exe"; Description: "{cm:LaunchProgram,WingSpeak}"; Flags: nowait postinstall skipifsilent
; update started by the application: start it again, as the user who ran it (never elevated)
Filename: "{app}\{code:RelaunchName}"; Flags: nowait runasoriginaluser; Check: ShouldRelaunch

[UninstallDelete]
; this machine's own files (WebView2 profile, its DLL, window preferences); the app's data in %APPDATA% stays
Type: filesandordirs; Name: "{localappdata}\WingSpeak"

[UninstallRun]
; the server runs without a window: stop it before removing its files
Filename: "{sys}\taskkill.exe"; Parameters: "/F /IM WingSpeak.exe"; Flags: runhidden; RunOnceId: "StopWingSpeak"

[Code]
// The executable named by /RELAUNCH=, only if it is ours.
function RelaunchName(Param: String): String;
var
  Name: String;
begin
  Name := ExpandConstant('{param:RELAUNCH|}');
  if CompareText(Name, 'WingSpeak.exe') = 0 then
    Result := Name
  else
    Result := '';
end;

function ShouldRelaunch: Boolean;
begin
  Result := WizardSilent and (RelaunchName('') <> '');
end;
