@echo off
chcp 65001 >nul
cd /d "%~dp0"
title AutoCVAT QR Landing - Team A-005
if not exist venv\Scripts\python.exe (
  echo [*] Tao moi truong Python...
  python -m venv venv || (echo [!] Khong tim thay Python. & pause & exit /b 1)
  venv\Scripts\python -m pip install -q -r requirements.txt
)
rem Dat PUBLIC_BASE_URL neu dung domain/ngrok, vd: set PUBLIC_BASE_URL=https://abc.ngrok-free.app
venv\Scripts\python run_local.py %*
pause
