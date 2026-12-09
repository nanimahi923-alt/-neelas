@echo off
setlocal
cd /d "%~dp0"
title START HERE - Inventory Web
echo.
echo  ===== INVENTORY WEB - one click start =====
echo.
python --version >nul 2>&1
if errorlevel 1 (
  echo  Python is not installed on this PC.  Install it from python.org
  echo  ^(tick "Add Python to PATH"^) and run this file again.
  pause & exit /b 1
)
if not exist inventory.db (
  echo  inventory.db is not in this folder.
  echo  Put these files in the SAME folder as inventory.db ^(example C:\InventoryApp^) and run again.
  pause & exit /b 1
)
echo  Step A: allowing other laptops / phones. Windows will ask permission - click YES.
powershell -NoProfile -Command "Start-Process -Verb RunAs -Wait cmd.exe -ArgumentList '/c netsh advfirewall firewall delete rule name=InventoryWeb8800 & netsh advfirewall firewall add rule name=InventoryWeb8800 dir=in action=allow protocol=TCP localport=8800 profile=any'"
echo.
echo  Step B: starting the web software in a new black window. DO NOT CLOSE that window.
start "Inventory Web" cmd /k "cd /d %~dp0 && python inventory_web.py"
echo  Waiting a few seconds ...
timeout /t 6 /nobreak >nul
start "" http://127.0.0.1:8800
echo.
echo  The login page opened in your browser on THIS PC.
echo  For another laptop or phone: open the address that says "Same WiFi" in the black window
echo  ^(example http://192.168.1.25:8800^).
echo.
pause
