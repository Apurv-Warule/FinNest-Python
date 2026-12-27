@echo off
title FinNest Python Backend
cd /d "%~dp0"
py -m pip show pandas >nul 2>&1
if errorlevel 1 (
    echo Installing the two allowed Python libraries...
    py -m pip install -r requirements.txt
)
py main.py
pause
