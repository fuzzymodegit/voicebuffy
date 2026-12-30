@echo off
rem Starts Buffy Reads Aloud with the private Python that Voice Buffy installed.
setlocal
set "VB=%LOCALAPPDATA%\Programs\VoiceBuffy"
if not exist "%VB%\python\pythonw.exe" (
  echo Voice Buffy is not installed yet.
  echo Run VoiceBuffy-Setup.exe first, then run this file again.
  pause
  exit /b 1
)
if not exist "%~dp0buffy_reads.py" (
  echo buffy_reads.py is missing.
  echo Extract the whole zip first, then run this file from the extracted folder.
  pause
  exit /b 1
)
set "PYTHONPATH=%VB%"
start "" "%VB%\python\pythonw.exe" "%~dp0buffy_reads.py"
exit /b 0
