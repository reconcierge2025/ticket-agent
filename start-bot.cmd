@echo off
chcp 65001 >nul
title ticket-agent
cd /d "%~dp0"
echo Starting the ticket bot. Close this window to stop it.
echo.
node src\agent.js
echo.
echo The bot has stopped.
pause
