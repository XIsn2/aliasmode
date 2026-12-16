@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

set "HOME_BASE=E:\Antigravity_Acc2\Home"
set "MSVC_BASE=%HOME_BASE%\.msvc\VC\Tools\MSVC\14.44.35207"
set "XWIN=%HOME_BASE%\.xwin"
set "BUN_BIN=%HOME_BASE%\.bun\bin"
set "CARGO_BIN=%HOME_BASE%\.cargo\bin"
set "BUN_BASELINE=%HOME_BASE%\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe"
set "BUNX=%BUN_BIN%\bunx.exe"

set "PATH=%BUN_BIN%;%CARGO_BIN%;%MSVC_BASE%\bin\Hostx64\x64;%XWIN%\sdk\bin\x64;%PATH%"
set "CARGO_HOME=%HOME_BASE%\.cargo"
set "RUSTUP_HOME=%HOME_BASE%\.rustup"
set "LOCALAPPDATA=%HOME_BASE%\AppData\Local"
set "LIB=%MSVC_BASE%\lib\x64;%XWIN%\crt\lib\x64;%XWIN%\sdk\lib\ucrt\x64;%XWIN%\sdk\lib\um\x64"
set "INCLUDE=%MSVC_BASE%\include;%XWIN%\crt\include;%XWIN%\sdk\include\ucrt;%XWIN%\sdk\include\um;%XWIN%\sdk\include\shared"

echo ========================================================
echo [1/3] Compiling MlioNix Bun Sidecar...
echo ========================================================
"%BUN_BASELINE%" build --compile --target=bun-windows-x64-baseline --define=MLIONIX_COMPILED=true --external=playwright-core --external=chromium-bidi --external=electron sidecar-entry.ts --outfile src-tauri\binaries\mlionix-sidecar-x86_64-pc-windows-msvc.exe
if errorlevel 1 (
  echo [ERROR] Sidecar compilation failed.
  pause
  exit /b 1
)
"src-tauri\binaries\mlionix-sidecar-x86_64-pc-windows-msvc.exe" __mcp version >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Sidecar MCP helper mode self-check failed.
  pause
  exit /b 1
)

echo.
echo ========================================================
echo [2/3] Building Tauri NSIS Installer...
echo ========================================================
"%BUNX%" tauri build --bundles nsis --no-sign
if errorlevel 1 (
  echo [ERROR] Tauri NSIS build failed.
  pause
  exit /b 1
)

echo.
echo ========================================================
echo [3/3] Copying installer to Desktop...
echo ========================================================
set "NSIS_DIR=src-tauri\target\release\bundle\nsis"
set "LATEST="
for /f "delims=" %%F in ('dir /b /o-d "%NSIS_DIR%\MlioNix*.exe" 2^>nul') do (
  if not defined LATEST set "LATEST=%NSIS_DIR%\%%F"
)
if not defined LATEST (
  echo [ERROR] Could not find MlioNix*.exe in %NSIS_DIR%
  pause
  exit /b 1
)
set "DEST=%USERPROFILE%\Desktop\MlioNix_0.1.0-beta.75_x64-setup.exe"
copy /Y "%LATEST%" "%DEST%" >nul
if errorlevel 1 (
  set "DEST=%USERPROFILE%\Desktop\MlioNix_0.1.0-beta.75_x64-setup-new.exe"
  copy /Y "%LATEST%" "!DEST!" >nul
)
echo.
echo SUCCESS! Installer saved to: !DEST!
pause
