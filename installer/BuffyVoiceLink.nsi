; Buffy Voice + VoiceBuffy Link one-file installer.
; Build with installer/build_link_installer.sh. The script expects this layout:
;   buffy-voice\        patch.cjs, voice-inject.js, voice-bridge-main.js
;   voicebuffy-link\    patch-voicebuffy.cjs, buffy_bridge.py, buffy_reply.py, speech_io.py
;   close-app.ps1       closes an app by its install folder

Unicode true

!ifndef OUTFILE
  !define OUTFILE "Buffy-Voice-Setup.exe"
!endif

!define APP_NAME "Buffy Voice"
!define APP_VERSION "3.0.0"

Name "${APP_NAME} Setup"
OutFile "${OUTFILE}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails nevershow
ShowUnInstDetails nevershow

!include "MUI2.nsh"
!include "LogicLib.nsh"

Var FB
Var VB
Var RUN
Var NODE
Var BUN

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Install two-way voice for Buffy Desktop"
!define MUI_WELCOMEPAGE_TEXT "This installs Buffy Voice and VoiceBuffy Link for your Windows account.$\r$\n$\r$\nBuffy Voice connects Freebuff Desktop to VoiceBuffy. You talk in VoiceBuffy and hear Buffy's answer in the Sol voice.$\r$\n$\r$\nYou need Freebuff Desktop and VoiceBuffy on this PC first. No API key. No payment.$\r$\n$\r$\nSetup closes both apps, installs the two patches, and starts both apps again.$\r$\n$\r$\nIf Windows says Windows protected your PC, click More info, then Run anyway.$\r$\n$\r$\nClick Next to install."
!insertmacro MUI_PAGE_WELCOME

!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_TITLE "Two-way voice is ready"
!define MUI_FINISHPAGE_TEXT "Buffy Voice and VoiceBuffy Link are installed.$\r$\n$\r$\n1. In Freebuff Desktop, click Buffy in the left sidebar. Keep the message box empty.$\r$\n2. Open VoiceBuffy.$\r$\n3. Hold Space, speak, then let go.$\r$\n$\r$\nBuffy's answer is spoken in the Sol voice.$\r$\n$\r$\nLook at the bottom-right corner of Freebuff Desktop. A small pill should say: Buffy voice: on."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION "LaunchApps"
!define MUI_FINISHPAGE_RUN_TEXT "Start Freebuff Desktop and VoiceBuffy now"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_LANGUAGE "English"

VIProductVersion "3.0.0.0"
VIAddVersionKey /LANG=1033 "ProductName" "Buffy Voice"
VIAddVersionKey /LANG=1033 "FileDescription" "Buffy Voice Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" ""

!macro CheckFB Path
  ${If} $FB == ""
  ${AndIf} ${FileExists} "${Path}\resources\app.asar"
    StrCpy $FB "${Path}"
  ${EndIf}
!macroend

!macro CheckVB Path
  ${If} $VB == ""
  ${AndIf} ${FileExists} "${Path}\app.py"
  ${AndIf} ${FileExists} "${Path}\buffy_reply.py"
    StrCpy $VB "${Path}"
  ${EndIf}
!macroend

Function FindFreebuff
  StrCpy $FB ""
  !insertmacro CheckFB $LOCALAPPDATA\Programs\@codebufffreebuff-desktop
  !insertmacro CheckFB $LOCALAPPDATA\Programs\Freebuff
  !insertmacro CheckFB $LOCALAPPDATA\Programs\freebuff
  !insertmacro CheckFB $LOCALAPPDATA\Programs\freebuff-desktop
  !insertmacro CheckFB $LOCALAPPDATA\Programs\@codebuff\freebuff-desktop
  !insertmacro CheckFB $PROGRAMFILES64\Freebuff
  !insertmacro CheckFB $PROGRAMFILES32\Freebuff

  ; One level deeper in the user's Programs folder: names with freebuff first.
  ${If} $FB == ""
    FindFirst $0 $1 "$LOCALAPPDATA\Programs\*freebuff*"
    fb_scan_named:
      StrCmp $1 "" fb_scan_named_done
      ${If} ${FileExists} "$LOCALAPPDATA\Programs\$1\resources\app.asar"
        StrCpy $FB "$LOCALAPPDATA\Programs\$1"
        Goto fb_scan_named_done
      ${EndIf}
      FindNext $0 $1
      Goto fb_scan_named
    fb_scan_named_done:
    FindClose $0
  ${EndIf}

  ${If} $FB == ""
    FindFirst $0 $1 "$LOCALAPPDATA\Programs\@codebuff\*"
    fb_scan_codebuff:
      StrCmp $1 "" fb_scan_codebuff_done
      ${If} ${FileExists} "$LOCALAPPDATA\Programs\@codebuff\$1\resources\app.asar"
        StrCpy $FB "$LOCALAPPDATA\Programs\@codebuff\$1"
        Goto fb_scan_codebuff_done
      ${EndIf}
      FindNext $0 $1
      Goto fb_scan_codebuff
    fb_scan_codebuff_done:
    FindClose $0
  ${EndIf}

  ; Last try: any Programs folder that holds a Freebuff app.asar.
  ${If} $FB == ""
    FindFirst $0 $1 "$LOCALAPPDATA\Programs\*"
    fb_scan_any:
      StrCmp $1 "" fb_scan_any_done
      ${If} ${FileExists} "$LOCALAPPDATA\Programs\$1\resources\app.asar"
        nsExec::ExecToStack 'findstr /m /c:"freebuff" "$LOCALAPPDATA\Programs\$1\resources\app.asar"'
        Pop $2
        Pop $3
        ${If} $2 == "0"
          StrCpy $FB "$LOCALAPPDATA\Programs\$1"
          Goto fb_scan_any_done
        ${EndIf}
      ${EndIf}
      FindNext $0 $1
      Goto fb_scan_any
    fb_scan_any_done:
    FindClose $0
  ${EndIf}
FunctionEnd

Function FindVoiceBuffy
  StrCpy $VB ""
  !insertmacro CheckVB $LOCALAPPDATA\Programs\VoiceBuffy
  !insertmacro CheckVB $LOCALAPPDATA\Programs\voicebuffy
  !insertmacro CheckVB $LOCALAPPDATA\VoiceBuffy
  !insertmacro CheckVB $PROGRAMFILES64\VoiceBuffy
  !insertmacro CheckVB $PROGRAMFILES32\VoiceBuffy

  ${If} $VB == ""
    FindFirst $0 $1 "$LOCALAPPDATA\Programs\*"
    vb_scan_any:
      StrCmp $1 "" vb_scan_any_done
      ${If} ${FileExists} "$LOCALAPPDATA\Programs\$1\app.py"
      ${AndIf} ${FileExists} "$LOCALAPPDATA\Programs\$1\buffy_reply.py"
        StrCpy $VB "$LOCALAPPDATA\Programs\$1"
        Goto vb_scan_any_done
      ${EndIf}
      FindNext $0 $1
      Goto vb_scan_any
    vb_scan_any_done:
    FindClose $0
  ${EndIf}
FunctionEnd

Function .onInit
  Call FindFreebuff
  Call FindVoiceBuffy

  ${If} $FB == ""
    MessageBox MB_OK|MB_ICONSTOP "Setup could not find Freebuff Desktop.$\r$\n$\r$\nInstall Freebuff Desktop first, then run this setup again.$\r$\n$\r$\nIf Freebuff Desktop is installed in a custom folder, use the zip and run Install Buffy Voice.bat instead."
    Abort "Freebuff Desktop was not found."
  ${EndIf}

  ${If} $VB == ""
    MessageBox MB_OK|MB_ICONSTOP "Setup could not find VoiceBuffy.$\r$\n$\r$\nInstall VoiceBuffy first, then run this setup again.$\r$\n$\r$\nIf VoiceBuffy is installed in a custom folder, use the zip and run Install VoiceBuffy Link.bat instead."
    Abort "VoiceBuffy was not found."
  ${EndIf}

  StrCpy $NODE "$FB\resources\node\node.exe"
  StrCpy $BUN "$FB\resources\bun\bun.exe"
  StrCpy $RUN ""
  ${If} ${FileExists} "$NODE"
    StrCpy $RUN "$NODE"
  ${ElseIf} ${FileExists} "$BUN"
    StrCpy $RUN "$BUN"
  ${EndIf}

  ${If} $RUN == ""
    MessageBox MB_OK|MB_ICONSTOP "Setup could not find the helper program inside Freebuff Desktop:$\r$\n$FB$\r$\n$\r$\nInstall Freebuff Desktop again, or use the zip and run the two install files."
    Abort "Freebuff helper program was not found."
  ${EndIf}
FunctionEnd

Function LaunchApps
  ${If} ${FileExists} "$FB\Freebuff.exe"
    ExecShell "open" "$FB\Freebuff.exe" "" SW_SHOWNORMAL
  ${ElseIf} ${FileExists} "$FB\Freebuff Desktop.exe"
    ExecShell "open" "$FB\Freebuff Desktop.exe" "" SW_SHOWNORMAL
  ${EndIf}
  ${If} ${FileExists} "$VB\python\pythonw.exe"
    ExecShell "open" "$VB\python\pythonw.exe" '"$VB\app.py"' SW_SHOWNORMAL
  ${EndIf}
FunctionEnd

Section "Install"
  SectionIn RO
  SetShellVarContext current
  SetOverwrite on

  DetailPrint "Freebuff Desktop: $FB"
  DetailPrint "VoiceBuffy: $VB"
  DetailPrint "Helper: $RUN"

  ; Put the two patches in a temporary folder for this run only.
  SetOutPath "$PLUGINSDIR\src\buffy-voice"
  File "buffy-voice\patch.cjs"
  File "buffy-voice\voice-inject.js"
  File "buffy-voice\voice-bridge-main.js"

  SetOutPath "$PLUGINSDIR\src\voicebuffy-link"
  File "voicebuffy-link\patch-voicebuffy.cjs"
  File "voicebuffy-link\buffy_bridge.py"
  File "voicebuffy-link\buffy_reply.py"
  File "voicebuffy-link\speech_io.py"

  SetOutPath "$PLUGINSDIR\src"
  File "close-app.ps1"

  DetailPrint "Closing Freebuff Desktop and VoiceBuffy..."
  nsExec::Exec 'taskkill /IM Freebuff.exe /F /T'
  Pop $0
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\src\close-app.ps1" "$FB"'
  Pop $0
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\src\close-app.ps1" "$VB"'
  Pop $0
  Sleep 1500

  DetailPrint "Installing Buffy Voice in Freebuff Desktop..."
  nsExec::ExecToLog '"$RUN" "$PLUGINSDIR\src\buffy-voice\patch.cjs" install "$FB"'
  Pop $0
  ${If} $0 != "0"
    MessageBox MB_OK|MB_ICONSTOP "Buffy Voice could not finish.$\r$\n$\r$\nClose Freebuff Desktop completely, then run this setup again.$\r$\n$\r$\nIf it still fails, click Show details, then copy the last lines for help."
    Abort "Buffy Voice patch failed ($0)."
  ${EndIf}

  DetailPrint "Installing VoiceBuffy Link in VoiceBuffy..."
  nsExec::ExecToLog '"$RUN" "$PLUGINSDIR\src\voicebuffy-link\patch-voicebuffy.cjs" install "$VB"'
  Pop $0
  ${If} $0 != "0"
    MessageBox MB_OK|MB_ICONSTOP "VoiceBuffy Link could not finish.$\r$\n$\r$\nClose VoiceBuffy completely, then run this setup again.$\r$\n$\r$\nIf it still fails, click Show details, then copy the last lines for help."
    Abort "VoiceBuffy Link patch failed ($0)."
  ${EndIf}

  DetailPrint "Both patches are installed."
SectionEnd
