FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    WEBTOR_CLOUD=1 \
    PORT=8080 \
    MAX_CACHE_GB=4.0 \
    CACHE_TTL_MINUTES=60

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY engine.py server.py zip_stream.py ./
COPY static ./static

RUN mkdir -p /app/data/cache /app/data/torrents

EXPOSE 8080

CMD ["python", "server.py"]
