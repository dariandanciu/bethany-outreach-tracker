@echo off
title Bethany Outreach Tracker
cd /d "%~dp0"
for /f %%i in ('tailscale ip -4 2^>nul') do set TSIP=%%i
echo.
echo   Bethany Outreach Tracker is running. Keep this window open.
echo.
echo   On this PC:   http://localhost:8787
echo   On phone:     https://desktop-2b4bt7k.tail2c7e41.ts.net:8790   (Tailscale on, add it to your Home Screen)
if defined TSIP echo   (older link:  http://%TSIP%:8787)
echo.
start "" http://localhost:8787
python server.py 8787
pause
