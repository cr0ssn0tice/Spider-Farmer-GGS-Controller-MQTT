@echo off
rem GGS Local starten: PHP falls vorhanden, sonst Python. Danach Chrome oder Edge verwenden.
cd /d "%~dp0"
where php >nul 2>nul
if %errorlevel%==0 (
  echo GGS Local mit PHP auf http://localhost:8642
  start "" http://localhost:8642/
  php -S 127.0.0.1:8642
  goto :eof
)
where py >nul 2>nul && (py -3 server.py & goto :eof)
where python >nul 2>nul && (python server.py & goto :eof)
echo Weder PHP noch Python gefunden. Python von python.org installieren.
pause
