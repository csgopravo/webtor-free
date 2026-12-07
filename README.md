# WEBTOR FREE — Web Tải & Xem Torrent Max Speed (Railway Ready)

Ứng dụng web kiểu `webtor.io` miễn phí, không quảng cáo, không giới hạn tốc độ, chạy trên Linux/Railway bằng `libtorrent 2.1.3` + `aiohttp` + `FFmpeg`.

## Tính năng chính
- **Mở Torrent On-Demand**: Dán Magnet URI / Info-Hash 40 ký tự hoặc kéo thả file `.torrent` để mở cây thư mục tức thì mà không tải thừa file không cần.
- **Tải trực tiếp Max Speed (BitTorrent → HTTP)**: Chuẩn `HTTP Range / 206 Partial Content`, hỗ trợ IDM đa luồng, không giới hạn tốc độ (`download_rate_limit=0`), TCP-preferred + Protocol Encryption + 5 DHT Routers + 80+ Public Trackers tự động nạp.
- **Nén ZIP Streaming trực tiếp**: Tải cả torrent hoặc từng thư mục con dưới dạng `.zip` (`ZIP_STORED` + ZIP64) truyền thẳng về trình duyệt mà không tạo file nén tạm trên ổ cứng.
- **Xem Video / MKV / Nghe nhạc / Xem ảnh / Đọc NFO trực tiếp**: Tích hợp sẵn FFmpeg hỗ trợ Remux MKV→MP4, Transcode mọi codec và nạp phụ đề `.srt`/`.vtt`.
- **Tự động quản lý Cache LRU**: Tự động dọn torrent cũ khi chạm hạn mức `MAX_CACHE_GB` hoặc quá thời gian nhàn rỗi, tránh đầy ổ đĩa trên Railway.
- **Bảo vệ tùy chọn (`ACCESS_PASSWORD`)**: Để trống để mở công khai như Webtor.io, hoặc đặt mật khẩu để dùng riêng tư (link tải trực tiếp / VLC tự kèm token ký an toàn).

## Deploy lên Railway từ GitHub
1. Push thư mục này lên một repo GitHub (Public hoặc Private).
2. Vào [Railway](https://railway.com) → **New Project** → **Deploy from GitHub repo** → chọn repo vừa tạo.
3. Railway tự động nhận diện `Dockerfile` và `railway.json` (healthcheck `/health`).
4. Vào tab **Settings → Networking → Generate Domain** để lấy link HTTPS công khai.
5. *(Khuyên dùng)* Nếu muốn giữ cache lớn hơn, gắn thêm **Volume** mount vào `/data` và chỉnh `MAX_CACHE_GB`.

## Biến môi trường (Railway Variables)
| Biến | Mặc định | Mô tả |
|------|----------|-------|
| `PORT` | `8080` | Railway tự cấp |
| `WEBTOR_CLOUD` | `1` | Bật chế độ Web Cloud (ẩn tính năng thư mục Windows nội bộ) |
| `DATA_DIR` | `/data` (nếu có) hoặc `/app/data` | Thư mục lưu cache & state |
| `MAX_CACHE_GB` | `4.0` | Hạn mức dung lượng cache tối đa (tự dọn LRU khi vượt) |
| `CACHE_TTL_MINUTES` | `60` | Tự động dọn torrent nhàn rỗi sau N phút (`0` = tắt) |
| `ACCESS_PASSWORD` | *(trống)* | Tùy chọn đặt mật khẩu truy cập web riêng tư |
| `DOWNLOAD_RATE_LIMIT` | `0` | Giới hạn tải xuống bytes/s (`0` = Không giới hạn) |
| `UPLOAD_RATE_LIMIT` | `0` | Giới hạn upload bytes/s (`0` = Không giới hạn) |

## Chạy thử trên máy cá nhân
```bash
pip install -r requirements.txt
python server.py
```
Mở trình duyệt tại `http://127.0.0.1:8765`.
