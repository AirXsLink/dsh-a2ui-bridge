@echo off
setlocal
set "HERE=%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%HERE%install.ps1" %*
set "CODE=%errorlevel%"
endlocal & exit /b %CODE%
