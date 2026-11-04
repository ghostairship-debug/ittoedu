; Registry-free fixture. Its executable may only act on per-case target
; receipts beside itself, created by test-nsis-long-path-removal.mjs.
Unicode true
RequestExecutionLevel user
SilentInstall silent
SilentUnInstall silent
Name "Guoling isolated removal test"
OutFile "${FIXTURE_OUTPUT}"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!define BUILD_UNINSTALLER
Var fixtureCase
Var fixtureUpdate
Var fixtureLock
Var fixtureHandle
!define isUpdated '$fixtureUpdate == "1"'
!include "${REMOVAL_INCLUDE}"
; Match electron-builder's ordering: the custom include precedes common.nsh.
!define UNINSTALL_FILENAME "Uninstall fixture.exe"
!insertmacro customHeader
!include "${UPSTREAM_FUNCTIONS}"

Section "Write isolated uninstaller"
  WriteUninstaller "$EXEDIR\remove-fixture.exe"
SectionEnd

Function un.onInit
  ${GetParameters} $R0
  ${GetOptions} "$R0" "/CASE=" $fixtureCase
  ${If} $fixtureCase != "long-removal"
  ${AndIf} $fixtureCase != "junction-tree"
  ${AndIf} $fixtureCase != "junction-ancestor"
  ${AndIf} $fixtureCase != "locked"
  ${AndIf} $fixtureCase != "locked-retry"
  ${AndIf} $fixtureCase != "update-long"
  ${AndIf} $fixtureCase != "update-locked"
  ${AndIf} $fixtureCase != "update-short"
    SetErrorLevel 2
    Abort "Unknown fixture case."
  ${EndIf}
  ClearErrors
  FileOpen $R1 "$EXEDIR\${FIXTURE_TOKEN}-$fixtureCase.target" r
  FileReadUTF16LE $R1 $R2
  FileClose $R1
  ${If} ${Errors}
  ${OrIf} $R2 != $INSTDIR
    FileOpen $R1 "$EXEDIR\init-failed-$fixtureCase.txt" w
    FileWriteUTF16LE /BOM $R1 "Owned target receipt did not match.$\r$\nExpected: $R2$\r$\nINSTDIR: $INSTDIR"
    FileClose $R1
    SetErrorLevel 2
    Abort "This directory is not the explicitly owned fixture."
  ${EndIf}
  StrCpy $fixtureUpdate 0
  ClearErrors
  ${GetOptions} "$R0" "/UPDATE" $R1
  ${IfNot} ${Errors}
    StrCpy $fixtureUpdate 1
  ${EndIf}
  StrCpy $fixtureLock 0
  ClearErrors
  ${GetOptions} "$R0" "/LOCK" $R1
  ${IfNot} ${Errors}
    StrCpy $fixtureLock 1
  ${EndIf}
  StrCpy $fixtureHandle -1
FunctionEnd

Function un.onUninstFailed
  FileOpen $R0 "$EXEDIR\failed-$fixtureCase.txt" w
  FileWriteUTF16LE /BOM $R0 "$guolingRemovalError"
  FileClose $R0
  SetErrorLevel 2
FunctionEnd

Section "Uninstall"
  SetOutPath $TEMP
  ${If} $fixtureLock == 1
    Push "$INSTDIR\locked.txt"
    Call un.guolingLongPath
    Pop $0
    System::Call 'kernel32::CreateFileW(w r0, i 0x80000000, i 0, p 0, i 3, i 0x80, p 0) p .r1'
    StrCpy $fixtureHandle $1
    ${If} $fixtureHandle == -1
      SetErrorLevel 2
      Abort "Could not create the deliberate sharing violation."
    ${EndIf}
  ${EndIf}
  !insertmacro customRemoveFiles
  ; Stands for the downstream registry/shortcut operations, without touching
  ; either real system surface. Failed removal must never reach this point.
  FileOpen $R0 "$EXEDIR\continued-$fixtureCase.txt" w
  FileWrite $R0 "removed"
  FileClose $R0
  SetErrorLevel 0
SectionEnd
