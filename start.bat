@echo off
cd /d "%~dp0"
echo Starting StoryClone Studio on http://127.0.0.1:8765 ...
start "" http://127.0.0.1:8765
python -m uvicorn app:app --host 127.0.0.1 --port 8765
pause
