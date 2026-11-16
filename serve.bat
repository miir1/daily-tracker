@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo  데일리 체크 트래커 실행 중 (끄려면 이 창을 닫으세요)
echo  PC에서:  http://localhost:8510
echo  이 PC에서만 열림 (같은 와이파이의 다른 기기는 못 들어옴 - 비공개 파일 보호)
echo  폰은 https://miir1.github.io/daily-tracker/ 로
echo.
python -m http.server 8510 --bind 127.0.0.1
