@echo off
chcp 65001 >nul
cd /d "%~dp0"
title HSK 1 3.0 Flashcard Server
echo ============================================
echo   HSK 1 3.0 Flashcard - Local Server
echo   Nguon tu vung : E:\HSK\HSK 1 3.0.md
echo   Thong ke local: progress.json / progress.md
echo ============================================
echo.
python server.py --open
if errorlevel 1 (
  echo.
  echo [LOI] Khong tim thay Python. Hay cai Python 3 hoac kiem tra PATH.
  pause
)
