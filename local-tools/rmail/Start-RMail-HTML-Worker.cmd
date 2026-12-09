@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-RMail-Worker.ps1" -HtmlDraft
pause
