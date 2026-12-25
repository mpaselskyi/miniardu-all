@echo off
rem Local page for UDP. Keep this window open.
cd /d "%~dp0"
py -3 udp.py || python udp.py
pause
