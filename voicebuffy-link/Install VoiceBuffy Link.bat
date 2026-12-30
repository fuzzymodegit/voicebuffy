@echo off
setlocal EnableExtensions
title Install VoiceBuffy Link

set "HERE=%~dp0"
set "VB="
set "FB="

rem Common VoiceBuffy install folders.
for %%D in (
  "%LOCALAPPDATA%\Programs\VoiceBuffy"
  "%LOCALAPPDATA%\Programs\voicebuffy"
  "%LOCALAPPDATA%\VoiceBuffy"
  "%ProgramFiles%\VoiceBuffy"
) do (
  if not defined VB if exist "%%~D\app.py" if exist "%%~D\buffy_reply.py" set "VB=%%~D"
)

rem Look one level deeper in the user's Programs folder.
if not defined VB (
  for /d %%D in ("%LOCALAPPDATA%\Programs\*") do (
    if not defined VB if exist "%%~D\app.py" if exist "%%~D\buffy_reply.py" set "VB=%%~D"
  )
)

if not defined VB (
  echo.
  echo Could not find VoiceBuffy.
  echo Install VoiceBuffy first, then run this file again.
  echo.
  pause
  exit /b 1
)

rem VoiceBuffy Link needs Freebuff's own helper program (node or bun).
for %%D in (
  "%LOCALAPPDATA%\Programs\@codebufffreebuff-desktop"
  "%LOCALAPPDATA%\Programs\Freebuff"
  "%LOCALAPPDATA%\Programs\freebuff"
  "%LOCALAPPDATA%\Programs\freebuff-desktop"
  "%LOCALAPPDATA%\Programs\@codebuff\freebuff-desktop"
  "%ProgramFiles%\Freebuff"
) do (
  if not defined FB if exist "%%~D\resources\app.asar" set "FB=%%~D"
)
if not defined FB (
  for /d %%D in ("%LOCALAPPDATA%\Programs\*") do (
    if not defined FB if exist "%%~D\resources\app.asar" (
      findstr /m /c:"freebuff" "%%~D\resources\app.asar" >nul 2>&1 && set "FB=%%~D"
    )
  )
)
if not defined FB (
  echo.
  echo Could not find Freebuff Desktop.
  echo Install Freebuff Desktop first, then run this file again.
  echo.
  pause
  exit /b 1
)

set "NODE=%FB%\resources\node\node.exe"
set "BUN=%FB%\resources\bun\bun.exe"
if exist "%NODE%" (
  set "RUN=%NODE%"
) else if exist "%BUN%" (
  set "RUN=%BUN%"
) else (
  echo.
  echo Could not find the Freebuff helper program in:
  echo %FB%
  echo.
  pause
  exit /b 1
)

if not exist "%HERE%patch-voicebuffy.cjs" (
  echo patch-voicebuffy.cjs is missing. Extract the whole zip first.
  pause
  exit /b 1
)

echo Closing VoiceBuffy...
powershell -NoProfile -Command "$vb=[IO.Path]::GetFullPath($env:VB); Get-Process -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -and $_.Path.StartsWith($vb, [StringComparison]::OrdinalIgnoreCase) } catch { $false } } | Stop-Process -Force -ErrorAction SilentlyContinue"
ping -n 3 127.0.0.1 >nul

echo Installing VoiceBuffy Link...
"%RUN%" "%HERE%patch-voicebuffy.cjs" install "%VB%" --launch
if errorlevel 1 (
  echo.
  echo The patch did not finish. Copy the text above for help.
  echo.
  pause
  exit /b 1
)

echo.
echo Next: keep Freebuff Desktop open on the Buffy chat, then use VoiceBuffy.
pause
exit /b 0
