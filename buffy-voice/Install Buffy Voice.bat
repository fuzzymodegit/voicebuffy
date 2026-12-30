@echo off
setlocal EnableExtensions
title Install Buffy Voice

set "HERE=%~dp0"
set "FB="

rem Common Freebuff install folders.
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

rem Look one level deeper in the user's Programs folder.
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

if not exist "%HERE%patch.cjs" (
  echo patch.cjs is missing. Extract the whole zip first.
  pause
  exit /b 1
)

echo Closing Freebuff...
taskkill /IM Freebuff.exe /F /T >nul 2>&1
powershell -NoProfile -Command "$fb=[IO.Path]::GetFullPath($env:FB); Get-Process -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -and $_.Path.StartsWith($fb, [StringComparison]::OrdinalIgnoreCase) } catch { $false } } | Stop-Process -Force -ErrorAction SilentlyContinue"
ping -n 3 127.0.0.1 >nul

echo Installing Buffy Voice...
"%RUN%" "%HERE%patch.cjs" install "%FB%" --relaunch
if errorlevel 1 (
  echo.
  echo The patch did not finish. Copy the text above for help.
  echo.
  pause
  exit /b 1
)

echo.
pause
exit /b 0
