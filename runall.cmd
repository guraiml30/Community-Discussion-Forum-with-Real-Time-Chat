@echo off
REM ===========================================================================
REM  Agora - one command to build, start and health-check every service.
REM
REM    runall            build + start everything, wait until healthy, open browser
REM    runall status     show containers and health
REM    runall logs api   follow logs of one service (api, ws, web, db, redis, meili)
REM    runall test       run the API test-suite inside a container
REM    runall stop       stop everything (data is kept)
REM    runall reset      stop and DELETE all data (fresh demo data on next start)
REM
REM  Works from cmd, PowerShell, or by double-clicking. Needs only Docker Desktop.
REM ===========================================================================
setlocal
cd /d "%~dp0"
set "ACTION=%~1"
if "%ACTION%"=="" set "ACTION=up"

where docker >nul 2>nul
if errorlevel 1 (
  echo [X] Docker Desktop is not installed. Get it from https://www.docker.com/products/docker-desktop/
  goto fail
)
docker info >nul 2>nul
if errorlevel 1 (
  echo [X] Docker Desktop is not running. Open it from the Start menu, wait for "Engine running", then try again.
  goto fail
)

if /i "%ACTION%"=="up"     goto up
if /i "%ACTION%"=="start"  goto up
if /i "%ACTION%"=="status" goto status
if /i "%ACTION%"=="logs"   goto logs
if /i "%ACTION%"=="test"   goto test
if /i "%ACTION%"=="stop"   goto stop
if /i "%ACTION%"=="down"   goto stop
if /i "%ACTION%"=="reset"  goto reset
echo Unknown command "%ACTION%". Use: runall [up^|status^|logs^|test^|stop^|reset]
goto fail

:up
echo.
echo ^> Building and starting 6 services: db, redis, meili, api, ws, web
echo   (first run downloads and builds everything: about 5-10 minutes)
echo.
docker compose up -d --build
if errorlevel 1 goto fail

echo.
echo ^> Waiting for the API (creates tables and seeds demo data)...
set /a TRIES=0
:wait_api
set /a TRIES+=1
curl -fs http://localhost:3201/health >nul 2>nul && goto api_ok
if %TRIES% GEQ 120 (
  echo [X] The API did not become healthy. Last log lines:
  docker compose logs --tail 40 api
  goto fail
)
ping -n 3 127.0.0.1 >nul
goto wait_api
:api_ok
echo   api   OK

set /a TRIES=0
:wait_web
set /a TRIES+=1
curl -fs http://localhost:3200/login >nul 2>nul && goto web_ok
if %TRIES% GEQ 90 (
  echo [X] The web app did not start. Last log lines:
  docker compose logs --tail 40 web
  goto fail
)
ping -n 3 127.0.0.1 >nul
goto wait_web
:web_ok
echo   web   OK
curl -fs http://localhost:3202/health >nul 2>nul && (echo   ws    OK) || (echo   ws    still starting - chat will connect when it is ready)

echo.
echo ===========================================================
echo   All services are up!
echo.
echo   Web app       http://localhost:3200
echo   API health    http://localhost:3201/health
echo   Realtime      http://localhost:3202/health
echo.
echo   Demo logins (password demo1234 for all):
echo     admin@agora.dev   Priya, admin
echo     mod@agora.dev     Rahul, moderator
echo     alice@agora.dev   Alice, member
echo     bob@agora.dev     Bob, member
echo   Tip: open a second browser (or incognito) as Bob to see live chat.
echo ===========================================================
start "" http://localhost:3200
goto done

:status
docker compose ps
echo.
curl -fs http://localhost:3201/health >nul 2>nul && (echo   api   OK) || (echo   api   not responding)
curl -fs http://localhost:3202/health >nul 2>nul && (echo   ws    OK) || (echo   ws    not responding)
curl -fs http://localhost:3200/login  >nul 2>nul && (echo   web   OK) || (echo   web   not responding)
goto done

:logs
docker compose logs -f --tail 100 %2
goto done

:test
echo ^> API tests (logic + HTTP guards)
docker run --rm -v "%cd%\apps\api:/src:ro" node:20-bookworm-slim sh -c "cp -r /src /app && cd /app && rm -rf node_modules dist && npm install --silent && npx prisma generate >/dev/null && npm test"
goto done

:stop
docker compose down
echo Stopped. Your data is kept. Run "runall" to start again.
goto done

:reset
set /p "OK=Delete ALL data (posts, chats, users, uploads)? [y/N] "
if /i not "%OK%"=="y" goto done
docker compose down -v --remove-orphans
echo All data removed. Run "runall" for a fresh start with demo data.
goto done

:fail
echo.
if "%~1"=="" pause
exit /b 1

:done
if "%~1"=="" pause
exit /b 0
