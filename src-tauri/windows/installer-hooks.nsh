; TEKNIC OS installer hooks (NSIS, per-machine install, runs elevated).
;
; Company data is shared by every Windows user of this PC. The default data root is
; %ProgramData%\TEKNIC OS. By default Windows lets other users only *read* files that one user
; created there, which would make the database read-only for everyone but its creator, so the
; installer grants the local Users group modify rights on the folder (inherited by new files).
;
; *S-1-5-32-545 is BUILTIN\Users by SID, so this works on Windows installed in any language.
; The uninstaller never deletes this folder: company data outlives the application.

!macro NSIS_HOOK_POSTINSTALL
  SetShellVarContext all
  CreateDirectory "$APPDATA\TEKNIC OS"
  nsExec::ExecToLog 'icacls "$APPDATA\TEKNIC OS" /grant *S-1-5-32-545:(OI)(CI)M /T /C'
  Pop $0
  ${If} $0 != 0
    DetailPrint "Warning: could not grant Users access to $APPDATA\TEKNIC OS (icacls exit $0)"
  ${EndIf}
!macroend
