; "Open in awei-work" shell verbs for folders, folder backgrounds, and drives.
; SHCTX follows the install mode (HKLM for perMachine). %V = clicked path.
; NoWorkingDirectory keeps Explorer from overriding %V (System32 on Drive).

; Releases up to 1.4.2 installed for the whole machine, so every update needed
; administrator approval. Remove that copy once; the per-user install that
; replaces it can update itself without a prompt. User data is kept.
!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $R7 HKLM "${UNINSTKEY}" "UninstallString"
  ReadRegStr $R8 HKLM "${MANUPRODUCTKEY}" ""
  ${If} $R7 != ""
  ${AndIf} ${FileExists} "$R8\uninstall.exe"
    !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    ReadRegStr $R6 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"

    legacy_remove:
    DetailPrint "Removing the previous all-users installation"
    ClearErrors
    ExecShellWait "runas" "$R8\uninstall.exe" "/P"
    ${IfNot} ${Errors}
      ; The uninstaller continues from a temporary copy after this one returns.
      StrCpy $R9 0
      ${Do}
        ReadRegStr $R7 HKLM "${UNINSTKEY}" "UninstallString"
        ${If} $R7 == ""
        ${OrIf} $R9 >= 120
          ${Break}
        ${EndIf}
        Sleep 500
        IntOp $R9 $R9 + 1
      ${Loop}
    ${EndIf}
    ${If} $R7 != ""
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "The previous version must be removed before installing. Allow the administrator prompt to continue." /SD IDCANCEL IDRETRY legacy_remove
      Abort "The previous version was not removed"
    ${EndIf}
    Sleep 1500

    ${If} $R6 != ""
      WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}" '"$INSTDIR\${MAINBINARYNAME}.exe"'
    ${EndIf}
    SetOutPath $INSTDIR
  ${EndIf}
!macroend

!ifndef CLASSES_KEY
  !define CLASSES_KEY "Software\Classes"
!endif

; Releases up to 1.4.7 made themselves the default program for source, text and
; Markdown files. Hand each type back to what it opened with before, which the
; first of those installs saved under the app's former name.
!macro RELEASE_FILE_TYPES
  StrCpy $R6 0
  ${Do}
    EnumRegKey $R7 SHCTX "${CLASSES_KEY}" $R6
    ${If} $R7 == ""
      ${Break}
    ${EndIf}
    IntOp $R6 $R6 + 1
    StrCpy $R8 $R7 1
    ${If} $R8 == "."
      ReadRegStr $R8 SHCTX "${CLASSES_KEY}\$R7" ""
      ${If} $R8 == "awei-work Document"
      ${OrIf} $R8 == "Terax Document"
        ReadRegStr $R9 SHCTX "${CLASSES_KEY}\$R7" "awei-work Document_backup"
        ${If} $R9 == ""
        ${OrIf} $R9 == "awei-work Document"
        ${OrIf} $R9 == "Terax Document"
          ReadRegStr $R9 SHCTX "${CLASSES_KEY}\$R7" "Terax Document_backup"
        ${EndIf}
        ${If} $R9 == ""
        ${OrIf} $R9 == "awei-work Document"
        ${OrIf} $R9 == "Terax Document"
          DeleteRegValue SHCTX "${CLASSES_KEY}\$R7" ""
        ${Else}
          WriteRegStr SHCTX "${CLASSES_KEY}\$R7" "" $R9
        ${EndIf}
      ${EndIf}
      DeleteRegValue SHCTX "${CLASSES_KEY}\$R7" "awei-work Document_backup"
      DeleteRegValue SHCTX "${CLASSES_KEY}\$R7" "Terax Document_backup"
    ${EndIf}
  ${Loop}
  DeleteRegKey SHCTX "${CLASSES_KEY}\awei-work Document"
  DeleteRegKey SHCTX "${CLASSES_KEY}\Terax Document"
  ; SHCNE_ASSOCCHANGED
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro RELEASE_FILE_TYPES

  WriteRegStr SHCTX "Software\Classes\Directory\shell\OpenInTerax" "" "Open in awei-work"
  WriteRegStr SHCTX "Software\Classes\Directory\shell\OpenInTerax" "Icon" '"$INSTDIR\awei-work.exe",0'
  WriteRegStr SHCTX "Software\Classes\Directory\shell\OpenInTerax" "NoWorkingDirectory" ""
  WriteRegStr SHCTX "Software\Classes\Directory\shell\OpenInTerax\command" "" '"$INSTDIR\awei-work.exe" "%V"'

  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\OpenInTerax" "" "Open in awei-work"
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\OpenInTerax" "Icon" '"$INSTDIR\awei-work.exe",0'
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\OpenInTerax" "NoWorkingDirectory" ""
  WriteRegStr SHCTX "Software\Classes\Directory\Background\shell\OpenInTerax\command" "" '"$INSTDIR\awei-work.exe" "%V"'

  WriteRegStr SHCTX "Software\Classes\Drive\shell\OpenInTerax" "" "Open in awei-work"
  WriteRegStr SHCTX "Software\Classes\Drive\shell\OpenInTerax" "Icon" '"$INSTDIR\awei-work.exe",0'
  WriteRegStr SHCTX "Software\Classes\Drive\shell\OpenInTerax" "NoWorkingDirectory" ""
  WriteRegStr SHCTX "Software\Classes\Drive\shell\OpenInTerax\command" "" '"$INSTDIR\awei-work.exe" "%V"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\OpenInTerax"
  DeleteRegKey SHCTX "Software\Classes\Directory\Background\shell\OpenInTerax"
  DeleteRegKey SHCTX "Software\Classes\Drive\shell\OpenInTerax"
!macroend
