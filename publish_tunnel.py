"""Run WEBTOR FREE in sandboxed Cloud Mode + Cloudflare Quick Tunnel and auto-publish URL to GitHub."""

import json
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
CLOUDFLARED = BASE_DIR / "cloudflared.exe"
ENGINE_JSON = BASE_DIR / "docs" / "engine.json"
URL_RE = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")


def publish_engine_url(url: str) -> None:
    payload = {"url": url, "updated_at": int(time.time())}
    ENGINE_JSON.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    try:
        subprocess.run(["git", "add", "docs/engine.json"], cwd=BASE_DIR, check=True)
        diff = subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=BASE_DIR)
        if diff.returncode != 0:
            subprocess.run(
                ["git", "commit", "-m", "chore: update public Cloudflare tunnel endpoint"],
                cwd=BASE_DIR,
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            subprocess.run(
                ["git", "push", "origin", "main"],
                cwd=BASE_DIR,
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        print(f"PUBLISHED_ENGINE_JSON: {url}", flush=True)
    except Exception as exc:
        print(f"WARN_GIT_PUBLISH: {exc}", flush=True)


def main() -> None:
    if not CLOUDFLARED.is_file():
        print("ERROR: cloudflared.exe not found in tor-web directory.", flush=True)
        sys.exit(1)

    port = os.environ.get("PORT") or "8765"
    srv_env = os.environ.copy()
    srv_env["WEBTOR_CLOUD"] = "1"
    srv_env["PORT"] = port
    srv_env["HOST"] = "127.0.0.1"

    srv_proc = subprocess.Popen(
        [sys.executable, str(BASE_DIR / "server.py")],
        cwd=BASE_DIR,
        env=srv_env,
    )
    cf_proc = subprocess.Popen(
        [
            str(CLOUDFLARED),
            "tunnel",
            "--no-autoupdate",
            "--protocol",
            "http2",
            "--url",
            f"http://127.0.0.1:{port}",
        ],
        cwd=BASE_DIR,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )

    def cleanup(*_args) -> None:
        for proc in (cf_proc, srv_proc):
            if proc.poll() is None:
                proc.terminate()
        sys.exit(0)

    signal.signal(signal.SIGINT, cleanup)
    signal.signal(signal.SIGTERM, cleanup)

    published = False
    try:
        assert cf_proc.stdout is not None
        for line in cf_proc.stdout:
            m = URL_RE.search(line)
            if m and not published:
                url = m.group(0)
                print(f"PUBLIC_TUNNEL_URL: {url}", flush=True)
                print("GITHUB_PAGES_URL: https://csgopravo.github.io/webtor-free/", flush=True)
                publish_engine_url(url)
                published = True
    finally:
        cleanup()


if __name__ == "__main__":
    main()
