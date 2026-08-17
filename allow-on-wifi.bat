@echo off
REM ============================================================
REM  Lets other devices on the same Wi-Fi open the digital menus.
REM  RIGHT-CLICK this file  ->  "Run as administrator".
REM  Only needs to be done once.
REM
REM  Ports opened:
REM     80, 8080   the server always listens on these
REM     3456       the port used by  node serve.js 3456
REM     3457       the encrypted one used by  --https
REM ============================================================

echo.
echo  Opening the firewall for the menu platform...
echo.

netsh advfirewall firewall delete rule name="Digital Menu Platform" >nul 2>&1

netsh advfirewall firewall add rule name="Digital Menu Platform" ^
  dir=in action=allow protocol=TCP localport=80,3456,3457,8080 profile=private,domain
if errorlevel 1 goto failed

echo.
echo  Done. Other devices on this Wi-Fi can now open the menus.
echo.
echo  The rule covers private and domain networks only, not public ones,
echo  so plugging into a cafe or airport Wi-Fi does not expose this PC.
echo.
echo  Find this PC's address by running   ipconfig
echo  and look for "IPv4 Address" (something like 192.168.1.19).
echo.
goto end

:failed
echo.
echo  FAILED - this window is not running as administrator.
echo  Close it, right-click the file, and pick "Run as administrator".
echo.

:end
pause
