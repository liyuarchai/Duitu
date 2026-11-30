@echo off
setlocal

set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
set "TARGET=%~dp0design\design5\index.html"
set "PYTHONW=D:\python\pythonw.exe"
set "SERVER=%~dp0tools\duitu_server.py"

if not exist "%TARGET%" goto missing
if /i "%~1"=="--check" goto check
if not exist "%SERVER%" goto edge
if not exist "%PYTHONW%" goto edge
start "" /b "%PYTHONW%" "%SERVER%" --host 127.0.0.1 --port 8765
timeout /t 2 /nobreak >nul
if exist "%EDGE%" goto url
start "" "http://127.0.0.1:8765/"
goto end

:check
echo %TARGET%
echo %EDGE%
echo %SERVER%
goto end

:edge
set "URL=file:///%TARGET:\=/%"
start "" "%EDGE%" "%URL%"
goto end

:url
start "" "%EDGE%" --new-window "http://127.0.0.1:8765/app-v4"
goto end

:missing
echo design\design5\index.html not found.
pause
exit /b 1

:end
endlocal
