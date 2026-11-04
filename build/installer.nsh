!ifndef GUOLING_INSTALLER_REMOVAL
!define GUOLING_INSTALLER_REMOVAL

; electron-builder's supported customRemoveFiles hook. Keep its update
; transaction; only ordinary uninstall gains extended-length path removal.
!include "LogicLib.nsh"
!include "FileFunc.nsh"

; The include is read before common.nsh defines UNINSTALL_FILENAME.
; customHeader runs after those definitions in both builder phases.
!macro customHeader
!ifdef BUILD_UNINSTALLER
Var guolingRemovalRoot
Var guolingRemovalError
Var guolingRemovalUpdate
Var guolingRemovalRetry

; Stack: absolute DOS/UNC path -> extended-length Win32 path.
Function un.guolingLongPath
  Exch $0
  Push $1
  StrCpy $1 $0 4
  ${If} $1 != "\\?\"
    StrCpy $1 $0 2
    ${If} $1 == "\\"
      StrCpy $0 $0 "" 2
      StrCpy $0 "\\?\UNC\$0"
    ${Else}
      StrCpy $0 "\\?\$0"
    ${EndIf}
  ${EndIf}
  Pop $1
  Exch $0
FunctionEnd

; Check every ancestor, not only the final directory. A junction in an
; ancestor would otherwise redirect the whole removal outside this install.
; Stack: canonical absolute path -> nothing; failure in guolingRemovalError.
Function un.guolingCheckAncestors
  Exch $0
  Push $1
  Push $2
  Push $3
  ${GetRoot} "$0" $1
  ${If} $1 == ""
    StrCpy $guolingRemovalError "Invalid installation root: $0"
    Goto ancestors_done
  ${EndIf}
  ancestors_loop:
    Push "$0"
    Call un.guolingLongPath
    Pop $2
    System::Call 'kernel32::GetFileAttributesW(w r2) i .r3'
    ${If} $3 == -1
      StrCpy $guolingRemovalError "Cannot inspect installation ancestor: $0"
      Goto ancestors_done
    ${EndIf}
    IntOp $3 $3 & 0x410
    ; LogicLib != is a string comparison; IntOp returns decimal text.
    ${If} $3 <> 0x10
      StrCpy $guolingRemovalError "Installation ancestor is not a plain directory: $0"
      Goto ancestors_done
    ${EndIf}
    ${If} $0 == $1
    ${OrIf} $0 == "$1\"
      Goto ancestors_done
    ${EndIf}
    ${GetParent} "$0" $2
    ${If} $2 == $0
    ${OrIf} $2 == ""
      StrCpy $guolingRemovalError "Cannot resolve installation ancestor: $0"
      Goto ancestors_done
    ${EndIf}
    ; GetParent(C:\folder) returns C:, whose attributes are drive-relative.
    ${If} $2 == $1
      StrCpy $0 "$1\"
    ${Else}
      StrCpy $0 $2
    ${EndIf}
    Goto ancestors_loop
  ancestors_done:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Read-only preflight of the whole tree. Do not follow any reparse point.
; During update the upstream move/restore functions still use MAX_PATH;
; reject those paths BEFORE the first move instead of deleting an unbacked file.
; Stack: path relative to INSTDIR (including leading \, or empty) -> nothing.
Function un.guolingCheckRemovalTree
  Exch $0
  Push $1
  Push $2
  Push $3
  Push $4
  StrCpy $4 "$guolingRemovalRoot$0"
  System::Call 'kernel32::GetFileAttributesW(w r4) i .r3'
  ${If} $3 == -1
    StrCpy $guolingRemovalError "Cannot inspect installed path: $4"
    Goto tree_done
  ${EndIf}
  IntOp $2 $3 & 0x400
  ${If} $2 != 0
    StrCpy $guolingRemovalError "Refusing to traverse an installed reparse point: $4"
    Goto tree_done
  ${EndIf}
  IntOp $3 $3 & 0x10
  ${If} $guolingRemovalUpdate == 1
    StrLen $1 "$INSTDIR$0"
    StrLen $2 "$PLUGINSDIR\old-install$0"
    ${If} $3 != 0
      ; FindFirst adds \*.*; CreateDirectory reserves 12 characters.
      IntOp $1 $1 + 4
      IntOp $2 $2 + 12
    ${EndIf}
    ${If} $1 >= 260
    ${OrIf} $2 >= 260
      StrCpy $guolingRemovalError "Update needs a long-path-aware rollback; installation was not changed: $4"
      Goto tree_done
    ${EndIf}
  ${EndIf}
  ${If} $3 == 0
    Goto tree_done
  ${EndIf}
  ClearErrors
  FindFirst $1 $2 "$4\*.*"
  ${If} ${Errors}
    StrCpy $guolingRemovalError "Cannot enumerate installed directory: $4"
    Goto tree_done
  ${EndIf}
  tree_loop:
    ${If} $2 == ""
      Goto tree_close
    ${EndIf}
    ${If} $2 != "."
    ${AndIf} $2 != ".."
      StrLen $3 "$4"
      StrLen $4 "$2"
      IntOp $3 $3 + $4
      IntOp $3 $3 + 6
      ${If} $3 >= ${NSIS_MAX_STRLEN}
        StrCpy $guolingRemovalError "Installed path exceeds the uninstaller string limit: $0\$2"
        Goto tree_close
      ${EndIf}
      Push "$0\$2"
      Call un.guolingCheckRemovalTree
      ${If} $guolingRemovalError != ""
        Goto tree_close
      ${EndIf}
    ${EndIf}
    StrCpy $4 "$guolingRemovalRoot$0"
    FindNext $1 $2
    Goto tree_loop
  tree_close:
    FindClose $1
  tree_done:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; A partial ordinary uninstall must leave an executable for a later retry.
; The backup is outside INSTDIR and is never part of the rollback directory.
Function un.guolingRestoreRetry
  Push $0
  Push $1
  Push $2
  Push $3
  StrCpy $3 $guolingRemovalError
  StrCpy $guolingRemovalError ""
  Push "$INSTDIR"
  Call un.guolingCheckAncestors
  ${If} $guolingRemovalError == ""
    StrCpy $0 "$guolingRemovalRoot\${UNINSTALL_FILENAME}"
    StrCpy $1 "$guolingRemovalRetry"
    ; Do not overwrite an existing file (or a newly introduced link).
    System::Call 'kernel32::CopyFileW(w r1, w r0, i 1) i .r2 ?e'
    Pop $0
    ${If} $2 == 0
      ${If} $0 != 80
      ${AndIf} $0 != 183
        DetailPrint "Could not restore the retry uninstaller: $0"
      ${EndIf}
    ${EndIf}
  ${Else}
    DetailPrint "$guolingRemovalError"
  ${EndIf}
  StrCpy $guolingRemovalError $3
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd
!endif
!macroend

!macro customRemoveFiles
  InitPluginsDir
  StrCpy $guolingRemovalError ""
  StrCpy $guolingRemovalUpdate 0
  ${If} ${isUpdated}
    StrCpy $guolingRemovalUpdate 1
  ${EndIf}
  ClearErrors
  GetFullPathName $R0 "$INSTDIR"
  ${GetRoot} "$R0" $R1
  ${If} ${Errors}
  ${OrIf} $R0 == ""
  ${OrIf} $R1 == ""
  ${OrIf} $R0 == $R1
  ${OrIf} $R0 == "$R1\"
    SetErrorLevel 2
    Abort "Refusing to remove an invalid installation root."
  ${EndIf}
  Push "$R0"
  Call un.guolingCheckAncestors
  Push "$R0"
  Call un.guolingLongPath
  Pop $guolingRemovalRoot
  ${If} $guolingRemovalError == ""
    Push ""
    Call un.guolingCheckRemovalTree
  ${EndIf}
  ${If} $guolingRemovalError != ""
    SetErrorLevel 2
    Abort "$guolingRemovalError"
  ${EndIf}

  Push "$PLUGINSDIR"
  Call un.guolingCheckAncestors
  ${If} $guolingRemovalError != ""
    SetErrorLevel 2
    Abort "$guolingRemovalError"
  ${EndIf}
  Push "$PLUGINSDIR\guoling-retry-uninstaller.exe"
  Call un.guolingLongPath
  Pop $guolingRemovalRetry
  StrCpy $R0 "$guolingRemovalRoot\${UNINSTALL_FILENAME}"
  System::Call 'kernel32::CopyFileW(w "$R0", w "$guolingRemovalRetry", i 1) i .r0'
  ${If} $0 == 0
    SetErrorLevel 2
    Abort "Cannot preserve the uninstaller for a retry; installation was not changed."
  ${EndIf}

  ${If} ${isUpdated}
    ; Keep electron-builder 26.15.3's move/restore transaction. An existing
    ; backup is never merged into or deleted by this extension.
    System::Call 'kernel32::GetFileAttributesW(w "$PLUGINSDIR\old-install") i .r0'
    ${If} $0 != -1
      SetErrorLevel 2
      Abort "An update backup already exists; installation was not changed."
    ${EndIf}
    CreateDirectory "$PLUGINSDIR\old-install"
    Push ""
    Call un.atomicRMDir
    Pop $R0
    ${If} $R0 != 0
      StrCpy $guolingRemovalError "File is busy, aborting: $R0"
      Push ""
      Call un.restoreFiles
      Pop $R0
      Call un.guolingRestoreRetry
      SetErrorLevel 2
      Abort "$guolingRemovalError"
    ${EndIf}
  ${EndIf}

  SetOutPath $TEMP
  ClearErrors
  RMDir /r "$guolingRemovalRoot"
  System::Call 'kernel32::GetFileAttributesW(w "$guolingRemovalRoot") i .r0 ?e'
  Pop $R0
  StrCpy $R1 1
  ${If} $0 == -1
    ${If} $R0 == 2
    ${OrIf} $R0 == 3
      StrCpy $R1 0
    ${EndIf}
  ${EndIf}
  ${If} $R1 != 0
    StrCpy $guolingRemovalError "Installed files could not be removed. Close programs using this installation, then retry."
    ${If} ${isUpdated}
      Push ""
      Call un.restoreFiles
      Pop $R0
    ${EndIf}
    Call un.guolingRestoreRetry
    SetErrorLevel 2
    ; This exits before electron-builder removes shortcuts or registration.
    Abort "$guolingRemovalError"
  ${EndIf}
  ClearErrors
!macroend

!endif
