@echo off
title NetShare Mobile App Runner (USB)
echo ========================================================
echo   NetShare Mobile Node App - Single Batch Runner
echo ========================================================
echo.

echo [Step 1/3] Checking connected ADB devices...
adb devices
echo.

echo [Step 2/3] Setting up ADB reverse port forwarding (8000 -> 8000)...
adb reverse tcp:8000 tcp:8000
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] ADB reverse failed. Please make sure your phone is plugged in with USB debugging enabled.
    pause
    exit /b %ERRORLEVEL%
)
echo Port 8000 successfully reversed over USB.
echo.

echo [Step 3/3] Launching Flutter app targeting connected phone...
cd /d "c:\Users\Muhammad Hashim\Desktop\NetshareCode\Netshare\netshare_node_app"
flutter run --dart-define=NETSHARE_ENV=usb

pause
