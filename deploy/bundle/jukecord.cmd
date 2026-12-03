@echo off
rem jukecord, run from the folder it was unpacked into (scripts/bundle.ts writes this file into each Windows program,
rem @YTDLP@ filled in and with Windows line endings):
rem
rem   .\jukecord start       run jukecord here, until Ctrl+C (.\jukecord up: the same)
rem   .\jukecord open        a login link, opened in the default browser
rem   .\jukecord <command>   anything else goes to the jukecord command: np, add, skip, link, status ...
rem                          (.\jukecord version: its status, as with the front door of a checkout)
rem
rem Node.js, FFmpeg and yt-dlp are the ones in lib\ beside this file. The settings are in .env beside it (copy
rem .env.example) or in the environment, which wins over the file. The data lives in %LOCALAPPDATA%\jukecord unless
rem JUKECORD_DATA_DIR says elsewhere, so a newer release unpacked beside this one finds it.
setlocal EnableExtensions
set "here=%~dp0"
set "here=%here:~0,-1%"
set "settings=%here%\.env"
if not defined LOCALAPPDATA set "LOCALAPPDATA=%USERPROFILE%\AppData\Local"
call :default JUKECORD_DATA_DIR "%LOCALAPPDATA%\jukecord"
call :default JUKECORD_FFMPEG "%here%\lib\ffmpeg\ffmpeg.exe"
call :default JUKECORD_YTDLP "%here%\lib\yt-dlp\@YTDLP@"
rem What starts jukecord again when it restarts itself (the panel's Restart, a database move's switch): this script,
rem below, so jukecord offers the restart.
call :default JUKECORD_SUPERVISOR launcher
set "NODE_ENV=production"
set "node=%here%\lib\node\node.exe"
set "app=%here%\lib\app"
rem .env is named to Node only when it is there (Node says so about a file it was given that is not). The defaults
rem above are put in place by lib\defaults.cjs, which Node runs before jukecord, once it has read .env. The source is
rem already JavaScript, so Node's notice about stripping types would only be noise.
set "envfile="
if exist "%settings%" set envfile="--env-file=%settings%"
set preload="--require=%here%\lib\defaults.cjs"
set "quiet=--disable-warning=ExperimentalWarning"

if "%~1"=="" goto help
if /i "%~1"=="help" goto help
if /i "%~1"=="-h" goto help
if /i "%~1"=="--help" goto help
rem One of this file's own words with --help after it: the list, which says what each does (start --help started
rem jukecord).
for %%w in (start up down open version) do for %%h in (-h --help) do if /i "%~1 %~2"=="%%w %%h" goto helpall
if /i "%~1"=="down" goto down
rem .env as Node.js will read it, before anything does: a line it would read otherwise than written (a # inside a
rem value, a ~ in a path, the file saved as UTF-16 by PowerShell 5's >) stops every command but the help and down
rem here, each such line said with what to change (lib\envfile.cjs, exit 2), as the launcher for Linux and macOS does.
if exist "%settings%" "%node%" "%here%\lib\envfile.cjs" "%settings%" || exit /b 2
if /i "%~1"=="start" goto start
if /i "%~1"=="up" goto start
if /i "%~1"=="open" goto open
if /i "%~1"=="version" goto version
"%node%" %envfile% %preload% %quiet% "%app%\src\cli\main.js" %*
exit /b %errorlevel%

:start
rem Started again when it ends with 75, its restart; any other end is this script's end too, with its code.
"%node%" %envfile% %preload% %quiet% "%app%\src\main.js"
if "%errorlevel%"=="75" goto start
exit /b %errorlevel%

:open
rem The link through a file of its own, read back whole: what the command prints is a single line.
set "linkfile=%TEMP%\jukecord-link-%RANDOM%%RANDOM%.txt"
"%node%" %envfile% %preload% %quiet% "%app%\src\cli\main.js" link >"%linkfile%"
set "code=%errorlevel%"
rem No link: the command has said why (jukecord not running, say), and its exit code stays.
if not "%code%"=="0" (
  del "%linkfile%" 2>nul
  exit /b %code%
)
set /p url=<"%linkfile%"
del "%linkfile%"
echo %url%
start "" "%url%"
exit /b 0

:version
rem Its status, which names the version, with the words after it: up to eight, since cmd's list of every word given
rem keeps the first one. When jukecord does not answer (before its first start, say), the version of the programs in
rem this folder after the status's own words, since it needs no running jukecord (not in JSON, which a script reads
rem whole); the status's exit code stays.
"%node%" %envfile% %preload% %quiet% "%app%\src\cli\main.js" status %2 %3 %4 %5 %6 %7 %8 %9
set "code=%errorlevel%"
if "%code%"=="0" exit /b 0
for %%w in (%*) do if /i "%%~w"=="--json" exit /b %code%
"%node%" %envfile% %preload% %quiet% "%app%\src\cli\main.js" --version
exit /b %code%

:down
rem Windows has no signal another window can send to stop it as Ctrl+C does (saving where every server was).
>&2 echo jukecord: on Windows, jukecord stops with Ctrl+C in the window where .\jukecord start runs
exit /b 1

:help
rem help with a command after it: that command's help, from the command itself (.\jukecord help db, as its list says
rem to type it). The launcher's own words and help alone: its lines, then the command's whole list.
if "%~2"=="" goto helpall
for %%w in (start up down open version help) do if /i "%~2"=="%%w" goto helpall
"%node%" %envfile% %preload% %quiet% "%app%\src\cli\main.js" help %2 %3 %4 %5 %6 %7 %8 %9
exit /b %errorlevel%
:helpall
echo   start, up              run jukecord here, until Ctrl+C
echo   open                   a login link, opened in the default browser
echo.
"%node%" %envfile% %preload% %quiet% "%app%\src\cli\main.js" --help
exit /b %errorlevel%

rem A setting's value here when neither the environment nor .env gives one, an empty one (NAME=, NAME="") counting as
rem none, as it does for jukecord. Set here under its own name it would hide the file's value, since Node leaves alone
rem what the environment has; so it is handed over as jukecord.default.NAME, and lib\defaults.cjs puts it in place
rem once Node has read .env, each line as Node reads it.
:default
set "jukecord.default.%~1=%~2"
exit /b 0
