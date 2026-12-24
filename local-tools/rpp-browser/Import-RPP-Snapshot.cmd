@echo off
powershell.exe -NoProfile -STA -File "%~dp0Import-RPP-Snapshot.ps1"
if errorlevel 1 pause
