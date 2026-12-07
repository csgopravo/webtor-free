"""WEBTOR FREE — Cloud & Local Max-Speed BitTorrent Streaming Engine (libtorrent 2.1.3)."""

import asyncio
import json
import mimetypes
import os
import re
import shutil
import socket
import subprocess
import time
import warnings
from pathlib import Path
from typing import Any, AsyncIterator, Callable

warnings.filterwarnings("ignore", category=DeprecationWarning)

import aiohttp
import libtorrent as lt
import psutil

FALLBACK_TRACKERS = [
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.stealth.si:80/announce",
    "udp://tracker.torrent.eu.org:451/announce",
    "udp://open.demonii.com:1337/announce",
    "udp://exodus.desync.com:6969/announce",
    "udp://open.tracker.cl:1337/announce",
    "udp://tracker.openbittorrent.com:6969/announce",
    "udp://tracker.dler.org:6969/announce",
    "udp://explodie.org:6969/announce",
    "udp://tracker.bittor.pw:1337/announce",
    "udp://tracker.tiny-vps.com:6969/announce",
    "udp://tracker.theoks.net:6969/announce",
    "udp://tracker-udp.gbitt.info:80/announce",
    "udp://retracker01-msk-virt.corbina.net:80/announce",
    "udp://opentracker.io:6969/announce",
    "udp://leet-tracker.moe:1337/announce",
    "udp://ipv4.tracker.harry.lu:80/announce",
    "udp://bt1.archive.org:6969/announce",
    "udp://bt2.archive.org:6969/announce",
    "udp://tracker.cyberia.is:6969/announce",
    "udp://tracker.moeking.me:6969/announce",
    "udp://tracker.altrosky.nl:6969/announce",
    "udp://tracker.birkenwald.de:6969/announce",
    "udp://tracker.ccp.ovh:6969/announce",
    "udp://tracker.filemail.com:6969/announce",
    "udp://tracker.fnix.net:6969/announce",
    "udp://tracker.kmzs123.cn:17272/announce",
    "udp://tracker.qu.ax:6969/announce",
    "udp://tracker.srv00.com:6969/announce",
    "udp://tracker.t-1.org:6969/announce",
    "udp://tracker.therarbg.to:6969/announce",
    "udp://tracker.tryhackx.org:6969/announce",
    "udp://uploads.android.com:6969/announce",
    "udp://www.torrent.eu.org:451/announce",
    "udp://ttk2.nbaonlineservice.com:6969/announce",
    "http://tracker.opentrackr.org:1337/announce",
    "http://open.tracker.cl:1337/announce",
    "http://tracker.qu.ax:6969/announce",
    "http://tracker.dler.org:6969/announce",
    "http://tracker.bt4g.com:2095/announce",
    "http://tracker.files.fm:6969/announce",
    "http://t.nyaatracker.com:80/announce",
    "http://open.acgnxtracker.com:80/announce",
    "http://tracker.mywaifu.best:6969/announce",
    "https://tracker.tamersunion.org:443/announce",
    "https://tracker.gbitt.info:443/announce",
    "https://tracker.aburaya.live:443/announce",
    "https://track3r.site:443/announce",
    "https://t1.hloli.org:443/announce",
    "https://tracker.pmman.tech:443/announce",
]

TRACKER_SOURCES = [
    "https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt",
    "https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_all_http.txt",
    "https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_all_https.txt",
    "https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_all_udp.txt",
]

DHT_ROUTERS = (
    "router.bittorrent.com:6881,"
    "dht.transmissionbt.com:6881,"
    "router.utorrent.com:6881,"
    "dht.libtorrent.org:25401,"
    "dht.aelitis.com:6881"
)

STATE_LABELS = {
    "checking_files": "Đang kiểm tra dữ liệu",
    "downloading_metadata": "Đang tải metadata...",
    "downloading": "Đang tải Max Speed",
    "finished": "Sẵn sàng",
    "seeding": "Đang seed",
    "checking_resume_data": "Đang nạp dữ liệu",
    "paused": "Tạm dừng",
    "completed": "Hoàn tất",
    "ready": "Sẵn sàng (On-Demand)",
    "error": "Lỗi",
}

VIDEO_EXTS = {".mp4", ".m4v", ".webm", ".mkv", ".avi", ".mov", ".ts", ".flv", ".wmv", ".ogv"}
AUDIO_EXTS = {".mp3", ".flac", ".wav", ".ogg", ".m4a", ".aac", ".opus", ".wma"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".svg"}
TEXT_EXTS = {
    ".nfo", ".txt", ".md", ".log", ".srt", ".vtt", ".ass",
    ".json", ".xml", ".ini", ".cfg", ".cue", ".sfv", ".m3u", ".m3u8",
}
ARCHIVE_EXTS = {".zip", ".7z", ".rar", ".tar", ".gz", ".xz", ".iso", ".bz2"}
EXE_EXTS = {".exe", ".msi", ".dmg", ".apk", ".pkg", ".deb"}
HEX40_RE = re.compile(r"^[0-9a-fA-F]{40}$")

EXTRA_MIME_TYPES = {
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mov": "video/quicktime",
    ".avi": "video/x-msvideo",
    ".ts": "video/mp2t",
    ".flv": "video/x-flv",
    ".flac": "audio/flac",
    ".opus": "audio/opus",
    ".m4a": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".nfo": "text/plain; charset=utf-8",
    ".srt": "text/plain; charset=utf-8",
    ".vtt": "text/vtt; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
}


def detect_cloud_mode() -> bool:
    env_val = os.environ.get("WEBTOR_CLOUD", "").strip().lower()
    if env_val in ("1", "true", "yes", "on"):
        return True
    if env_val in ("0", "false", "no", "off"):
        return False
    return os.name != "nt"


def resolve_data_dir(base_dir: Path) -> Path:
    env_dir = os.environ.get("DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    if os.name != "nt":
        vol = Path("/data")
        if vol.is_dir() and os.access(vol, os.W_OK):
            return vol
    return base_dir / "data"


def get_info_hash_hex(ih: Any) -> str:
    v1 = str(ih.v1)
    if v1 and v1 != "0" * 40:
        return v1.lower()
    return str(ih.v2)[:40].lower()


def classify_file(path_str: str) -> str:
    ext = Path(path_str).suffix.lower()
    if ext in VIDEO_EXTS:
        return "video"
    if ext in AUDIO_EXTS:
        return "audio"
    if ext in IMAGE_EXTS:
        return "image"
    if ext in TEXT_EXTS:
        return "text"
    if ext in ARCHIVE_EXTS:
        return "archive"
    if ext in EXE_EXTS:
        return "exe"
    return "other"


def guess_mime(path_str: str) -> str:
    ext = Path(path_str).suffix.lower()
    if ext in EXTRA_MIME_TYPES:
        return EXTRA_MIME_TYPES[ext]
    guessed, _ = mimetypes.guess_type(path_str)
    return guessed or "application/octet-stream"


def get_ffmpeg_path() -> str | None:
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg
        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).is_file():
            return exe
    except Exception:
        pass
    return None


def get_lan_ip() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        return sock.getsockname()[0]
    except Exception:
        return "127.0.0.1"
    finally:
        sock.close()


def _dedupe_trackers(items: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for item in items:
        t = item.strip()
        if t and t not in seen:
            seen.add(t)
            out.append(t)
    return out


def _read_slice(path: Path, offset: int, size: int) -> bytes:
    with open(path, "rb") as f:
        f.seek(offset)
        return f.read(size)


def _dir_size(path: Path) -> int:
    total = 0
    if not path.exists():
        return 0
    for root, _, files in os.walk(path):
        for fname in files:
            try:
                total += (Path(root) / fname).stat().st_size
            except OSError:
                pass
    return total


class TorrentEngine:
    """On-demand Webtor-style BitTorrent streaming & max-speed engine (Cloud + Local)."""

    def __init__(self, base_dir: Path, cloud_mode: bool | None = None) -> None:
        self.base_dir = base_dir
        self.cloud_mode = detect_cloud_mode() if cloud_mode is None else cloud_mode
        self.data_dir = resolve_data_dir(base_dir)
        self.torrents_dir = self.data_dir / "torrents"
        self.cache_dir = self.data_dir / "cache"
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.torrents_dir.mkdir(parents=True, exist_ok=True)
        self.cache_dir.mkdir(parents=True, exist_ok=True)

        self.config_path = self.data_dir / "config.json"
        self.state_path = self.data_dir / "state.json"
        self.trackers_path = self.data_dir / "trackers.txt"

        self.config: dict[str, Any] = self._load_config()
        self.trackers: list[str] = self._load_trackers()
        self.handles: dict[str, Any] = {}
        self.meta_records: dict[str, dict[str, Any]] = {}
        self.user_paused: set[str] = set()
        self.completed_stopped: set[str] = set()
        self.active_streams: dict[str, int] = {}
        self.peak_download_rate: int = 0
        self.ffmpeg_path: str | None = get_ffmpeg_path()
        self.lan_ip: str = get_lan_ip()
        self._running: bool = False
        self._last_evict_ts: float = 0.0

        self.ses = self._create_session()

    def _default_config(self) -> dict[str, Any]:
        default_save = str(self.cache_dir) if self.cloud_mode else str(self.base_dir.parent)
        return {
            "default_save_path": default_save,
            "download_rate_limit": max(0, int(os.environ.get("DOWNLOAD_RATE_LIMIT", "0"))),
            "upload_rate_limit": max(0, int(os.environ.get("UPLOAD_RATE_LIMIT", "0"))),
            "connections_limit": max(50, int(os.environ.get("CONNECTIONS_LIMIT", "2000"))),
            "active_downloads": max(1, int(os.environ.get("ACTIVE_DOWNLOADS", "50"))),
            "auto_stop_seeding": True,
            "max_cache_gb": max(0.5, float(os.environ.get("MAX_CACHE_GB", "4.0"))),
            "cache_ttl_minutes": max(0, int(os.environ.get("CACHE_TTL_MINUTES", "60"))),
        }

    def _load_config(self) -> dict[str, Any]:
        cfg = self._default_config()
        if self.config_path.exists():
            try:
                loaded = json.loads(self.config_path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    cfg.update(loaded)
            except Exception:
                pass
        if self.cloud_mode:
            cfg["default_save_path"] = str(self.cache_dir)
        else:
            try:
                Path(cfg["default_save_path"]).mkdir(parents=True, exist_ok=True)
            except Exception:
                cfg["default_save_path"] = str(self.cache_dir)
        self.config_path.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
        return cfg

    def _save_config(self) -> None:
        self.config_path.write_text(
            json.dumps(self.config, indent=2, ensure_ascii=False), encoding="utf-8"
        )

    def _load_trackers(self) -> list[str]:
        if self.trackers_path.exists():
            lines = self.trackers_path.read_text(encoding="utf-8").splitlines()
            merged = _dedupe_trackers(lines + FALLBACK_TRACKERS)
        else:
            merged = _dedupe_trackers(FALLBACK_TRACKERS)
        self.trackers_path.write_text("\n".join(merged), encoding="utf-8")
        return merged

    def _build_session_settings(self, listen_interfaces: str) -> dict[str, Any]:
        cfg = lt.high_performance_seed()
        cfg.update(
            {
                "user_agent": "qBittorrent/5.0.0",
                "listen_interfaces": listen_interfaces,
                "enable_dht": True,
                "enable_lsd": not self.cloud_mode,
                "enable_upnp": not self.cloud_mode,
                "enable_natpmp": not self.cloud_mode,
                "dht_bootstrap_nodes": DHT_ROUTERS,
                "announce_to_all_trackers": True,
                "announce_to_all_tiers": True,
                "download_rate_limit": int(self.config.get("download_rate_limit", 0)),
                "upload_rate_limit": int(self.config.get("upload_rate_limit", 0)),
                "active_downloads": int(self.config.get("active_downloads", 50)),
                "active_seeds": 50,
                "active_limit": 200,
                "connections_limit": int(self.config.get("connections_limit", 2000)),
                "connection_speed": 500,
                "torrent_connect_boost": 255,
                "aio_threads": 16,
                "hashing_threads": 4,
                "checking_mem_usage": 1024 if self.cloud_mode else 2048,
                "max_out_request_queue": 1500,
                "max_allowed_in_request_queue": 2000,
                "send_buffer_watermark": 3145728,
                "send_buffer_low_watermark": 1048576,
                "send_buffer_watermark_factor": 150,
                "mixed_mode_algorithm": 0,
                "out_enc_policy": 1,
                "in_enc_policy": 1,
            }
        )
        return cfg

    def _create_session(self) -> Any:
        primary = "0.0.0.0:6881" if self.cloud_mode else "0.0.0.0:6881,[::]:6881"
        fallback = "0.0.0.0:0" if self.cloud_mode else "0.0.0.0:0,[::]:0"
        try:
            return lt.session(self._build_session_settings(primary))
        except Exception:
            return lt.session(self._build_session_settings(fallback))

    def update_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        if not self.cloud_mode and "default_save_path" in updates and str(updates["default_save_path"]).strip():
            sp = str(updates["default_save_path"]).strip()
            Path(sp).mkdir(parents=True, exist_ok=True)
            self.config["default_save_path"] = sp
        for key in ("download_rate_limit", "upload_rate_limit", "connections_limit", "active_downloads", "cache_ttl_minutes"):
            if key in updates:
                self.config[key] = max(0, int(updates[key]))
        if "max_cache_gb" in updates:
            self.config["max_cache_gb"] = max(0.5, float(updates["max_cache_gb"]))
        if "auto_stop_seeding" in updates:
            self.config["auto_stop_seeding"] = bool(updates["auto_stop_seeding"])

        self._save_config()
        self.ses.apply_settings(
            {
                "download_rate_limit": int(self.config["download_rate_limit"]),
                "upload_rate_limit": int(self.config["upload_rate_limit"]),
                "connections_limit": int(self.config["connections_limit"]),
                "active_downloads": int(self.config["active_downloads"]),
            }
        )
        return dict(self.config)

    async def refresh_trackers(self) -> int:
        fetched: list[str] = []
        timeout = aiohttp.ClientTimeout(total=10)
        try:
            async with aiohttp.ClientSession(timeout=timeout) as client:
                for url in TRACKER_SOURCES:
                    try:
                        async with client.get(url) as resp:
                            if resp.status == 200:
                                fetched.extend((await resp.text()).splitlines())
                    except Exception:
                        continue
        except Exception:
            pass

        if fetched:
            self.trackers = _dedupe_trackers(fetched + FALLBACK_TRACKERS)
            self.trackers_path.write_text("\n".join(self.trackers), encoding="utf-8")

        for handle in list(self.handles.values()):
            if handle.is_valid():
                self._boost_handle(handle)
        return len(self.trackers)

    def _inject_trackers(self, handle: Any) -> None:
        existing = {t["url"] for t in handle.trackers()}
        for tr in self.trackers:
            if tr not in existing:
                handle.add_tracker({"url": tr, "tier": 1})

    def _boost_handle(self, handle: Any) -> None:
        handle.set_max_connections(400)
        self._inject_trackers(handle)
        handle.force_reannounce(0, -1, lt.reannounce_flags_t.ignore_min_interval)
        handle.force_dht_announce()

    def _cache_path_for(self, info_hash: str) -> Path:
        p = self.cache_dir / info_hash.lower()
        p.mkdir(parents=True, exist_ok=True)
        return p

    def _touch(self, info_hash: str) -> None:
        rec = self.meta_records.get(info_hash.lower())
        if rec is not None:
            rec["last_accessed"] = time.time()

    def _save_state(self) -> None:
        items = []
        for ih, rec in self.meta_records.items():
            entry = dict(rec)
            entry["user_paused"] = ih in self.user_paused
            entry["completed_stopped"] = ih in self.completed_stopped
            items.append(entry)
        self.state_path.write_text(
            json.dumps(items, indent=2, ensure_ascii=False), encoding="utf-8"
        )

    def restore_state(self) -> None:
        if not self.state_path.exists():
            return
        try:
            items = json.loads(self.state_path.read_text(encoding="utf-8"))
        except Exception:
            return
        if not isinstance(items, list):
            return

        for item in items:
            try:
                ih = str(item.get("info_hash", "")).lower()
                if not ih:
                    continue
                tfile = self.torrents_dir / f"{ih}.torrent"
                if item.get("kind") == "torrent" and tfile.exists():
                    self.open_torrent_bytes(
                        tfile.read_bytes(),
                        filename=item.get("source_name", ""),
                        persist=False,
                    )
                elif item.get("magnet"):
                    self.open_magnet(item["magnet"], persist=False)
                if ih in self.meta_records and "last_accessed" in item:
                    self.meta_records[ih]["last_accessed"] = float(item["last_accessed"])
            except Exception:
                continue

    def open_torrent_bytes(
        self,
        raw_bytes: bytes,
        filename: str = "",
        persist: bool = True,
    ) -> dict[str, Any]:
        """Open a .torrent file in Webtor on-demand mode."""
        ti = lt.torrent_info(raw_bytes)
        ih = get_info_hash_hex(ti.info_hashes())
        cache_dir = self._cache_path_for(ih)

        stored_torrent = self.torrents_dir / f"{ih}.torrent"
        stored_torrent.write_bytes(raw_bytes)

        if ih in self.handles and self.handles[ih].is_valid():
            h = self.handles[ih]
            self._touch(ih)
            self._boost_handle(h)
            return {"info_hash": ih, "name": ti.name(), "status": "existing"}

        params = lt.add_torrent_params()
        params.ti = ti
        params.save_path = str(cache_dir)
        params.storage_mode = lt.storage_mode_t.storage_mode_sparse
        params.flags |= lt.torrent_flags.default_dont_download
        h = self.ses.add_torrent(params)
        h.set_flags(lt.torrent_flags.auto_managed)
        h.resume()
        self._boost_handle(h)

        now = time.time()
        self.handles[ih] = h
        self.meta_records[ih] = {
            "info_hash": ih,
            "kind": "torrent",
            "source_name": filename or ti.name(),
            "magnet": lt.make_magnet_uri(ti),
            "cache_path": str(cache_dir),
            "full_download": False,
            "exported": False,
            "added_at": now,
            "last_accessed": now,
        }
        if persist:
            self._save_state()
        return {"info_hash": ih, "name": ti.name(), "status": "opened"}

    def open_magnet(self, text: str, persist: bool = True) -> list[dict[str, Any]]:
        """Open one or more magnet links or 40-char info-hashes in Webtor on-demand mode."""
        results: list[dict[str, Any]] = []
        for raw_line in text.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            if HEX40_RE.match(line):
                line = f"magnet:?xt=urn:btih:{line.lower()}"
            if not line.lower().startswith("magnet:?"):
                raise ValueError(f"Magnet hoặc Info-Hash không hợp lệ: {line[:60]}")

            pm = lt.parse_magnet_uri(line)
            ih = get_info_hash_hex(pm.info_hashes)
            cache_dir = self._cache_path_for(ih)

            if ih in self.handles and self.handles[ih].is_valid():
                h = self.handles[ih]
                self._touch(ih)
                self._boost_handle(h)
                results.append({"info_hash": ih, "name": h.status().name or ih, "status": "existing"})
                continue

            pm.save_path = str(cache_dir)
            pm.storage_mode = lt.storage_mode_t.storage_mode_sparse
            pm.flags |= lt.torrent_flags.default_dont_download
            h = self.ses.add_torrent(pm)
            h.set_flags(lt.torrent_flags.auto_managed)
            h.resume()
            self._boost_handle(h)

            now = time.time()
            self.handles[ih] = h
            self.meta_records[ih] = {
                "info_hash": ih,
                "kind": "magnet",
                "source_name": h.status().name or ih,
                "magnet": line,
                "cache_path": str(cache_dir),
                "full_download": False,
                "exported": False,
                "added_at": now,
                "last_accessed": now,
            }
            results.append({"info_hash": ih, "name": h.status().name or ih, "status": "opened"})

        if persist and results:
            self._save_state()
        return results

    def scan_save_dir_torrents(self) -> list[dict[str, Any]]:
        """Scan default_save_path for .torrent files (local desktop mode only)."""
        if self.cloud_mode:
            return []
        save_dir = Path(self.config["default_save_path"])
        if not save_dir.exists():
            return []
        found: list[dict[str, Any]] = []
        for p in sorted(save_dir.glob("*.torrent")):
            try:
                ti = lt.torrent_info(p.read_bytes())
                ih = get_info_hash_hex(ti.info_hashes())
                found.append(
                    {
                        "filename": p.name,
                        "path": str(p),
                        "size": p.stat().st_size,
                        "info_hash": ih,
                        "name": ti.name(),
                        "total_size": ti.total_size(),
                        "num_files": ti.num_files(),
                        "already_opened": ih in self.handles and self.handles[ih].is_valid(),
                    }
                )
            except Exception:
                continue
        return found

    def _ensure_active_for_file(self, ih: str, file_index: int, priority: int = 7) -> tuple[Any, Any]:
        h = self.handles.get(ih)
        if not h or not h.is_valid():
            raise KeyError(f"Không tìm thấy torrent: {ih}")
        s = h.status()
        if not s.has_metadata or s.torrent_file is None:
            raise RuntimeError("Torrent đang tải metadata, vui lòng đợi vài giây")
        ti = s.torrent_file
        if file_index < 0 or file_index >= ti.num_files():
            raise IndexError("File index ngoài phạm vi")

        self._touch(ih)
        self.user_paused.discard(ih)
        self.completed_stopped.discard(ih)
        if bool(s.flags & lt.torrent_flags.paused):
            h.set_flags(lt.torrent_flags.auto_managed)
            h.resume()

        prios = h.get_file_priorities()
        if file_index < len(prios) and prios[file_index] < 4:
            h.file_priority(file_index, priority)
            # Force immediate reannounce with left > 0 so trackers return full seeders
            self._boost_handle(h)
        elif s.num_peers == 0:
            self._boost_handle(h)
        return h, ti

    def get_file_meta(self, info_hash: str, file_index: int) -> dict[str, Any]:
        ih = info_hash.lower()
        h = self.handles.get(ih)
        if not h or not h.is_valid():
            raise KeyError("Không tìm thấy torrent")
        s = h.status()
        if not s.has_metadata or s.torrent_file is None:
            raise RuntimeError("Torrent chưa có metadata")
        ti = s.torrent_file
        if file_index < 0 or file_index >= ti.num_files():
            raise IndexError("File index không hợp lệ")
        self._touch(ih)
        fs = ti.files()
        rel_path = fs.file_path(file_index).replace("\\", "/")
        return {
            "index": file_index,
            "path": rel_path,
            "name": Path(rel_path).name,
            "size": int(fs.file_size(file_index)),
            "mime": guess_mime(rel_path),
            "media_type": classify_file(rel_path),
        }

    def get_zip_entries_meta(self, info_hash: str, prefix: str = "") -> tuple[str, list[dict[str, Any]]]:
        ih = info_hash.lower()
        h = self.handles.get(ih)
        if not h or not h.is_valid():
            raise KeyError("Không tìm thấy torrent")
        s = h.status()
        if not s.has_metadata or s.torrent_file is None:
            raise RuntimeError("Torrent chưa có metadata")
        self._touch(ih)
        ti = s.torrent_file
        fs = ti.files()
        norm_prefix = prefix.replace("\\", "/").strip("/")
        entries: list[dict[str, Any]] = []

        for idx in range(ti.num_files()):
            rel = fs.file_path(idx).replace("\\", "/")
            if norm_prefix:
                if not (rel == norm_prefix or rel.startswith(norm_prefix + "/")):
                    continue
                arcname = rel[len(norm_prefix) + 1 :] if rel.startswith(norm_prefix + "/") else Path(rel).name
            else:
                arcname = rel
            entries.append(
                {
                    "index": idx,
                    "arcname": arcname or Path(rel).name,
                    "size": int(fs.file_size(idx)),
                }
            )

        if not entries:
            raise FileNotFoundError("Không có file nào trong thư mục đã chọn")
        zip_name = Path(norm_prefix).name if norm_prefix else (ti.name() or ih)
        return zip_name, entries

    async def iter_file_range(
        self,
        info_hash: str,
        file_index: int,
        start: int,
        end: int,
        is_media: bool = False,
        is_disconnected: Callable[[], bool] | None = None,
    ) -> AsyncIterator[bytes]:
        """Stream exact byte range [start, end] inclusive on-demand at max speed."""
        ih = info_hash.lower()
        h, ti = self._ensure_active_for_file(ih, file_index, priority=7)
        fs = ti.files()
        file_size = int(fs.file_size(file_index))
        if file_size == 0 or start > end:
            return

        end = min(end, file_size - 1)
        rel_path = fs.file_path(file_index)
        cache_base = Path(self.meta_records[ih]["cache_path"])
        disk_path = cache_base / rel_path
        piece_len = max(1, int(ti.piece_length()))
        first_piece = ti.map_file(file_index, start, 1).piece
        last_piece = ti.map_file(file_index, end, 1).piece
        lookahead = max(16, min(96, (32 * 1024 * 1024) // piece_len))

        self.active_streams[ih] = self.active_streams.get(ih, 0) + 1
        last_window_piece = -1
        last_deadline_ts = 0.0

        try:
            if is_media and start == 0 and last_piece > first_piece:
                for tp in range(max(first_piece, last_piece - 1), last_piece + 1):
                    if not h.have_piece(tp):
                        h.set_piece_deadline(tp, 250)

            cursor = start
            while cursor <= end:
                if is_disconnected and is_disconnected():
                    break
                if not h.is_valid():
                    break

                self._touch(ih)
                pr = ti.map_file(file_index, cursor, 1)
                cur_piece = pr.piece
                offset_in_piece = pr.start
                now = time.monotonic()

                if cur_piece != last_window_piece or (now - last_deadline_ts) >= 2.0:
                    win_end = min(last_piece + 1, cur_piece + lookahead)
                    for p_idx in range(cur_piece, win_end):
                        if not h.have_piece(p_idx):
                            h.set_piece_deadline(p_idx, (p_idx - cur_piece) * 40)
                    last_window_piece = cur_piece
                    last_deadline_ts = now

                wait_loops = 0
                while not h.have_piece(cur_piece):
                    if is_disconnected and is_disconnected():
                        return
                    if not h.is_valid():
                        return
                    wait_loops += 1
                    if wait_loops % 150 == 0:
                        self._boost_handle(h)
                    await asyncio.sleep(0.03)

                avail = piece_len - offset_in_piece
                next_p = cur_piece + 1
                max_contig = min(last_piece, cur_piece + 16)
                while next_p <= max_contig and h.have_piece(next_p):
                    avail += piece_len
                    next_p += 1

                to_read = min(avail, end - cursor + 1, 512 * 1024)

                chunk = b""
                for _ in range(40):
                    if is_disconnected and is_disconnected():
                        return
                    if disk_path.exists():
                        chunk = await asyncio.to_thread(_read_slice, disk_path, cursor, to_read)
                        if len(chunk) == to_read:
                            break
                    await asyncio.sleep(0.025)

                if not chunk:
                    raise RuntimeError("Không đọc được dữ liệu từ cache sau khi tải piece")

                yield chunk
                cursor += len(chunk)
        finally:
            cur_cnt = self.active_streams.get(ih, 1) - 1
            if cur_cnt <= 0:
                self.active_streams.pop(ih, None)
            else:
                self.active_streams[ih] = cur_cnt

    def _export_cache_to_save_dir(self, ih: str) -> str:
        if self.cloud_mode:
            raise RuntimeError("Chế độ Cloud không hỗ trợ xuất ra ổ đĩa cục bộ")
        h = self.handles.get(ih)
        if not h or not h.is_valid():
            raise KeyError("Không tìm thấy torrent")
        s = h.status()
        if not s.has_metadata or s.torrent_file is None:
            raise RuntimeError("Chưa có metadata")
        ti = s.torrent_file
        fs = ti.files()
        cache_base = Path(self.meta_records[ih]["cache_path"])
        dest_base = Path(self.config["default_save_path"])
        dest_base.mkdir(parents=True, exist_ok=True)

        copied = 0
        for idx in range(ti.num_files()):
            rel = fs.file_path(idx)
            src = cache_base / rel
            if src.is_file():
                dst = dest_base / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
                copied += 1

        if copied == 0:
            raise RuntimeError("Chưa có file nào được tải xong để lưu ra ổ cứng")
        self.meta_records[ih]["exported"] = True
        self._save_state()
        target = dest_base / ti.name() if (dest_base / ti.name()).exists() else dest_base
        return str(target)

    def action(self, info_hash: str, act: str) -> dict[str, Any]:
        ih = info_hash.lower()
        h = self.handles.get(ih)
        if not h or not h.is_valid():
            raise KeyError(f"Không tìm thấy torrent: {info_hash}")
        self._touch(ih)

        if act == "pause":
            self.user_paused.add(ih)
            h.unset_flags(lt.torrent_flags.auto_managed)
            h.pause()
        elif act == "resume":
            self.user_paused.discard(ih)
            self.completed_stopped.discard(ih)
            h.set_flags(lt.torrent_flags.auto_managed)
            h.resume()
            self._boost_handle(h)
        elif act == "boost":
            self._boost_handle(h)
        elif act == "download_all":
            s = h.status()
            if not s.has_metadata or s.torrent_file is None:
                raise RuntimeError("Đang chờ metadata trước khi tải toàn bộ")
            self.user_paused.discard(ih)
            self.completed_stopped.discard(ih)
            h.prioritize_files([4] * s.torrent_file.num_files())
            h.set_flags(lt.torrent_flags.auto_managed)
            h.resume()
            self._boost_handle(h)
            self.meta_records[ih]["full_download"] = True
            self.meta_records[ih]["exported"] = False
        elif act == "save_to_disk":
            target = self._export_cache_to_save_dir(ih)
            return {"ok": True, "saved_to": target}
        elif act == "open_folder":
            if self.cloud_mode or os.name != "nt":
                raise RuntimeError("Chỉ hỗ trợ mở thư mục khi chạy trên Windows")
            dest_base = Path(self.config["default_save_path"])
            s = h.status()
            target = dest_base / s.name if s.name and (dest_base / s.name).exists() else dest_base
            if not target.exists():
                target = Path(self.meta_records[ih]["cache_path"])
            subprocess.Popen(["explorer.exe", str(target)])
            return {"ok": True, "opened": str(target)}
        else:
            raise ValueError(f"Hành động không hợp lệ: {act}")

        self._save_state()
        return {"ok": True, "info_hash": ih, "action": act}

    def remove(self, info_hash: str, delete_cache: bool = True) -> dict[str, Any]:
        ih = info_hash.lower()
        h = self.handles.pop(ih, None)
        if h and h.is_valid():
            if delete_cache:
                self.ses.remove_torrent(h, lt.options_t.delete_files)
            else:
                self.ses.remove_torrent(h)
        self.meta_records.pop(ih, None)
        self.user_paused.discard(ih)
        self.completed_stopped.discard(ih)
        self.active_streams.pop(ih, None)

        tfile = self.torrents_dir / f"{ih}.torrent"
        if tfile.exists():
            tfile.unlink(missing_ok=True)
        if delete_cache:
            cdir = self.cache_dir / ih
            if cdir.exists():
                shutil.rmtree(cdir, ignore_errors=True)
        self._save_state()
        return {"ok": True, "info_hash": ih}

    def clear_cache(self) -> dict[str, Any]:
        freed = _dir_size(self.cache_dir)
        for ih in list(self.handles.keys()):
            if self.active_streams.get(ih, 0) == 0:
                self.remove(ih, delete_cache=True)
        for child in list(self.cache_dir.iterdir()):
            if child.name in self.active_streams:
                continue
            if child.is_dir():
                shutil.rmtree(child, ignore_errors=True)
            else:
                child.unlink(missing_ok=True)
        return {"ok": True, "freed_bytes": freed}

    def enforce_cache_limits(self, now: float | None = None) -> list[str]:
        """Auto-evict oldest idle torrents when TTL expires or cache exceeds MAX_CACHE_GB."""
        now_ts = time.time() if now is None else now
        evicted: list[str] = []
        ttl_sec = int(self.config.get("cache_ttl_minutes", 60)) * 60
        max_bytes = int(float(self.config.get("max_cache_gb", 4.0)) * (1024 ** 3))

        # 1. TTL eviction for idle torrents
        if ttl_sec > 0:
            for ih, rec in list(self.meta_records.items()):
                if self.active_streams.get(ih, 0) > 0:
                    continue
                last = float(rec.get("last_accessed", rec.get("added_at", now_ts)))
                if (now_ts - last) > ttl_sec:
                    self.remove(ih, delete_cache=True)
                    evicted.append(ih)

        # 2. LRU size eviction if over quota or low disk (<512MB)
        def need_evict() -> bool:
            if max_bytes > 0 and _dir_size(self.cache_dir) > max_bytes:
                return True
            try:
                if psutil.disk_usage(str(self.cache_dir)).free < 512 * 1024 * 1024:
                    return True
            except Exception:
                pass
            return False

        if need_evict():
            idle_candidates = sorted(
                (
                    (float(rec.get("last_accessed", rec.get("added_at", 0))), ih)
                    for ih, rec in self.meta_records.items()
                    if self.active_streams.get(ih, 0) == 0
                ),
                key=lambda x: x[0],
            )
            for _, ih in idle_candidates:
                if not need_evict():
                    break
                self.remove(ih, delete_cache=True)
                evicted.append(ih)
        return evicted

    async def tick(self) -> None:
        self._running = True
        while self._running:
            try:
                total_dl = 0
                state_changed = False
                auto_stop = bool(self.config.get("auto_stop_seeding", True))

                for ih, h in list(self.handles.items()):
                    if not h.is_valid():
                        continue
                    s = h.status()
                    total_dl += s.download_rate
                    rec = self.meta_records.get(ih)

                    if s.has_metadata and s.torrent_file is not None and rec:
                        if rec.get("kind") == "magnet":
                            tfile = self.torrents_dir / f"{ih}.torrent"
                            if not tfile.exists():
                                try:
                                    ct = lt.create_torrent(s.torrent_file)
                                    tfile.write_bytes(lt.bencode(ct.generate()))
                                    rec["kind"] = "torrent"
                                    rec["source_name"] = s.torrent_file.name()
                                    state_changed = True
                                except Exception:
                                    pass

                        if (
                            not self.cloud_mode
                            and rec.get("full_download")
                            and not rec.get("exported")
                            and s.is_seeding
                        ):
                            try:
                                await asyncio.to_thread(self._export_cache_to_save_dir, ih)
                                state_changed = True
                            except Exception:
                                pass

                    if (
                        auto_stop
                        and s.total_wanted > 0
                        and s.is_seeding
                        and self.active_streams.get(ih, 0) == 0
                        and ih not in self.user_paused
                        and ih not in self.completed_stopped
                    ):
                        self.completed_stopped.add(ih)
                        h.unset_flags(lt.torrent_flags.auto_managed)
                        h.pause()
                        state_changed = True

                if total_dl > self.peak_download_rate:
                    self.peak_download_rate = total_dl
                if state_changed:
                    self._save_state()

                now_mono = time.monotonic()
                if now_mono - self._last_evict_ts >= 15.0:
                    self._last_evict_ts = now_mono
                    await asyncio.to_thread(self.enforce_cache_limits)
            except Exception:
                pass
            await asyncio.sleep(0.5)

    def shutdown(self) -> None:
        self._running = False
        self._save_state()

    def _serialize_torrent(self, ih: str, h: Any) -> dict[str, Any]:
        s = h.status()
        rec = self.meta_records.get(ih, {})
        raw_state = str(s.state)
        is_paused_flag = bool(s.flags & lt.torrent_flags.paused)

        files_list: list[dict[str, Any]] = []
        total_size = 0
        total_cached = 0
        any_wanted = False

        if s.has_metadata and s.torrent_file is not None:
            ti = s.torrent_file
            fs = ti.files()
            fp = h.file_progress()
            prios = h.get_file_priorities()
            total_size = int(ti.total_size())
            for idx in range(ti.num_files()):
                fsize = int(fs.file_size(idx))
                fdone = int(fp[idx]) if idx < len(fp) else 0
                prio = int(prios[idx]) if idx < len(prios) else 0
                if prio > 0:
                    any_wanted = True
                total_cached += fdone
                rel = fs.file_path(idx).replace("\\", "/")
                fprog = round((fdone / fsize) * 100.0, 1) if fsize > 0 else 100.0
                files_list.append(
                    {
                        "index": idx,
                        "path": rel,
                        "name": Path(rel).name,
                        "size": fsize,
                        "downloaded": fdone,
                        "progress": min(100.0, fprog),
                        "priority": prio,
                        "media_type": classify_file(rel),
                        "mime": guess_mime(rel),
                    }
                )

        if s.errc and s.errc.value() != 0:
            state_key = "error"
            state_label = f"Lỗi: {s.errc.message()}"
        elif not s.has_metadata:
            state_key = "downloading_metadata"
            state_label = STATE_LABELS["downloading_metadata"]
        elif not any_wanted and total_cached == 0:
            state_key = "ready"
            state_label = STATE_LABELS["ready"]
        elif (
            ih in self.completed_stopped
            or (s.is_seeding and is_paused_flag)
            or (total_size > 0 and total_cached >= total_size)
        ):
            state_key = "completed"
            state_label = STATE_LABELS["completed"]
        elif ih in self.user_paused:
            state_key = "paused"
            state_label = STATE_LABELS["paused"]
        else:
            state_key = raw_state
            state_label = STATE_LABELS.get(raw_state, raw_state)

        overall_prog = round((total_cached / total_size) * 100.0, 2) if total_size > 0 else 0.0
        dl_rate = int(s.download_rate)
        ul_rate = int(s.upload_rate)

        return {
            "info_hash": ih,
            "name": s.name or rec.get("source_name") or ih,
            "magnet": rec.get("magnet", f"magnet:?xt=urn:btih:{ih}"),
            "has_metadata": bool(s.has_metadata),
            "state_key": state_key,
            "state_label": state_label,
            "progress": min(100.0, overall_prog),
            "download_rate": dl_rate,
            "upload_rate": ul_rate,
            "num_peers": int(s.num_peers),
            "num_seeds": int(s.num_seeds),
            "total_size": total_size,
            "total_cached": total_cached,
            "active_streams": self.active_streams.get(ih, 0),
            "full_download": bool(rec.get("full_download", False)),
            "exported": bool(rec.get("exported", False)),
            "added_at": rec.get("added_at", 0),
            "files": files_list,
        }

    def get_torrent_detail(self, info_hash: str) -> dict[str, Any]:
        ih = info_hash.lower()
        h = self.handles.get(ih)
        if not h or not h.is_valid():
            raise KeyError("Không tìm thấy torrent")
        self._touch(ih)
        return self._serialize_torrent(ih, h)

    def get_swarm_debug(self) -> dict[str, Any]:
        """Return live per-torrent tracker/DHT diagnostics for cloud troubleshooting."""
        torrents_dbg = []
        for ih, h in list(self.handles.items()):
            if not h.is_valid():
                continue
            s = h.status()
            tr_summary = []
            for t in h.trackers()[:25]:
                tr_summary.append(
                    {
                        "url": t.get("url", ""),
                        "tier": t.get("tier", 0),
                        "verified": t.get("verified", False),
                        "fails": t.get("fails", 0),
                        "message": t.get("message", ""),
                    }
                )
            torrents_dbg.append(
                {
                    "info_hash": ih,
                    "state": str(s.state),
                    "paused": bool(s.flags & lt.torrent_flags.paused),
                    "auto_managed": bool(s.flags & lt.torrent_flags.auto_managed),
                    "total_wanted": int(s.total_wanted),
                    "num_peers": int(s.num_peers),
                    "num_seeds": int(s.num_seeds),
                    "list_peers": int(s.list_peers),
                    "list_seeds": int(s.list_seeds),
                    "connect_candidates": int(s.connect_candidates),
                    "tracker_count": len(h.trackers()),
                    "sample_trackers": tr_summary,
                }
            )
        return {
            "cloud_mode": self.cloud_mode,
            "is_dht_running": bool(self.ses.is_dht_running()),
            "listen_port": int(self.ses.listen_port()),
            "tracker_pool": len(self.trackers),
            "torrents": torrents_dbg,
        }

    def get_snapshot(self) -> dict[str, Any]:
        torrents: list[dict[str, Any]] = []
        global_dl = 0
        global_ul = 0
        active_peers = 0

        for ih, h in list(self.handles.items()):
            if not h.is_valid():
                continue
            item = self._serialize_torrent(ih, h)
            global_dl += item["download_rate"]
            global_ul += item["upload_rate"]
            active_peers += item["num_peers"]
            torrents.append(item)

        torrents.sort(key=lambda x: x.get("added_at", 0), reverse=True)
        if global_dl > self.peak_download_rate:
            self.peak_download_rate = global_dl

        try:
            disk_free = int(psutil.disk_usage(str(self.cache_dir)).free)
        except Exception:
            disk_free = 0

        max_cache_bytes = int(float(self.config.get("max_cache_gb", 4.0)) * (1024 ** 3))
        return {
            "global": {
                "cloud_mode": self.cloud_mode,
                "download_rate": global_dl,
                "upload_rate": global_ul,
                "peak_download_rate": self.peak_download_rate,
                "active_peers": active_peers,
                "tracker_count": len(self.trackers),
                "dht_routers": 5,
                "disk_free": disk_free,
                "cache_bytes": _dir_size(self.cache_dir),
                "max_cache_bytes": max_cache_bytes,
                "torrent_count": len(torrents),
                "has_ffmpeg": bool(self.ffmpeg_path),
                "lan_ip": self.lan_ip,
            },
            "config": dict(self.config),
            "torrents": torrents,
        }
