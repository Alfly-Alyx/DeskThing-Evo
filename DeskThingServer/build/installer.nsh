!include "LogicLib.nsh"
!include "nsProcess.nsh"

; A DeskThing Evo update must never leave Electron processes locking the old files.
; Close the application without prompting, allow a graceful shutdown, then force
; any remaining process to stop before the installer replaces the application.
!macro customCheckAppRunning
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  ${If} $R0 == 0
    DetailPrint `Closing running "${PRODUCT_NAME}" before installation...`
    ${nsProcess::CloseProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    Sleep 1000

    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 == 0
      DetailPrint `Waiting for "${PRODUCT_NAME}" processes to stop...`
      ${nsProcess::KillProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      Sleep 1000
    ${EndIf}
  ${EndIf}
  ${nsProcess::Unload}
!macroend
