@echo off
chcp 65001 >nul
node.exe "%~dp0open.mjs" "%~f1"
if errorlevel 1 pause
