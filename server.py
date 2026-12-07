"""WEBTOR FREE — Unlimited-Speed Hybrid Webtor Server (GitHub Pages + Codespaces + Local)."""

import asyncio
import contextlib
import hashlib
import hmac
import json
import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote

from aiohttp import WSMsgType, web

from engine import TorrentEngine
from zip_stream import stream_zip_archive

BASE_DIR = Path(__file__).resolve().parent
DOCS_DIR = BASE_DIR / "docs"
RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
AUTH_COOKIE = "webtor_auth"


def _parse_bool(val: Any, default: bool = False) -> bool:
    if val is None:
        return default
    if isinstance(val, bool):
        return val
    return str(val).strip().lower() in {"1", "true", "yes", "on"}


def _content_disposition(kind: str, filename: str) -> str:
    ascii_safe = "".join(
        ch if 32 <= ord(ch) < 127 and ch not in {'"', "\\"} else "_" for ch in filename
    )
    ascii_safe = ascii_safe.strip() or "download.bin"
    return f"{kind}; filename=\"{ascii_safe}\"; filename*=UTF-8''{quote(filename)}"


def _parse_range_header(range_hdr: str | None, file_size: int) -> tuple[bool, int, int]:
    """Return (is_partial, start, end). Raises ValueError on unsatisfiable range."""
    if not range_hdr or file_size <= 0:
        return False, 0, max(0, file_size - 1)
    m = RANGE_RE.match(range_hdr.strip())
    if not m:
        return False, 0, file_size - 1
    s_raw, e_raw = m.group(1), m.group(2)
    if not s_raw and not e_raw:
        raise ValueError("Empty range")
    if not s_raw:
        suffix = int(e_raw)
        if suffix <= 0:
            raise ValueError("Invalid suffix")
        start = max(0, file_size - suffix)
        end = file_size - 1
    else:
        start = int(s_raw)
        end = int(e_raw) if e_raw else file_size - 1
    if start >= file_size or start > end:
        raise ValueError("Range out of bounds")
    end = min(end, file_size - 1)
    return True, start, end


def _make_auth_token(password: str) -> str:
    return hashlib.sha256(f"webtor-free-auth:{password}".encode("utf-8")).hexdigest()


def _is_authenticated(request: web.Request) -> bool:
    expected: str = request.app["auth_token"]
    if not expected:
        return True
    provided = request.cookies.get(AUTH_COOKIE) or request.query.get("token") or ""
    return hmac.compare_digest(provided, expected)


def _cors_headers(request: web.Request) -> dict[str, str]:
    origin = request.headers.get("Origin")
    hdrs = {
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, Range",
        "Access-Control-Expose-Headers": (
            "Content-Range, Content-Length, Accept-Ranges, Content-Disposition"
        ),
        "Access-Control-Allow-Private-Network": "true",
    }
    if origin:
        hdrs["Access-Control-Allow-Origin"] = origin
        hdrs["Access-Control-Allow-Credentials"] = "true"
        hdrs["Vary"] = "Origin"
    else:
        hdrs["Access-Control-Allow-Origin"] = "*"
    return hdrs


@web.middleware
async def cors_middleware(request: web.Request, handler):
    """Enable CORS + Private Network Access so GitHub Pages can connect to any Engine URL."""
    if request.method == "OPTIONS":
        return web.Response(status=204, headers=_cors_headers(request))
    try:
        resp = await handler(request)
    except web.HTTPException as exc:
        resp = exc
    if not resp.prepared:
        resp.headers.update(_cors_headers(request))
    return resp


@web.middleware
async def auth_middleware(request: web.Request, handler):
    if not request.app["auth_token"]:
        return await handler(request)
    path = request.path
    if (
        path in ("/", "/health", "/styles.css", "/app.js", "/favicon.ico")
        or path.startswith("/t/")
        or path.startswith("/static/")
        or path.startswith("/api/auth/")
    ):
        return await handler(request)
    if not _is_authenticated(request):
        return web.json_response({"error": "Yêu cầu đăng nhập mật khẩu truy cập"}, status=401)
    return await handler(request)


async def handle_health(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    return web.json_response(
        {
            "status": "ok",
            "cloud_mode": engine.cloud_mode,
            "ffmpeg": bool(engine.ffmpeg_path),
            "trackers": len(engine.trackers),
        }
    )


async def handle_auth_status(request: web.Request) -> web.Response:
    required = bool(request.app["auth_token"])
    authed = _is_authenticated(request)
    return web.json_response(
        {
            "auth_required": required,
            "authenticated": authed,
            "token": request.app["auth_token"] if (required and authed) else "",
        }
    )


async def handle_auth_login(request: web.Request) -> web.Response:
    password_cfg: str = request.app["access_password"]
    if not password_cfg:
        return web.json_response({"ok": True, "token": ""})
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "JSON không hợp lệ"}, status=400)
    entered = str(body.get("password", ""))
    if not hmac.compare_digest(entered, password_cfg):
        return web.json_response({"error": "Sai mật khẩu truy cập"}, status=401)
    token = request.app["auth_token"]
    resp = web.json_response({"ok": True, "token": token})
    resp.set_cookie(AUTH_COOKIE, token, httponly=True, samesite="Lax", max_age=86400 * 30)
    return resp


async def handle_index(request: web.Request) -> web.FileResponse:
    return web.FileResponse(DOCS_DIR / "index.html", headers={"Cache-Control": "no-cache"})


async def handle_css(request: web.Request) -> web.FileResponse:
    return web.FileResponse(DOCS_DIR / "styles.css", headers={"Cache-Control": "no-cache"})


async def handle_js(request: web.Request) -> web.FileResponse:
    return web.FileResponse(DOCS_DIR / "app.js", headers={"Cache-Control": "no-cache"})


async def handle_ws(request: web.Request) -> web.WebSocketResponse:
    ws = web.WebSocketResponse(heartbeat=20.0)
    await ws.prepare(request)
    engine: TorrentEngine = request.app["engine"]
    port: int = request.app["port"]
    request.app["ws_clients"].add(ws)

    async def sender_loop() -> None:
        try:
            while not ws.closed:
                snap = engine.get_snapshot()
                snap["global"]["port"] = port
                await ws.send_str(json.dumps({"type": "snapshot", "data": snap}))
                await asyncio.sleep(0.5)
        except (asyncio.CancelledError, ConnectionResetError, RuntimeError):
            pass

    sender_task = asyncio.create_task(sender_loop())
    try:
        async for msg in ws:
            if msg.type == WSMsgType.TEXT:
                try:
                    data = json.loads(msg.data)
                    if data.get("type") == "ping":
                        await ws.send_str(json.dumps({"type": "pong"}))
                except Exception:
                    pass
            elif msg.type in (WSMsgType.ERROR, WSMsgType.CLOSE):
                break
    finally:
        sender_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await sender_task
        request.app["ws_clients"].discard(ws)
    return ws


async def handle_state(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    snap = engine.get_snapshot()
    snap["global"]["port"] = request.app["port"]
    return web.json_response(snap)


async def handle_open_upload(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    reader = await request.multipart()
    files_data: list[tuple[str, bytes]] = []

    while True:
        part = await reader.next()
        if part is None:
            break
        if part.name in ("files", "file"):
            raw = await part.read(decode=False)
            if raw:
                files_data.append((part.filename or "upload.torrent", raw))

    if not files_data:
        return web.json_response({"error": "Chưa chọn file .torrent nào"}, status=400)

    opened: list[dict[str, Any]] = []
    errors: list[str] = []
    for fname, raw in files_data:
        try:
            opened.append(engine.open_torrent_bytes(raw, filename=fname))
        except Exception as exc:
            errors.append(f"{fname}: {exc}")

    if not opened and errors:
        return web.json_response({"error": "; ".join(errors)}, status=400)
    return web.json_response({"opened": opened, "errors": errors})


async def handle_open_magnet(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "JSON không hợp lệ"}, status=400)

    magnet = str(body.get("magnet") or body.get("magnets") or "").strip()
    if not magnet:
        return web.json_response({"error": "Chưa nhập Magnet URI hoặc Info-Hash"}, status=400)
    try:
        opened = engine.open_magnet(magnet)
    except Exception as exc:
        return web.json_response({"error": str(exc)}, status=400)
    return web.json_response({"opened": opened})


async def handle_folder_torrents(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    return web.json_response({"torrents": engine.scan_save_dir_torrents()})


async def handle_open_local(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    if engine.cloud_mode:
        return web.json_response({"error": "Không hỗ trợ trên chế độ Cloud"}, status=403)
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "JSON không hợp lệ"}, status=400)

    target_path = str(body.get("path", "")).strip()
    available = engine.scan_save_dir_torrents()
    allowed = {str(Path(it["path"]).resolve()): Path(it["path"]).resolve() for it in available}
    resolved = str(Path(target_path).resolve()) if target_path else ""
    if resolved not in allowed:
        return web.json_response({"error": "File .torrent không tồn tại trong thư mục lưu"}, status=404)
    p = allowed[resolved]
    res = engine.open_torrent_bytes(p.read_bytes(), filename=p.name)
    return web.json_response({"opened": [res]})


async def handle_torrent_detail(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    try:
        return web.json_response(engine.get_torrent_detail(request.match_info["info_hash"]))
    except KeyError as exc:
        return web.json_response({"error": str(exc)}, status=404)


async def _serve_torrent_file(request: web.Request, attachment: bool) -> web.StreamResponse:
    engine: TorrentEngine = request.app["engine"]
    info_hash = request.match_info["info_hash"]
    try:
        file_index = int(request.match_info["file_index"])
        meta = engine.get_file_meta(info_hash, file_index)
    except (KeyError, IndexError) as exc:
        return web.json_response({"error": str(exc)}, status=404)
    except Exception as exc:
        return web.json_response({"error": str(exc)}, status=400)

    file_size = meta["size"]
    try:
        is_partial, start, end = _parse_range_header(request.headers.get("Range"), file_size)
    except ValueError:
        return web.Response(
            status=416,
            headers={"Content-Range": f"bytes */{file_size}", "Accept-Ranges": "bytes"},
        )

    content_len = 0 if file_size == 0 else (end - start + 1)
    headers = {
        **_cors_headers(request),
        "Accept-Ranges": "bytes",
        "Content-Type": "application/octet-stream" if attachment else meta["mime"],
        "Content-Length": str(content_len),
        "Content-Disposition": _content_disposition(
            "attachment" if attachment else "inline", meta["name"]
        ),
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
    }
    if is_partial and file_size > 0:
        headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"

    status = 206 if (is_partial and file_size > 0) else 200
    if request.method == "HEAD" or file_size == 0:
        return web.Response(status=status, headers=headers)

    resp = web.StreamResponse(status=status, headers=headers)
    await resp.prepare(request)

    def is_disconnected() -> bool:
        return request.transport is None or request.transport.is_closing()

    is_media = (not attachment) and meta["media_type"] in ("video", "audio")
    try:
        async for chunk in engine.iter_file_range(
            info_hash, file_index, start, end, is_media=is_media, is_disconnected=is_disconnected
        ):
            if is_disconnected():
                break
            await resp.write(chunk)
        if not is_disconnected():
            await resp.write_eof()
    except (ConnectionResetError, asyncio.CancelledError, BrokenPipeError):
        pass
    return resp


async def handle_dl(request: web.Request) -> web.StreamResponse:
    return await _serve_torrent_file(request, attachment=True)


async def handle_stream(request: web.Request) -> web.StreamResponse:
    return await _serve_torrent_file(request, attachment=False)


async def handle_transcode(request: web.Request) -> web.StreamResponse:
    """Live FFmpeg remux/transcode endpoint for MKV/AVI/AC3/DTS playback in any browser."""
    engine: TorrentEngine = request.app["engine"]
    if not engine.ffmpeg_path:
        return web.json_response({"error": "Không tìm thấy FFmpeg trên server"}, status=501)

    info_hash = request.match_info["info_hash"]
    try:
        file_index = int(request.match_info["file_index"])
        engine.get_file_meta(info_hash, file_index)
    except Exception as exc:
        return web.json_response({"error": str(exc)}, status=404)

    mode = request.query.get("mode", "remux").strip().lower()
    try:
        start_sec = max(0.0, float(request.query.get("start", "0")))
    except ValueError:
        start_sec = 0.0

    port = request.app["port"]
    token = request.app["auth_token"]
    tok_qs = f"?token={quote(token)}" if token else ""
    src_url = f"http://127.0.0.1:{port}/stream/{info_hash}/{file_index}{tok_qs}"

    cmd = [engine.ffmpeg_path, "-hide_banner", "-loglevel", "error"]
    if start_sec > 0:
        cmd.extend(["-ss", f"{start_sec:.2f}"])
    cmd.extend(["-i", src_url, "-map", "0:v:0?", "-map", "0:a:0?"])

    if mode == "transcode":
        cmd.extend(["-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-pix_fmt", "yuv420p"])
    else:
        cmd.extend(["-c:v", "copy"])

    cmd.extend([
        "-c:a", "aac", "-b:a", "192k", "-ac", "2",
        "-movflags", "frag_keyframe+empty_moov+default_base_moof",
        "-f", "mp4", "pipe:1",
    ])

    resp = web.StreamResponse(
        status=200,
        headers={
            **_cors_headers(request),
            "Content-Type": "video/mp4",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
        },
    )
    await resp.prepare(request)

    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        assert proc.stdout is not None
        while True:
            if request.transport is None or request.transport.is_closing():
                break
            chunk = await proc.stdout.read(65536)
            if not chunk:
                break
            await resp.write(chunk)
        if request.transport is not None and not request.transport.is_closing():
            await resp.write_eof()
    except (ConnectionResetError, asyncio.CancelledError, BrokenPipeError):
        pass
    finally:
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
            with contextlib.suppress(Exception):
                await proc.wait()
    return resp


async def handle_zip(request: web.Request) -> web.StreamResponse:
    """On-the-fly streaming uncompressed ZIP archive of a torrent or subfolder."""
    engine: TorrentEngine = request.app["engine"]
    info_hash = request.match_info["info_hash"]
    prefix = request.query.get("prefix", "")

    try:
        zip_base, entries_meta = engine.get_zip_entries_meta(info_hash, prefix=prefix)
    except (KeyError, FileNotFoundError) as exc:
        return web.json_response({"error": str(exc)}, status=404)
    except Exception as exc:
        return web.json_response({"error": str(exc)}, status=400)

    zip_filename = f"{zip_base}.zip"
    resp = web.StreamResponse(
        status=200,
        headers={
            **_cors_headers(request),
            "Content-Type": "application/zip",
            "Content-Disposition": _content_disposition("attachment", zip_filename),
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
        },
    )
    await resp.prepare(request)

    def is_disconnected() -> bool:
        return request.transport is None or request.transport.is_closing()

    def build_entries():
        for em in entries_meta:
            fsize = em["size"]
            if fsize <= 0:
                async def empty_gen():
                    if False:
                        yield b""
                yield (em["arcname"], 0, empty_gen())
            else:
                yield (
                    em["arcname"],
                    fsize,
                    engine.iter_file_range(
                        info_hash, em["index"], 0, fsize - 1, is_media=False, is_disconnected=is_disconnected
                    ),
                )

    try:
        await stream_zip_archive(resp, build_entries())
        if not is_disconnected():
            await resp.write_eof()
    except (ConnectionResetError, asyncio.CancelledError, BrokenPipeError):
        pass
    return resp


async def handle_action(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    info_hash = request.match_info["info_hash"]
    try:
        body = await request.json()
        act = str(body.get("action", "")).strip()
        return web.json_response(engine.action(info_hash, act))
    except KeyError as exc:
        return web.json_response({"error": str(exc)}, status=404)
    except Exception as exc:
        return web.json_response({"error": str(exc)}, status=400)


async def handle_delete(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    info_hash = request.match_info["info_hash"]
    delete_cache = _parse_bool(request.query.get("delete_cache"), default=True)
    try:
        return web.json_response(engine.remove(info_hash, delete_cache=delete_cache))
    except Exception as exc:
        return web.json_response({"error": str(exc)}, status=400)


async def handle_clear_cache(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    return web.json_response(engine.clear_cache())


async def handle_settings(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    try:
        body = await request.json()
        return web.json_response({"config": engine.update_settings(body)})
    except Exception as exc:
        return web.json_response({"error": str(exc)}, status=400)


async def handle_refresh_trackers(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    count = await engine.refresh_trackers()
    return web.json_response({"tracker_count": count})


async def handle_debug_swarm(request: web.Request) -> web.Response:
    engine: TorrentEngine = request.app["engine"]
    return web.json_response(engine.get_swarm_debug())


async def on_startup(app: web.Application) -> None:
    engine: TorrentEngine = app["engine"]
    engine.restore_state()
    app["tick_task"] = asyncio.create_task(engine.tick())
    app["tracker_task"] = asyncio.create_task(engine.refresh_trackers())


async def on_cleanup(app: web.Application) -> None:
    engine: TorrentEngine = app["engine"]
    engine.shutdown()
    for key in ("tick_task", "tracker_task"):
        task = app.get(key)
        if task:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
    for ws in list(app["ws_clients"]):
        await ws.close()


def create_app(
    port: int = 8765,
    access_password: str | None = None,
    cloud_mode: bool | None = None,
) -> web.Application:
    app = web.Application(
        client_max_size=50 * 1024 * 1024,
        middlewares=[cors_middleware, auth_middleware],
    )
    pw = os.environ.get("ACCESS_PASSWORD", "").strip() if access_password is None else access_password.strip()
    app["access_password"] = pw
    app["auth_token"] = _make_auth_token(pw) if pw else ""
    app["engine"] = TorrentEngine(BASE_DIR, cloud_mode=cloud_mode)
    app["ws_clients"] = set()
    app["port"] = port
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)

    app.router.add_get("/", handle_index)
    app.router.add_get("/styles.css", handle_css)
    app.router.add_get("/app.js", handle_js)
    app.router.add_get("/t/{info_hash}", handle_index)
    app.router.add_get("/health", handle_health)
    app.router.add_get("/api/auth/status", handle_auth_status)
    app.router.add_get("/api/auth/login", handle_auth_login)
    app.router.add_post("/api/auth/login", handle_auth_login)
    app.router.add_get("/ws", handle_ws)
    app.router.add_get("/api/state", handle_state)
    app.router.add_post("/api/open/upload", handle_open_upload)
    app.router.add_post("/api/open/magnet", handle_open_magnet)
    app.router.add_get("/api/folder-torrents", handle_folder_torrents)
    app.router.add_post("/api/open/local", handle_open_local)
    app.router.add_get("/api/torrents/{info_hash}", handle_torrent_detail)
    app.router.add_route("HEAD", "/dl/{info_hash}/{file_index}/{filename:.*}", handle_dl)
    app.router.add_route("GET", "/dl/{info_hash}/{file_index}/{filename:.*}", handle_dl)
    app.router.add_route("HEAD", "/stream/{info_hash}/{file_index}", handle_stream)
    app.router.add_route("GET", "/stream/{info_hash}/{file_index}", handle_stream)
    app.router.add_get("/transcode/{info_hash}/{file_index}", handle_transcode)
    app.router.add_get("/zip/{info_hash}", handle_zip)
    app.router.add_post("/api/torrents/{info_hash}/action", handle_action)
    app.router.add_delete("/api/torrents/{info_hash}", handle_delete)
    app.router.add_post("/api/cache/clear", handle_clear_cache)
    app.router.add_post("/api/settings", handle_settings)
    app.router.add_post("/api/trackers/refresh", handle_refresh_trackers)
    app.router.add_get("/api/debug/swarm", handle_debug_swarm)
    if DOCS_DIR.exists():
        app.router.add_static("/static", DOCS_DIR, show_index=False)
    return app


if __name__ == "__main__":
    host = os.environ.get("HOST") or os.environ.get("TORMAX_HOST") or "0.0.0.0"
    port = int(os.environ.get("PORT") or os.environ.get("TORMAX_PORT") or "8765")
    app = create_app(port=port)
    mode_label = "CLOUD" if app["engine"].cloud_mode else "LOCAL"
    print(f"WEBTOR FREE [{mode_label}] listening on http://{host}:{port}", flush=True)
    web.run_app(app, host=host, port=port, print=None)
