@echo off
REM 双击这个文件，就会自动跑 run-o10-fix.ps1：编译同步引擎 -> O10 测试 -> 通过后打 NSIS 包到桌面
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0run-o10-fix.ps1"
pause
