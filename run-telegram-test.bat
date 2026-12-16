@echo off
cd /d "%~dp0"
set "BUN_CMD="
where bun >nul 2>nul
if not errorlevel 1 set "BUN_CMD=bun"
if not defined BUN_CMD if exist "MLIONIX_HOME_BASE", r"E:\Antigravity_Acc2\Home\.bun\bin\bun.exe" set "BUN_CMD=MLIONIX_HOME_BASE", r"E:\Antigravity_Acc2\Home\.bun\bin\bun.exe"
if not defined BUN_CMD if exist "MLIONIX_HOME_BASE", r"E:\Antigravity_Acc2\Home\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe" set "BUN_CMD=MLIONIX_HOME_BASE", r"E:\Antigravity_Acc2\Home\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe"
if not defined BUN_CMD if exist "%USERPROFILE%\.bun\bin\bun.exe" set "BUN_CMD=%USERPROFILE%\.bun\bin\bun.exe"
if not defined BUN_CMD if exist "%USERPROFILE%\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe" set "BUN_CMD=%USERPROFILE%\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe"
if not defined BUN_CMD if exist "E:\Antigravity_Acc2\Home\.bun\bin\bun.exe" set "BUN_CMD=E:\Antigravity_Acc2\Home\.bun\bin\bun.exe"
if not defined BUN_CMD if exist "E:\Antigravity_Acc2\Home\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe" set "BUN_CMD=E:\Antigravity_Acc2\Home\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe"
if not defined BUN_CMD for /d %%D in (C:\Users\*) do if exist "%%D\.bun\bin\bun.exe" set "BUN_CMD=%%D\.bun\bin\bun.exe"
if not defined BUN_CMD (
  echo [ERROR] bun.exe not found in PATH or common folders.
  pause
  exit /b 1
)
echo ==================================================
echo   MlioNix Telegram Channel Unit Test
echo   Bun: "%BUN_CMD%"
echo ==================================================
echo.
"%BUN_CMD%" test channels/telegram.test.ts
set "EXIT_CODE=%ERRORLEVEL%"
echo.
if "%EXIT_CODE%"=="0" (
  echo [PASS] All tests passed!
) else (
  echo [FAIL] Exit code: %EXIT_CODE%
)
echo.
pause
exit /b %EXIT_CODE%
