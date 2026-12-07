@echo off
cd /d "%~dp0"
echo Starting WEBTOR FREE Public Engine (Cloudflare Tunnel + GitHub Pages auto-sync)...
python publish_tunnel.py
pause
