Unicode True
RequestExecutionLevel user
!define PRODUCT "Codex Hub"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\CodexHub"
Name "${PRODUCT} ${VERSION} (${ARCH})"
OutFile "${OUTPUT_EXE}"
Icon "${APP_ICON}"
UninstallIcon "${APP_ICON}"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT}"
SetCompressor /SOLID lzma

Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "Install"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  SetOverwrite on
  ClearErrors
  File "/oname=${PRODUCT}.exe" "${INPUT_EXE}"
  File "/oname=AppIcon.ico" "${APP_ICON}"
  File "/oname=NODE_LICENSE.txt" "${NODE_LICENSE}"
  IfErrors failed
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\${PRODUCT}.exe" "--explicit-start" "$INSTDIR\AppIcon.ico"
  CreateShortCut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\${PRODUCT}.exe" "--explicit-start" "$INSTDIR\AppIcon.ico"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\AppIcon.ico"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  IfErrors failed
  Goto done
  failed:
    SetErrorLevel 1
    Abort "Installation failed. Close Codex Hub before reinstalling."
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ClearErrors
  Delete "$INSTDIR\${PRODUCT}.exe"
  IfErrors 0 +3
    SetErrorLevel 1
    Abort "Close Codex Hub before uninstalling."
  Delete "$DESKTOP\${PRODUCT}.lnk"
  Delete "$SMPROGRAMS\${PRODUCT}.lnk"
  Delete "$INSTDIR\AppIcon.ico"
  Delete "$INSTDIR\NODE_LICENSE.txt"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
