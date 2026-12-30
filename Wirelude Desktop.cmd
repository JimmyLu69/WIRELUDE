@echo off
setlocal
set "WIRELUDE_APP=1"
call "%~dp0Start Wirelude.cmd"
exit /b %errorlevel%
