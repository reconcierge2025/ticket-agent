@echo off
chcp 65001 >nul
title Log in to ticket sites
cd /d "%~dp0"
echo Close the bot window first. Then log in in the browser window that opens, and close it when done.
node src\login.js "https://www.ticketmaster.co.il" "https://tickets.kupat.co.il"
pause
