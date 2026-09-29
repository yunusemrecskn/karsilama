@echo off
chcp 65001 >nul
title Karsilama - yerel test
cd /d "%~dp0app"
echo.
echo  Karsilama uygulamasi baslatiliyor...
echo  Tarayici acilmazsa bu adrese git:  http://127.0.0.1:8765
echo  Kapatmak icin bu pencereyi kapat.
echo.
start "" http://127.0.0.1:8765
python -m http.server 8765 --bind 127.0.0.1
pause
