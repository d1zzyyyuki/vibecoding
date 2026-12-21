@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
"%ProgramFiles%\nodejs\node.exe" "%~dp0Clash-Verge\edge-google.cjs" --run
set "result=%ERRORLEVEL%"
if "%result%"=="0" (
  echo Google OK. Local proxy and browser DNS settings verified.
) else (
  echo Check PolessVPN and Clash Verge. See Network-Check.cmd.
)
if /I not "%~1"=="/quiet" pause
exit /b %result%
