!macro customInstall
  ; Read-only Windows Registry scan for installed local Agent CLIs/software.
  ; Non-fatal: any error or restricted PowerShell policy will never block installation.
  CreateDirectory "$LOCALAPPDATA\AgentsChat"
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\resources\scripts\registry-scan.ps1" -OutFile "$LOCALAPPDATA\AgentsChat\install-registry-scan.json"'
  Pop $0
!macroend
