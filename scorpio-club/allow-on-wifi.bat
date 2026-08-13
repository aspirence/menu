@echo off
REM ============================================================
REM  Lets other devices on the same Wi-Fi open the digital menu.
REM  RIGHT-CLICK this file  ->  "Run as administrator".
REM  Only needs to be done once.
REM ============================================================

echo.
echo  Opening the firewall for the menu server...
echo.

netsh advfirewall firewall delete rule name="Scorpio Menu" >nul 2>&1

netsh advfirewall firewall add rule name="Scorpio Menu" ^
  dir=in action=allow protocol=TCP localport=80,8080 profile=any
if errorlevel 1 goto failed

echo.
echo  Done. Other devices on this Wi-Fi can now open the menu.
echo.
echo  Find this PC's address by running   ipconfig
echo  and look for "IPv4 Address" (something like 192.168.1.20).
echo.
goto end

:failed
echo.
echo  FAILED - this window is not running as administrator.
echo  Close it, right-click the file, and pick "Run as administrator".
echo.

:end
pause
