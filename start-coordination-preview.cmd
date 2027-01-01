@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\start-coordination.ps1" -RustPreview
set "serviceExitCode=%errorlevel%"
if not "%serviceExitCode%"=="0" pause
exit /b %serviceExitCode%
