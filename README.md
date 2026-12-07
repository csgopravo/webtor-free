# WEBTOR FREE — Web Tải & Xem Torrent Max Speed (GitHub Pages + Codespaces + Hybrid Engine)

Website kiểu `webtor.io` miễn phí 100%, không giới hạn tốc độ, chạy trực tiếp trên **GitHub Pages** (`https://csgopravo.github.io/webtor-free/`).

## 2 chế độ hoạt động tự động
1. **Max-Speed Hybrid Engine (`libtorrent 2.1.3` + `FFmpeg`)** — Khuyên dùng cho mọi file `.torrent` / Magnet TCP+UDP (RuTracker, 1337x, Nyaa...):
   - Khi mở `https://csgopravo.github.io/webtor-free/`, trang tự dò và kết nối **Engine Max Speed** (`http://127.0.0.1:8765` trên máy hoặc URL **GitHub Codespaces** / VPS nhập trong mục **Cài đặt Engine**).
   - Hỗ trợ **96+ Trackers (HTTP/HTTPS/UDP)** + **5 DHT Routers**, tải trực tiếp chuẩn HTTP Range (IDM/VLC), nén **ZIP streaming trực tiếp** (ZIP64), và **Remux/Transcode MKV→MP4** qua FFmpeg.
2. **Browser WebRTC Mode (Không cần server — chạy thuần trên GitHub Pages)**:
   - Tự kích hoạt khi chưa nối Engine backend: chạy thẳng WebTorrent trên trình duyệt với các WebRTC trackers (`wss://tracker.openwebtorrent.com`, `wss://tracker.webtorrent.dev`, `wss://tracker.btorrent.xyz`), xem cây thư mục, phát media và tải file ngay trong trình duyệt.

## Chạy Engine Max Speed miễn phí
- **Trên GitHub Codespaces (Cloud 100% trên GitHub)**: Bấm **Code → Codespaces → Create codespace on main** → tự build Docker và mở cổng `8080`.
- **Trên máy cá nhân (Windows)**: Chạy `run.bat` (hoặc `python server.py`), sau đó mở thẳng https://csgopravo.github.io/webtor-free/ — web tự động nối vào Engine Max Speed.
