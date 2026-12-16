@echo off
cd /d "%~dp0"
set BUN=
if exist "E:\Antigravity_Acc2\Home\.bun\bin\bun.exe" set "BUN=E:\Antigravity_Acc2\Home\.bun\bin\bun.exe"
if not defined BUN if exist "E:\Antigravity_Acc2\Home\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe" set "BUN=E:\Antigravity_Acc2\Home\.build-tools\bun-1.2.21\bun-windows-x64-baseline\bun.exe"
if not defined BUN set "BUN=bun"
echo Running MlioNix Remote Bot Channel Tests (Telegram + Feishu + WeCom + DingTalk)...
"%BUN%" test channels/telegram.test.ts channels/feishu.test.ts channels/wecom.test.ts channels/dingtalk.test.ts
echo.
pause
