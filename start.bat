@echo off
echo =========================================
echo   Robot System Startup
echo =========================================

echo [1/2] Building frontend...
cd frontend
call npm run build
if %errorlevel% neq 0 (
    echo.
    echo [ERROR] Frontend build failed!
    pause
    exit /b %errorlevel%
)
cd ..

echo.
echo [2/2] Starting Python backend and opening the three windows...
echo         face        http://localhost:8080/face
echo         control     http://localhost:8080/control
echo         simulation  http://localhost:8080/sim
echo.

:: Three windows tiled across the desktop: the face device is the robot's own
:: screen, control is the operator console, sim is the 3D humanoid twin.
:: Port 8080 matches PORT in .env (this used to say 8000 and opened dead tabs).
:: Give the server 4s to bind before Edge starts requesting pages.
start "" cmd /c "timeout /t 4 /nobreak >nul & start msedge --new-window --window-position=0,0 --window-size=960,1080 http://localhost:8080/face & start msedge --new-window --window-position=960,0 --window-size=960,1080 http://localhost:8080/control & start msedge --new-window --window-position=1920,0 --window-size=960,1080 http://localhost:8080/sim"

IF EXIST ".venv\Scripts\python.exe" GOTO RunVenv
GOTO RunGlobal

:RunVenv
cd frontend
..\.venv\Scripts\python.exe main.py
cd ..
GOTO End

:RunGlobal
echo [WARNING] Virtual environment not found! Please run click_to_install.bat first.
cd frontend
python main.py
cd ..
GOTO End

:End
pause
