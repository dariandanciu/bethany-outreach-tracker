@echo off
title Bethany Outreach Tracker
cd /d "%~dp0"
for /f %%i in ('tailscale ip -4 2^>nul') do set TSIP=%%i
echo.
echo   Bethany Outreach Tracker is running. Keep this window open.
echo.
echo   On this PC:   http://localhost:8787
if defined TSIP echo   On phone:     http://%TSIP%:8787   (Tailscale on)
echo.
start "" http://localhost:8787
python server.py 8787
pause
