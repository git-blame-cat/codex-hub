@echo off
setlocal
pushd "%~dp0" || exit /b 1
node "%~dp0src\main.mjs" --explicit-start
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
