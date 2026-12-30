; RaiseSteady Guard installer.
; Build: tools/build-installer.sh (makensis 3.x). Custom pages use
; nsDialogs, which ships with NSIS (zlib licence).
;
; Silent:    RaiseSteadyGuardSetup.exe /S /ACCOUNTS=all /BAND=9-12 /PIN=1234 [/DNS=off]
;            (/ACCOUNTS=S-1-5-21-...,S-1-5-21-... for chosen accounts)
; Update:    RaiseSteadyGuardSetup.exe /S /UPDATE (what the agent's self-updater runs,
;            P2-260): only over an existing install; no PIN, account or age is
;            asked or changed, the service moves to the new program; on failure
;            the old program is put back and started again.
; Uninstall: "C:\Program Files\RaiseSteadyGuard\uninstall.exe" /S /PIN=1234
;
; NSIS version: 3.10 or newer is required (P2-260 review S2). The self-updater
; runs this setup as SYSTEM and points its TMP/TEMP at the admin-only
; <data>\updates\tmp, so plug-in DLLs are not unpacked into C:\Windows\Temp.
; Pin NSIS in CI (.github/workflows/release.yml), for example
; `choco install nsis --version=3.11 -y`; the check below stops a build with
; an older makensis.
!searchparse /noerrors "${NSIS_VERSION}" "v" NSIS_MAJ "." NSIS_MIN
!searchparse /noerrors "${NSIS_MIN}" "" NSIS_MIN "-"
!if ${NSIS_MAJ} < 3
  !error "NSIS 3.10 or newer is required (found ${NSIS_VERSION})"
!else if ${NSIS_MAJ} == 3
  !if ${NSIS_MIN} < 10
    !error "NSIS 3.10 or newer is required (found ${NSIS_VERSION})"
  !endif
!endif

Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
RequestExecutionLevel admin

!ifndef APP_NAME
  !define APP_NAME "RaiseSteady Guard"
!endif
!ifndef VERSION
  !define VERSION "0.9.0"
!endif
!ifndef DIST
  !define DIST "..\dist"
!endif
!ifndef OUTFILE
  !define OUTFILE "${DIST}\RaiseSteadyGuardSetup.exe"
!endif
!ifndef NOTICES
  !define NOTICES "..\THIRD-PARTY-NOTICES.txt"
!endif
!ifndef GO_NOTICE
  !define GO_NOTICE "..\agent\NOTICE-go.txt"
!endif
!if /FileExists "${NOTICES}"
!else
  !error "THIRD-PARTY-NOTICES.txt is missing. The installer must ship the licence notices."
!endif
!define PORT 47615
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\RaiseSteadyGuard"

Name "${APP_NAME}"
OutFile "${OUTFILE}"
InstallDir "$PROGRAMFILES64\RaiseSteadyGuard"
ShowInstDetails hide
ShowUninstDetails show
BrandingText "${APP_NAME} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=0 "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=0 "FileDescription" "${APP_NAME} setup"
VIAddVersionKey /LANG=0 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=0 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=0 "LegalCopyright" "Nexodyne"

!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"

Var Dialog
Var Accounts      ; "all" or SIDs joined by commas
Var Band
Var Pin
Var EveryoneBox
Var BandBox
Var Pin1Box
Var Pin2Box
Var UnPin
Var UnPinBox
Var Upgrade
Var UpdateMode  ; 1: silent self-update (/S /UPDATE), keeps everything
Var DnsBox
Var FamilyDns   ; "on" or "off": AdGuard DNS Family for new accounts

!define MUI_ABORTWARNING
!define MUI_LANGDLL_REGISTRY_ROOT "HKLM"
!define MUI_LANGDLL_REGISTRY_KEY "${UNINST_KEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "InstallerLanguage"
!define MUI_ICON "${NSISDIR}\Contrib\Graphics\Icons\modern-install.ico"
!define MUI_UNICON "${NSISDIR}\Contrib\Graphics\Icons\modern-uninstall.ico"
!define MUI_WELCOMEPAGE_TITLE "$(WelcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(WelcomeText)"
!insertmacro MUI_PAGE_WELCOME
; Terms: no guarantees, no responsibility, privacy, licence (terms-<lang>.rtf; the parent clicks I Agree).
!insertmacro MUI_PAGE_LICENSE $(TermsFile)
Page custom AccountsPage AccountsLeave
Page custom AgePinPage AgePinLeave
Page custom DnsPage DnsLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "$(FinishTitle)"
!define MUI_FINISHPAGE_TEXT "$(FinishText)"
!insertmacro MUI_PAGE_FINISH

UninstPage custom un.PinPage un.PinLeave
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Georgian"
!insertmacro MUI_LANGUAGE "Russian"
!insertmacro MUI_RESERVEFILE_LANGDLL

!include "strings.nsh"

; ---------------------------------------------------------------- helpers

; Extracts the agent for this processor to $0.
!macro PutAgent DEST
  ${If} ${IsNativeARM64}
    File "/oname=${DEST}" "${DIST}\raisesteady-guard-agent-arm64.exe"
  ${Else}
    File "/oname=${DEST}" "${DIST}\raisesteady-guard-agent-amd64.exe"
  ${EndIf}
!macroend

; $R0 = text; sets $R1 to 1 when it is 4 to 8 digits, else 0.
!macro CheckPinMacro UN
Function ${UN}CheckPin
  Push $2
  Push $3
  Push $4
  StrCpy $R1 0
  StrLen $2 $R0
  ${If} $2 < 4
  ${OrIf} $2 > 8
    Goto done
  ${EndIf}
  StrCpy $3 0
  ${Do}
    ${If} $3 >= $2
      StrCpy $R1 1
      ${Break}
    ${EndIf}
    StrCpy $4 $R0 1 $3
    ${If} $4 != "0"
    ${AndIf} $4 != "1"
    ${AndIf} $4 != "2"
    ${AndIf} $4 != "3"
    ${AndIf} $4 != "4"
    ${AndIf} $4 != "5"
    ${AndIf} $4 != "6"
    ${AndIf} $4 != "7"
    ${AndIf} $4 != "8"
    ${AndIf} $4 != "9"
      ${Break}
    ${EndIf}
    IntOp $3 $3 + 1
  ${Loop}
  done:
  Pop $4
  Pop $3
  Pop $2
FunctionEnd
!macroend
!insertmacro CheckPinMacro ""
!insertmacro CheckPinMacro "un."

; ---------------------------------------------------------------- install

; A field that is not ours means that the entry belongs to something else. An
; empty one does not: a power cut can leave half of our own entry, and refusing
; that would block both setup and removal for good.
!macro OwnField VALUE OURS
  ${If} "${VALUE}" != ""
  ${AndIf} "${VALUE}" != '${OURS}'
    MessageBox MB_OK|MB_ICONSTOP "$(ForeignEntry)" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
!macroend

; Do not let a directory override or a foreign Apps registration redirect
; privileged file operations. A first launch may have only the MUI language.
!macro CheckOwner
  SetRegView 64
  ReadRegStr $4 HKLM "${UNINST_KEY}" "DisplayName"
  ReadRegStr $5 HKLM "${UNINST_KEY}" "InstallLocation"
  ReadRegStr $6 HKLM "${UNINST_KEY}" "UninstallString"
  ReadRegStr $7 HKLM "${UNINST_KEY}" "Publisher"
  ${If} "$INSTDIR" != "$PROGRAMFILES64\RaiseSteadyGuard"
    SetErrorLevel 1
    Abort
  ${EndIf}
  !insertmacro OwnField $4 "${APP_NAME}"
  !insertmacro OwnField $5 "$INSTDIR"
  !insertmacro OwnField $6 '"$INSTDIR\uninstall.exe"'
  !insertmacro OwnField $7 "Nexodyne"
  ClearErrors
!macroend

; ---------------------------------------------------------------- recovery

; For the setup and for the removal.
!macro RecoveryMacro UN
; $0 = 1 while the service runs. "sc query" answers in the language of Windows,
; so ask the service manager itself.
Function ${UN}ServiceRuns
  Push $1
  Push $2
  Push $3
  Push $4
  StrCpy $0 0
  System::Call 'advapi32::OpenSCManagerW(p 0, p 0, i 1) p.r1'
  ${If} $1 != 0
    System::Call 'advapi32::OpenServiceW(p r1, w "RaiseSteadyGuard", i 4) p.r2'
    ${If} $2 != 0
      System::Call '*(i 0, i 0, i 0, i 0, i 0, i 0, i 0) p.r3'
      System::Call 'advapi32::QueryServiceStatus(p r2, p r3) i.r4'
      ${If} $4 != 0
        System::Call '*$3(i, i.r4)'
        ${If} $4 == 4
          StrCpy $0 1
        ${EndIf}
      ${EndIf}
      System::Free $3
      System::Call 'advapi32::CloseServiceHandle(p r2)'
    ${EndIf}
    System::Call 'advapi32::CloseServiceHandle(p r1)'
  ${EndIf}
  Pop $4
  Pop $3
  Pop $2
  Pop $1
FunctionEnd

; Starts the service again. Windows refuses that while the service is still
; stopping, and nothing else starts it before the next restart of the computer.
; So ask until it runs.
Function ${UN}StartAgain
  Push $0
  Push $1
  StrCpy $1 60
  ${Do}
    nsExec::Exec '"$SYSDIR\sc.exe" start RaiseSteadyGuard'
    Pop $0
    ; 1056: it runs already, or it is still stopping.
    ${If} $0 != 1056
      ${Break}
    ${EndIf}
    Call ${UN}ServiceRuns
    IntOp $1 $1 - 1
    ${If} $0 == 1
    ${OrIf} $1 == 0
      ${Break}
    ${EndIf}
    Sleep 500
  ${Loop}
  Pop $1
  Pop $0
FunctionEnd

; $9 = 1 when the program in $8 can run. A virus scanner may hold a program for
; a moment, so a failure is checked again.
Function ${UN}Answers
  Push $0
  Push $1
  StrCpy $9 0
  StrCpy $1 3
  ${DoWhile} ${FileExists} "$8"
    nsExec::Exec /TIMEOUT=60000 '"$8" version'
    Pop $0
    ${If} $0 == 0
      StrCpy $9 1
      ${Break}
    ${EndIf}
    IntOp $1 $1 - 1
    ${If} $1 == 0
      ${Break}
    ${EndIf}
    Sleep 1000
  ${Loop}
  Pop $1
  Pop $0
FunctionEnd

; A power cut in an update can leave the program missing or damaged, with the
; last working one beside it as the recovery file. Setup and removal both need a
; program that runs, so that one goes back first. The program in place stays
; whenever it can run. $9 = 1 when one of the two can.
Function ${UN}PutBackAgent
  Push $0
  Push $1
  StrCpy $9 0
  ${If} ${FileExists} "$INSTDIR\raisesteady-guard-agent.old.exe"
    ; No error box of Windows may hold a silent run.
    System::Call 'kernel32::SetErrorMode(i 0x8003)'
    StrCpy $8 "$INSTDIR\raisesteady-guard-agent.exe"
    Call ${UN}Answers
    ${If} $9 == 0
      StrCpy $8 "$INSTDIR\raisesteady-guard-agent.old.exe"
      Call ${UN}Answers
      ${If} $9 == 1
        StrCpy $1 25
        ${Do}
          System::Call 'kernel32::MoveFileExW(w "$INSTDIR\raisesteady-guard-agent.old.exe", w "$INSTDIR\raisesteady-guard-agent.exe", i 9) i.r0'
          ${If} $0 != 0
            Call ${UN}StartAgain
            ${Break}
          ${EndIf}
          IntOp $1 $1 - 1
          ${If} $1 == 0
            ${Break}
          ${EndIf}
          Sleep 200
        ${Loop}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
FunctionEnd
!macroend
!insertmacro RecoveryMacro ""
!insertmacro RecoveryMacro "un."

; ---------------------------------------------------------------- setup starts

Function .onInit
  !insertmacro CheckOwner
  ${IfNot} ${IsNativeAMD64}
  ${AndIfNot} ${IsNativeARM64}
    MessageBox MB_OK|MB_ICONSTOP "$(NeedsWin64)" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  SetRegView 64
  InitPluginsDir
  StrCpy $Upgrade 0
  ReadRegStr $0 HKLM "${UNINST_KEY}" "DisplayName"
  ${If} $0 != ""
    StrCpy $Upgrade 1
  ${EndIf}
  StrCpy $Band "9-12"
  StrCpy $FamilyDns "on"
  StrCpy $UpdateMode 0
  ${GetParameters} $R9
  ${If} ${Silent}
    ClearErrors
    ${GetOptions} $R9 "/UPDATE" $0
    ${IfNot} ${Errors}
      ; A self-update needs an installed Guard; it never installs a new one.
      ${If} $Upgrade != 1
      ${OrIfNot} ${FileExists} "$INSTDIR\raisesteady-guard-agent.exe"
        SetErrorLevel 2
        Abort
      ${EndIf}
      StrCpy $UpdateMode 1
      Return
    ${EndIf}
    ClearErrors
    ${GetOptions} $R9 "/DNS=" $0
    ${If} $0 == "off"
      StrCpy $FamilyDns "off"
    ${EndIf}
    ${GetOptions} $R9 "/ACCOUNTS=" $Accounts
    ${GetOptions} $R9 "/BAND=" $Band
    ${GetOptions} $R9 "/PIN=" $Pin
    StrCpy $R0 $Pin
    Call CheckPin
    ${If} $R1 != 1
    ${OrIf} $Accounts == ""
    ${OrIf} $Band == ""
      SetErrorLevel 2
      Abort
    ${EndIf}
  ${Else}
    !insertmacro MUI_LANGDLL_DISPLAY
  ${EndIf}
FunctionEnd

Function AccountsPage
  !insertmacro MUI_HEADER_TEXT "$(AccTitle)" "$(AccSub)"
  ${IfNot} ${FileExists} "$PLUGINSDIR\accounts.ini"
    !insertmacro PutAgent "$PLUGINSDIR\kga.exe"
    nsExec::ExecToStack '"$PLUGINSDIR\kga.exe" list-accounts --ini "$PLUGINSDIR\accounts.ini"'
    Pop $0
    Pop $1
  ${EndIf}
  nsDialogs::Create 1018
  Pop $Dialog
  ${If} $Dialog == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 20u "$(AccIntro)"
  Pop $0
  ReadINIStr $R2 "$PLUGINSDIR\accounts.ini" "accounts" "count"
  ${If} $R2 == ""
    StrCpy $R2 0
  ${EndIf}
  StrCpy $R3 0       ; standard accounts shown
  StrCpy $R4 22      ; y position in dialog units
  StrCpy $R6 "u"
  ReadINIStr $R7 "$PLUGINSDIR\accounts.ini" "accounts" "installed"
  ; Standard accounts first (ticked), then administrators (not ticked); at most 6.
  ${For} $R8 0 1
    ${For} $R5 1 $R2
      ReadINIStr $1 "$PLUGINSDIR\accounts.ini" "a$R5" "name"
      ReadINIStr $2 "$PLUGINSDIR\accounts.ini" "a$R5" "admin"
      ${If} $2 == $R8
      ${AndIf} $R4 < 100
        ${If} $2 == 1
          StrCpy $1 "$1$(AdminSuffix)"
        ${EndIf}
        ${NSD_CreateCheckbox} 0 "$R4$R6" 100% 12u "$1"
        Pop $3
        WriteINIStr "$PLUGINSDIR\accounts.ini" "a$R5" "hwnd" $3
        ReadINIStr $4 "$PLUGINSDIR\accounts.ini" "a$R5" "protected"
        ${If} $R7 == 1
          ; Update: tick the accounts protected now.
          ${If} $4 == 1
            ${NSD_Check} $3
          ${EndIf}
        ${ElseIf} $2 == 0
          ${NSD_Check} $3
        ${EndIf}
        ${If} $2 == 0
          IntOp $R3 $R3 + 1
        ${EndIf}
        IntOp $R4 $R4 + 13
      ${EndIf}
    ${Next}
  ${Next}
  ${If} $R3 == 0
    ${NSD_CreateLabel} 0 "$R4$R6" 100% 20u "$(NoStandard)"
    Pop $0
    IntOp $R4 $R4 + 22
  ${EndIf}
  ${NSD_CreateCheckbox} 0 "$R4$R6" 100% 24u "$(Everyone)"
  Pop $EveryoneBox
  ReadINIStr $0 "$PLUGINSDIR\accounts.ini" "accounts" "mode"
  ${If} $0 == "all"
    ${NSD_Check} $EveryoneBox
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function AccountsLeave
  ${NSD_GetState} $EveryoneBox $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $Accounts "all"
    Return
  ${EndIf}
  StrCpy $Accounts ""
  ReadINIStr $R2 "$PLUGINSDIR\accounts.ini" "accounts" "count"
  ${If} $R2 == ""
    StrCpy $R2 0
  ${EndIf}
  ${For} $R5 1 $R2
    ReadINIStr $3 "$PLUGINSDIR\accounts.ini" "a$R5" "hwnd"
    ${If} $3 != ""
      ${NSD_GetState} $3 $0
      ${If} $0 == ${BST_CHECKED}
        ReadINIStr $1 "$PLUGINSDIR\accounts.ini" "a$R5" "sid"
        ${If} $Accounts == ""
          StrCpy $Accounts $1
        ${Else}
          StrCpy $Accounts "$Accounts,$1"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${Next}
  ${If} $Accounts == ""
    MessageBox MB_OK|MB_ICONINFORMATION "$(NeedAccount)"
    Abort
  ${EndIf}
FunctionEnd

Function AgePinPage
  !insertmacro MUI_HEADER_TEXT "$(AgeTitle)" "$(AgeSub)"
  nsDialogs::Create 1018
  Pop $Dialog
  ${NSD_CreateLabel} 0 0 100% 10u "$(AgeLabel)"
  Pop $0
  ${NSD_CreateDropList} 0 12u 60% 80u ""
  Pop $BandBox
  ${NSD_CB_AddString} $BandBox "$(Band35)"
  ${NSD_CB_AddString} $BandBox "$(Band68)"
  ${NSD_CB_AddString} $BandBox "$(Band912)"
  ${NSD_CB_AddString} $BandBox "$(Band1315)"
  ${NSD_CB_AddString} $BandBox "$(Band1617)"
  ${NSD_CB_SelectString} $BandBox "$(Band912)"
  ${NSD_CreateLabel} 0 32u 100% 10u "$(PinLabel)"
  Pop $0
  ${NSD_CreatePassword} 0 44u 40% 13u ""
  Pop $Pin1Box
  ${NSD_CreateLabel} 0 62u 100% 10u "$(Pin2Label)"
  Pop $0
  ${NSD_CreatePassword} 0 74u 40% 13u ""
  Pop $Pin2Box
  ${If} $Upgrade == 1
    ${NSD_CreateLabel} 0 94u 100% 36u "$(PinHint) $(UpgradeNote)"
  ${Else}
    ${NSD_CreateLabel} 0 94u 100% 36u "$(PinHint)"
  ${EndIf}
  Pop $0
  ${NSD_SetFocus} $Pin1Box
  nsDialogs::Show
FunctionEnd

Function AgePinLeave
  ${NSD_GetText} $BandBox $0
  ${Select} $0
    ${Case} "$(Band35)"
      StrCpy $Band "3-5"
    ${Case} "$(Band68)"
      StrCpy $Band "6-8"
    ${Case} "$(Band1315)"
      StrCpy $Band "13-15"
    ${Case} "$(Band1617)"
      StrCpy $Band "16-17"
    ${CaseElse}
      StrCpy $Band "9-12"
  ${EndSelect}
  ${NSD_GetText} $Pin1Box $1
  ${NSD_GetText} $Pin2Box $2
  StrCpy $R0 $1
  Call CheckPin
  ${If} $R1 != 1
  ${OrIf} $1 != $2
    MessageBox MB_OK|MB_ICONINFORMATION "$(PinBad)"
    Abort
  ${EndIf}
  StrCpy $Pin $1
FunctionEnd

; The family DNS filter sends site names to AdGuard DNS: say so and let the
; parent switch it off (new installs; an update keeps each account's choice).
Function DnsPage
  ${If} $Upgrade == 1
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "$(DnsTitle)" "$(DnsSub)"
  nsDialogs::Create 1018
  Pop $Dialog
  ${NSD_CreateCheckbox} 0 0 100% 12u "$(DnsCheck)"
  Pop $DnsBox
  ${If} $FamilyDns == "on"
    ${NSD_Check} $DnsBox
  ${EndIf}
  ${NSD_CreateLabel} 0 16u 100% 124u "$(DnsText)"
  Pop $0
  nsDialogs::Show
FunctionEnd

Function DnsLeave
  ${NSD_GetState} $DnsBox $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $FamilyDns "on"
  ${Else}
    StrCpy $FamilyDns "off"
  ${EndIf}
FunctionEnd

Function RestoreAgent
  ; Keep the installer's exit code and the last working executable on failure.
  Push $0
  ${If} ${FileExists} "$INSTDIR\raisesteady-guard-agent.old.exe"
    nsExec::Exec '"$SYSDIR\sc.exe" stop RaiseSteadyGuard'
    Pop $1
    ; The service may take 15 seconds to let go of its program.
    StrCpy $2 150
    restore_retry:
    System::Call 'kernel32::MoveFileExW(w "$INSTDIR\raisesteady-guard-agent.old.exe", w "$INSTDIR\raisesteady-guard-agent.exe", i 9) i.r0'
    ${If} $0 == 0
      IntOp $2 $2 - 1
      ${If} $2 > 0
        Sleep 200
        Goto restore_retry
      ${EndIf}
      DetailPrint "$(InstallFailed)"
    ${EndIf}
    ; Also when the move failed: the program in place protects better than none.
    Call StartAgain
  ${EndIf}
  Pop $0
FunctionEnd

; Forces the file in $8 to the disk; $9 = 0 when that failed. A power cut can
; undo what was only written while it keeps the move that put it in place. Then
; the program in use is full of zeros. A virus scanner may hold a new file for a
; moment.
Function Settle
  Push $0
  Push $1
  StrCpy $9 0
  StrCpy $1 25
  ${Do}
    System::Call 'kernel32::CreateFileW(w r8, i 0x40000000, i 7, p 0, i 3, i 0, p 0) i.r0'
    ${If} $0 != -1
      System::Call 'kernel32::FlushFileBuffers(i r0) i.r9'
      System::Call 'kernel32::CloseHandle(i r0)'
      ${Break}
    ${EndIf}
    IntOp $1 $1 - 1
    ${If} $1 == 0
      ${Break}
    ${EndIf}
    Sleep 200
  ${Loop}
  Pop $1
  Pop $0
FunctionEnd

; Stops the setup when FILE could not be written or is not safely on the disk.
!macro SettleOrAbort FILE
  StrCpy $9 0
  ${IfNot} ${Errors}
    StrCpy $8 "${FILE}"
    Call Settle
  ${EndIf}
  ${If} $9 == 0
    Delete "${FILE}"
    SetErrorLevel 1
    Abort
  ${EndIf}
!macroend

Section "Install"
  !insertmacro CheckOwner
  SetOutPath "$INSTDIR"
  Call PutBackAgent
  ; In update mode the running agent started this setup, so the live program
  ; works and a leftover link is not needed. Otherwise leave an interrupted
  ; rollback intact for explicit recovery.
  ${If} $UpdateMode == 1
  ${AndIf} ${FileExists} "$INSTDIR\raisesteady-guard-agent.exe"
    Delete "$INSTDIR\raisesteady-guard-agent.old.exe"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\raisesteady-guard-agent.old.exe"
    ; Setups up to 0.7.3 also left this file after a mistyped PIN. Where Guard
    ; runs, or where neither program can, nothing is waiting for a rollback: go
    ; on, and the file goes once the PIN was accepted.
    Call ServiceRuns
    ${If} $0 != 1
    ${AndIf} $9 == 1
      MessageBox MB_OK|MB_ICONSTOP "$(InterruptedInstall)" /SD IDOK
      SetErrorLevel 1
      Abort
    ${EndIf}
  ${EndIf}
  ; Remove any abandoned staging name before extracting to it.
  ClearErrors
  Delete "$INSTDIR\raisesteady-guard-agent.new.exe"
  ${If} ${FileExists} "$INSTDIR\raisesteady-guard-agent.new.exe"
    SetErrorLevel 1
    Abort
  ${EndIf}
  ClearErrors
  !insertmacro PutAgent "$INSTDIR\raisesteady-guard-agent.new.exe"
  ${If} ${Errors}
    SetErrorLevel 1
    Abort
  ${EndIf}
  !insertmacro SettleOrAbort "$INSTDIR\raisesteady-guard-agent.new.exe"
  ; Refused interactive and unattended reinstalls must leave service and
  ; recovery files untouched. The install command still verifies the PIN.
  ${If} $UpdateMode != 1
    ${If} $Upgrade == 1
    ${OrIf} ${FileExists} "$INSTDIR\raisesteady-guard-agent.exe"
      System::Call 'Kernel32::SetEnvironmentVariable(t "KG_PIN", t "$Pin")'
      nsExec::Exec '"$INSTDIR\raisesteady-guard-agent.new.exe" verify-pin --pin-env KG_PIN'
      Pop $0
      System::Call 'Kernel32::SetEnvironmentVariable(t "KG_PIN", p 0)'
      ${If} $0 != 0
        StrCpy $Pin ""
        Delete "$INSTDIR\raisesteady-guard-agent.new.exe"
        ${If} $0 == 3
          MessageBox MB_OK|MB_ICONEXCLAMATION "$(UpgradeWrongPin)" /SD IDOK
          SetErrorLevel 3
        ${ElseIf} $0 == 4
          MessageBox MB_OK|MB_ICONEXCLAMATION "$(Locked)" /SD IDOK
          SetErrorLevel 4
        ${Else}
          MessageBox MB_OK|MB_ICONSTOP "$(InstallFailed)" /SD IDOK
          SetErrorLevel 1
        ${EndIf}
        Abort
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
  !if /FileExists "${DIST}\raisesteady-guard.xpi"
    File "/oname=raisesteady-guard.new.xpi" "${DIST}\raisesteady-guard.xpi"
    !insertmacro SettleOrAbort "$INSTDIR\raisesteady-guard.new.xpi"
    ; Firefox may be reading the file in place.
    StrCpy $2 25
    ${Do}
      System::Call 'kernel32::MoveFileExW(w "$INSTDIR\raisesteady-guard.new.xpi", w "$INSTDIR\raisesteady-guard.xpi", i 9) i.r0'
      ${If} $0 != 0
        ${Break}
      ${EndIf}
      IntOp $2 $2 - 1
      ${If} $2 == 0
        Delete "$INSTDIR\raisesteady-guard.new.xpi"
        SetErrorLevel 1
        Abort
      ${EndIf}
      Sleep 200
    ${Loop}
  !endif
  File "/oname=THIRD-PARTY-NOTICES.txt" "${NOTICES}"
  !if /FileExists "${GO_NOTICE}"
    File "/oname=NOTICE-go.txt" "${GO_NOTICE}"
  !endif
  WriteUninstaller "$INSTDIR\uninstall.new.exe"
  ${If} ${Errors}
    SetErrorLevel 1
    Abort
  ${EndIf}
  !insertmacro SettleOrAbort "$INSTDIR\uninstall.new.exe"
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\uninstall.new.exe", w "$INSTDIR\uninstall.exe", i 9) i.r0'
  ${If} $0 == 0
    SetErrorLevel 1
    Abort
  ${EndIf}
  ClearErrors
  ${If} $Upgrade == 0
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "Publisher" "Nexodyne"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKLM "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegStr HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\uninstall.exe"
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1
  ${EndIf}
  ${If} ${Errors}
    SetErrorLevel 1
    Abort
  ${EndIf}
  ; Link the old executable in the same directory before stopping the
  ; service. Unsupported filesystems fail closed. Never rename the live
  ; path away. Flags 9 request REPLACE_EXISTING and WRITE_THROUGH.
  ; A leftover that cannot be deleted is the program the service runs from: it
  ; is the way back already.
  Delete "$INSTDIR\raisesteady-guard-agent.old.exe"
  StrCpy $3 0
  ${If} ${FileExists} "$INSTDIR\raisesteady-guard-agent.exe"
    ${IfNot} ${FileExists} "$INSTDIR\raisesteady-guard-agent.old.exe"
      System::Call 'kernel32::CreateHardLinkW(w "$INSTDIR\raisesteady-guard-agent.old.exe", w "$INSTDIR\raisesteady-guard-agent.exe", p 0) i.r0'
      ${If} $0 == 0
        SetErrorLevel 1
        Abort
      ${EndIf}
    ${EndIf}
    StrCpy $3 1
    nsExec::Exec '"$SYSDIR\sc.exe" stop RaiseSteadyGuard'
    Pop $1
  ${EndIf}
  ; The service may take 15 seconds to let go of its program.
  StrCpy $2 150
  swap_retry:
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\raisesteady-guard-agent.new.exe", w "$INSTDIR\raisesteady-guard-agent.exe", i 9) i.r0'
  ${If} $0 == 0
    IntOp $2 $2 - 1
    ${If} $2 > 0
      Sleep 200
      Goto swap_retry
    ${EndIf}
    ${If} $3 == 1
      ; The live program was never displaced. Retire only our extra link.
      Delete "$INSTDIR\raisesteady-guard-agent.old.exe"
      ${If} $1 == 0
        Call StartAgain
      ${EndIf}
    ${EndIf}
    SetErrorLevel 1
    Abort
  ${EndIf}
  ${If} $UpdateMode == 1
    ; Self-update: the configuration (accounts, age, PIN, settings) stays as
    ; it is; the agent moves the service to the new program and starts it.
    DetailPrint "$(Applying)"
    nsExec::ExecToLog '"$INSTDIR\raisesteady-guard-agent.exe" update-install'
    Pop $0
    ${If} $0 != 0
      Call RestoreAgent
      SetErrorLevel 1
      Abort
    ${EndIf}
    Goto registry
  ${EndIf}
  ; The PIN goes to the agent in an environment variable, never on its command line.
  System::Call 'Kernel32::SetEnvironmentVariable(t "KG_PIN", t "$Pin")'
  DetailPrint "$(Applying)"
  nsExec::ExecToLog '"$INSTDIR\raisesteady-guard-agent.exe" install --accounts "$Accounts" --band "$Band" --family-dns "$FamilyDns" --pin-env KG_PIN'
  Pop $0
  System::Call 'Kernel32::SetEnvironmentVariable(t "KG_PIN", p 0)'
  StrCpy $Pin ""
  ${If} $0 != 0
    Call RestoreAgent
  ${EndIf}
  ${If} $0 == 3
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(UpgradeWrongPin)" /SD IDOK
    SetErrorLevel 3
    Abort
  ${ElseIf} $0 == 4
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(Locked)" /SD IDOK
    SetErrorLevel 4
    Abort
  ${ElseIf} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "$(InstallFailed) ($0)" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  registry:
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "Publisher" "Nexodyne"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKLM "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegStr HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\uninstall.exe"
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1
  SetShellVarContext all
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  ; A leftover would block a later install. If it is in use, Windows removes
  ; it at the next start; nobody has to be asked to restart for that.
  Delete /REBOOTOK "$INSTDIR\raisesteady-guard-agent.old.exe"
  SetRebootFlag false
  WriteINIStr "$SMPROGRAMS\${APP_NAME}\$(ShortcutName).url" "InternetShortcut" "URL" "http://127.0.0.1:${PORT}/parent?lang=$(LangCode)"
SectionEnd

; ---------------------------------------------------------------- uninstall

Function un.onInit
  !insertmacro CheckOwner
  ${GetParameters} $R9
  ${GetOptions} $R9 "/PIN=" $UnPin
  ${IfNot} ${Silent}
    !insertmacro MUI_UNGETLANGUAGE
  ${EndIf}
FunctionEnd

Function un.PinPage
  Call un.PutBackAgent
  nsExec::ExecToStack '"$INSTDIR\raisesteady-guard-agent.exe" verify-pin --pin ""'
  Pop $0
  Pop $1
  ${If} $0 == 0
    StrCpy $UnPin ""
    Abort
  ${ElseIf} $0 == "error"
    MessageBox MB_OK|MB_ICONSTOP "$(UnMissing)"
    SetErrorLevel 1
    Quit
  ${ElseIf} $0 != 3
  ${AndIf} $0 != 4
    MessageBox MB_OK|MB_ICONSTOP "$(UnFailed) ($0)"
    SetErrorLevel 1
    Quit
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "$(UnTitle)" "$(UnSub)"
  nsDialogs::Create 1018
  Pop $Dialog
  ${NSD_CreateLabel} 0 0 100% 30u "$(UnIntro)"
  Pop $0
  ${NSD_CreateLabel} 0 34u 100% 10u "$(PinLabelShort)"
  Pop $0
  ${NSD_CreatePassword} 0 46u 40% 13u ""
  Pop $UnPinBox
  ${NSD_SetFocus} $UnPinBox
  nsDialogs::Show
FunctionEnd

Function un.PinLeave
  ${NSD_GetText} $UnPinBox $UnPin
  StrCpy $R0 $UnPin
  Call un.CheckPin
  ${If} $R1 != 1
    MessageBox MB_OK|MB_ICONINFORMATION "$(UnWrong)"
    Abort
  ${EndIf}
  System::Call 'Kernel32::SetEnvironmentVariable(t "KG_PIN", t "$UnPin")'
  nsExec::ExecToStack '"$INSTDIR\raisesteady-guard-agent.exe" verify-pin --pin-env KG_PIN'
  Pop $0
  Pop $1
  System::Call 'Kernel32::SetEnvironmentVariable(t "KG_PIN", p 0)'
  ${If} $0 == 4
    MessageBox MB_OK|MB_ICONINFORMATION "$(Locked)"
    Abort
  ${ElseIf} $0 == 3
    MessageBox MB_OK|MB_ICONINFORMATION "$(UnWrong)"
    Abort
  ${ElseIf} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "$(UnFailed) ($0)"
    Abort
  ${EndIf}
FunctionEnd

Section "Uninstall"
  !insertmacro CheckOwner
  Call un.PutBackAgent
  ${IfNot} ${FileExists} "$INSTDIR\raisesteady-guard-agent.exe"
    MessageBox MB_OK|MB_ICONSTOP "$(UnMissing)" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  System::Call 'Kernel32::SetEnvironmentVariable(t "KG_PIN", t "$UnPin")'
  DetailPrint "$(Removing)"
  nsExec::ExecToLog '"$INSTDIR\raisesteady-guard-agent.exe" uninstall --pin-env KG_PIN'
  Pop $0
  System::Call 'Kernel32::SetEnvironmentVariable(t "KG_PIN", p 0)'
  StrCpy $UnPin ""
  ${If} $0 == 3
    MessageBox MB_OK|MB_ICONINFORMATION "$(UnWrong)" /SD IDOK
    SetErrorLevel 3
    Abort
  ${ElseIf} $0 == 4
    MessageBox MB_OK|MB_ICONINFORMATION "$(Locked)" /SD IDOK
    SetErrorLevel 4
    Abort
  ${ElseIf} $0 == "error"
    MessageBox MB_OK|MB_ICONSTOP "$(UnMissing)" /SD IDOK
    SetErrorLevel 1
    Abort
  ${ElseIf} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "$(UnFailed) ($0)" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  !insertmacro CheckOwner
  Delete "$INSTDIR\raisesteady-guard-agent.new.exe"
  Delete "$INSTDIR\uninstall.new.exe"
  Delete "$INSTDIR\raisesteady-guard.new.xpi"
  Delete "$INSTDIR\raisesteady-guard.xpi"
  Delete "$INSTDIR\THIRD-PARTY-NOTICES.txt"
  Delete "$INSTDIR\NOTICE-go.txt"
  SetShellVarContext all
  Delete "$SMPROGRAMS\${APP_NAME}\*.url"
  RMDir "$SMPROGRAMS\${APP_NAME}"
  DeleteRegValue HKLM "${UNINST_KEY}" "DisplayName"
  DeleteRegValue HKLM "${UNINST_KEY}" "DisplayVersion"
  DeleteRegValue HKLM "${UNINST_KEY}" "Publisher"
  DeleteRegValue HKLM "${UNINST_KEY}" "UninstallString"
  DeleteRegValue HKLM "${UNINST_KEY}" "QuietUninstallString"
  DeleteRegValue HKLM "${UNINST_KEY}" "InstallLocation"
  DeleteRegValue HKLM "${UNINST_KEY}" "DisplayIcon"
  DeleteRegValue HKLM "${UNINST_KEY}" "NoModify"
  DeleteRegValue HKLM "${UNINST_KEY}" "NoRepair"
  DeleteRegValue HKLM "${UNINST_KEY}" "InstallerLanguage"
  DeleteRegKey /ifempty HKLM "${UNINST_KEY}"
  ; The entry in Apps needs these two programs. Windows keeps such a change in
  ; memory for a while, so it goes to the disk first: a removal that a power cut
  ; broke off can then be run again.
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000002, w "Software\Microsoft\Windows\CurrentVersion\Uninstall", i 0, i 0x20119, *p.r1) i.r0'
  ${If} $0 == 0
    System::Call 'advapi32::RegFlushKey(p r1)'
    System::Call 'advapi32::RegCloseKey(p r1)'
  ${EndIf}
  Delete "$INSTDIR\raisesteady-guard-agent.exe"
  Delete /REBOOTOK "$INSTDIR\raisesteady-guard-agent.old.exe"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
