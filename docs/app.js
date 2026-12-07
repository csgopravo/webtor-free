const WEBRTC_TRACKERS = [
  "wss://tracker.openwebtorrent.com",
  "wss://tracker.webtorrent.dev",
  "wss://tracker.btorrent.xyz",
  "wss://tracker.fastcast.nz",
];
const WEBTORRENT_CDN = "https://cdn.jsdelivr.net/npm/webtorrent@1.9.7/webtorrent.min.js";
const LOCAL_DEFAULT_ENGINE = "http://127.0.0.1:8765";
const ENGINE_MANIFEST_URLS = [
  "https://raw.githubusercontent.com/csgopravo/webtor-free/main/docs/engine.json",
  "./engine.json",
];

const state = {
  mode: "init", // "backend" | "webrtc"
  apiBase: "",  // "" for same-origin backend, or "http://127.0.0.1:8765" / "https://..."
  snapshot: null,
  authToken: "",
  cloudMode: true,
  currentHash: null,
  cwdPath: "",
  searchQuery: "",
  media: null,
  subtitleUrl: null,
  lastTreeKey: "",
  ws: null,
  wtClient: null,
  wtTorrents: new Map(), // infoHash -> WebTorrent torrent object
  wtTimer: null,
};

const $ = (id) => document.getElementById(id);

const ICONS = {
  folder: "📁",
  video: "🎬",
  audio: "🎵",
  image: "🖼️",
  text: "📄",
  archive: "📦",
  exe: "⚙️",
  other: "📎",
};

function classifyName(name) {
  const m = String(name || "").toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = m ? `.${m[1]}` : "";
  if ([".mp4", ".m4v", ".webm", ".mkv", ".avi", ".mov", ".ts", ".flv", ".ogv"].includes(ext)) return "video";
  if ([".mp3", ".flac", ".wav", ".ogg", ".m4a", ".aac", ".opus"].includes(ext)) return "audio";
  if ([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".svg"].includes(ext)) return "image";
  if ([".nfo", ".txt", ".md", ".log", ".srt", ".vtt", ".json", ".xml", ".ini", ".cfg"].includes(ext)) return "text";
  if ([".zip", ".7z", ".rar", ".tar", ".gz", ".xz", ".iso"].includes(ext)) return "archive";
  if ([".exe", ".msi", ".dmg", ".apk", ".pkg", ".deb"].includes(ext)) return "exe";
  return "other";
}

function fmtBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = Number(bytes);
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(2)} ${units[idx]}`;
}

function fmtSpeed(bps) {
  return `${fmtBytes(bps)}/s`;
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function apiUrl(path) {
  const base = state.apiBase.replace(/\/+$/, "");
  return `${base}${path}`;
}

function withToken(path) {
  const full = apiUrl(path);
  if (!state.authToken) return full;
  const sep = full.includes("?") ? "&" : "?";
  return `${full}${sep}token=${encodeURIComponent(state.authToken)}`;
}

function toast(msg, isErr = false) {
  const el = document.createElement("div");
  el.className = `toast${isErr ? " err" : ""}`;
  el.textContent = msg;
  $("toastStack").appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

async function copyText(text, label = "Đã copy") {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    toast(label);
  }
}

async function apiJson(path, opts = {}) {
  const res = await fetch(apiUrl(path), { credentials: "include", ...opts });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    $("authGate").classList.remove("hidden");
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function probeHealth(baseUrl, timeoutMs = 1500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const clean = baseUrl.replace(/\/+$/, "");
    const res = await fetch(`${clean}/health`, { signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) return null;
    const j = await res.json();
    return j && j.status === "ok" ? j : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function getTorrentByHash(hash) {
  if (!state.snapshot || !hash) return null;
  return (state.snapshot.torrents || []).find((t) => t.info_hash === hash) || null;
}

/* WEBTORRENT BROWSER FALLBACK ENGINE (Pure GitHub Pages Mode) */
function loadWebTorrentScript() {
  if (window.WebTorrent) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const sc = document.createElement("script");
    sc.src = WEBTORRENT_CDN;
    sc.async = true;
    sc.onload = () => (window.WebTorrent ? resolve() : reject(new Error("WebTorrent không khả dụng")));
    sc.onerror = () => reject(new Error("Không nạp được WebTorrent CDN"));
    document.head.appendChild(sc);
  });
}

async function ensureWebTorrentClient() {
  if (state.wtClient) return state.wtClient;
  await loadWebTorrentScript();
  state.wtClient = new window.WebTorrent();
  state.wtClient.on("error", (err) => toast(err.message || "Lỗi WebRTC", true));
  if (!state.wtTimer) {
    state.wtTimer = setInterval(() => {
      if (state.mode === "webrtc") renderSnapshot(buildWebRtcSnapshot());
    }, 600);
  }
  return state.wtClient;
}

function buildWebRtcSnapshot() {
  const torrents = [];
  let dl = 0, ul = 0, peers = 0;

  for (const [ih, t] of state.wtTorrents.entries()) {
    const ready = Boolean(t.ready);
    const files = (t.files || []).map((f, idx) => {
      const fprog = Math.round((f.progress || 0) * 1000) / 10;
      return {
        index: idx,
        path: f.path.replace(/\\/g, "/"),
        name: f.name,
        size: f.length || 0,
        downloaded: f.downloaded || 0,
        progress: Math.min(100, fprog),
        priority: 4,
        media_type: classifyName(f.name),
      };
    });
    const tDl = t.downloadSpeed || 0;
    const tUl = t.uploadSpeed || 0;
    const tPeers = t.numPeers || 0;
    dl += tDl;
    ul += tUl;
    peers += tPeers;

    let stateKey = "downloading_metadata";
    let stateLabel = "Đang tìm metadata (WebRTC)...";
    if (ready) {
      if (t.done) {
        stateKey = "completed";
        stateLabel = "Hoàn tất";
      } else if (tPeers > 0 || tDl > 0) {
        stateKey = "downloading";
        stateLabel = "Đang tải (WebRTC)";
      } else {
        stateKey = "ready";
        stateLabel = "Sẵn sàng (WebRTC)";
      }
    }

    torrents.push({
      info_hash: ih,
      name: t.name || ih,
      magnet: t.magnetURI || `magnet:?xt=urn:btih:${ih}`,
      has_metadata: ready,
      state_key: stateKey,
      state_label: stateLabel,
      progress: Math.round((t.progress || 0) * 10000) / 100,
      download_rate: tDl,
      upload_rate: tUl,
      num_peers: tPeers,
      num_seeds: tPeers,
      total_size: t.length || 0,
      total_cached: t.downloaded || 0,
      added_at: t._addedAt || 0,
      files,
    });
  }
  torrents.sort((a, b) => (b.added_at || 0) - (a.added_at || 0));
  return {
    global: {
      cloud_mode: true,
      webrtc_mode: true,
      download_rate: dl,
      upload_rate: ul,
      peak_download_rate: dl,
      active_peers: peers,
      tracker_count: WEBRTC_TRACKERS.length,
      dht_routers: 0,
      disk_free: 0,
      cache_bytes: 0,
      max_cache_bytes: 0,
      torrent_count: torrents.length,
      has_ffmpeg: false,
      lan_ip: "",
    },
    config: {},
    torrents,
  };
}

async function openInWebRtc(source) {
  const client = await ensureWebTorrentClient();
  return new Promise((resolve, reject) => {
    try {
      const t = client.add(source, { announce: WEBRTC_TRACKERS });
      t._addedAt = Date.now();
      const register = () => {
        if (!t.infoHash) return;
        const ih = t.infoHash.toLowerCase();
        state.wtTorrents.set(ih, t);
        renderSnapshot(buildWebRtcSnapshot());
        resolve({ info_hash: ih, name: t.name || ih });
      };
      if (t.infoHash) register();
      t.once("infoHash", register);
      t.once("metadata", () => {
        if (t.infoHash) {
          state.wtTorrents.set(t.infoHash.toLowerCase(), t);
          renderSnapshot(buildWebRtcSnapshot());
        }
      });
      t.on("error", (err) => reject(err));
    } catch (err) {
      reject(err);
    }
  });
}

/* MODE LAYOUT */
function applyModeUI() {
  const isBackend = state.mode === "backend";
  const isCloud = !isBackend || Boolean(state.snapshot?.global?.cloud_mode);
  state.cloudMode = isCloud;

  $("webrtcNotice").classList.toggle("hidden", isBackend);
  $("backendSettingsSection").classList.toggle("hidden", !isBackend);
  $("btnSaveSettings").classList.toggle("hidden", !isBackend);
  $("btnZipRoot").classList.toggle("hidden", !isBackend);
  $("btnDrawerClearCache").classList.toggle("hidden", !isBackend);

  if (isBackend) {
    $("modePill").textContent = isCloud ? "MAX SPEED ENGINE • CLOUD" : "MAX SPEED ENGINE • LOCAL";
    $("modePill").className = "pill-unlimited";
  } else {
    $("modePill").textContent = "GITHUB PAGES • BROWSER WEBRTC";
    $("modePill").className = "pill-unlimited webrtc";
    $("wsBadge").textContent = "WEBRTC";
    $("wsBadge").className = "ws-badge webrtc";
  }

  $("localShelfCard").classList.toggle("hidden", isCloud);
  $("homeShelves").classList.toggle("single", isCloud);
  $("btnDownloadAll").classList.toggle("hidden", isCloud);
  $("savePathField").classList.toggle("hidden", isCloud);
  if (isCloud) $("btnSaveDisk").classList.add("hidden");
}

/* ROUTING (Hash routing works on both GitHub Pages and Python Backend) */
function parseRouteHash() {
  const hm = location.hash.match(/^#\/t\/([0-9a-fA-F]{40})$/);
  if (hm) return hm[1].toLowerCase();
  const pm = location.pathname.match(/^\/t\/([0-9a-fA-F]{40})$/);
  if (pm) return pm[1].toLowerCase();
  return null;
}

function openExplorer(infoHash, pushUrl = true) {
  const hash = infoHash.toLowerCase();
  const changed = state.currentHash !== hash;
  state.currentHash = hash;
  if (changed) {
    state.cwdPath = "";
    state.searchQuery = "";
    $("fileSearch").value = "";
    closeMediaStage();
    state.lastTreeKey = "";
  }
  if (pushUrl) {
    location.hash = `#/t/${hash}`;
  }
  $("viewHome").classList.add("hidden");
  $("viewExplorer").classList.remove("hidden");
  $("libraryDrawer").classList.add("hidden");
  renderExplorer();
}

function goHome(pushUrl = true) {
  state.currentHash = null;
  state.cwdPath = "";
  closeMediaStage();
  if (pushUrl) {
    history.pushState({}, "", location.pathname + location.search);
  }
  $("viewExplorer").classList.add("hidden");
  $("viewHome").classList.remove("hidden");
  if (state.mode === "backend" && !state.cloudMode) refreshLocalShelf();
  renderHomeLibrary();
}

/* MEDIA STAGE */
function closeMediaStage() {
  state.media = null;
  const vp = $("videoPlayer");
  vp.pause();
  vp.removeAttribute("src");
  vp.load();
  const ap = $("audioPlayer");
  ap.pause();
  ap.removeAttribute("src");
  ap.load();
  $("imagePreview").removeAttribute("src");
  $("textPreview").textContent = "";
  $("videoWrap").classList.add("hidden");
  $("audioWrap").classList.add("hidden");
  $("imageWrap").classList.add("hidden");
  $("textWrap").classList.add("hidden");
  $("mediaStage").classList.add("hidden");
}

function setVideoSource(hash, fileIndex, mode) {
  const vp = $("videoPlayer");
  const curTime = Number.isFinite(vp.currentTime) ? vp.currentTime : 0;
  let url = `/stream/${hash}/${fileIndex}`;
  if (mode === "remux") url = `/transcode/${hash}/${fileIndex}?mode=remux&start=${curTime.toFixed(1)}`;
  else if (mode === "transcode") url = `/transcode/${hash}/${fileIndex}?mode=transcode&start=${curTime.toFixed(1)}`;

  vp.src = withToken(url);
  vp.play().catch(() => {});
  document.querySelectorAll(".mode-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === mode);
  });
}

async function openMediaPreview(t, file) {
  closeMediaStage();
  state.media = {
    infoHash: t.info_hash,
    fileIndex: file.index,
    name: file.name,
    mediaType: file.media_type,
    mode: "direct",
  };

  $("mediaStage").classList.remove("hidden");
  $("mediaTitle").textContent = file.name;
  $("mediaTypeBadge").textContent = file.media_type.toUpperCase();

  if (state.mode === "webrtc") {
    $("mediaCopyLinkBtn").classList.add("hidden");
    $("videoControlsBar").classList.add("hidden");
    const wt = state.wtTorrents.get(t.info_hash);
    const wf = wt?.files?.[file.index];
    if (!wf) return;

    $("mediaDlBtn").href = "#";
    $("mediaDlBtn").onclick = (ev) => {
      ev.preventDefault();
      downloadWebRtcFile(wf);
    };

    if (file.media_type === "video") {
      $("videoWrap").classList.remove("hidden");
      wf.renderTo($("videoPlayer"), { autoplay: true });
    } else if (file.media_type === "audio") {
      $("audioWrap").classList.remove("hidden");
      wf.renderTo($("audioPlayer"), { autoplay: true });
    } else if (file.media_type === "image") {
      $("imageWrap").classList.remove("hidden");
      wf.getBlobURL((err, url) => {
        if (!err && url) $("imagePreview").src = url;
      });
    } else if (file.media_type === "text") {
      $("textWrap").classList.remove("hidden");
      $("textPreview").textContent = "Đang tải nội dung qua WebRTC...";
      wf.getBuffer((err, buf) => {
        if (err) $("textPreview").textContent = `Lỗi: ${err.message}`;
        else $("textPreview").textContent = new TextDecoder("utf-8", { fatal: false }).decode(buf);
      });
    }
    return;
  }

  // Backend Mode
  $("mediaCopyLinkBtn").classList.remove("hidden");
  $("videoControlsBar").classList.remove("hidden");
  $("mediaDlBtn").onclick = null;
  $("mediaDlBtn").href = withToken(`/dl/${t.info_hash}/${file.index}/${encodeURIComponent(file.name)}`);

  const hasFfmpeg = Boolean(state.snapshot?.global?.has_ffmpeg);
  document.querySelectorAll('.mode-btn[data-mode="remux"], .mode-btn[data-mode="transcode"]').forEach((b) => {
    b.classList.toggle("hidden", !hasFfmpeg);
  });

  if (file.media_type === "video") {
    $("videoWrap").classList.remove("hidden");
    const ext = file.name.toLowerCase();
    const initialMode = (ext.endsWith(".avi") || ext.endsWith(".flv")) && hasFfmpeg ? "transcode" : "direct";
    state.media.mode = initialMode;
    setVideoSource(t.info_hash, file.index, initialMode);
  } else if (file.media_type === "audio") {
    $("audioWrap").classList.remove("hidden");
    const ap = $("audioPlayer");
    ap.src = withToken(`/stream/${t.info_hash}/${file.index}`);
    ap.play().catch(() => {});
  } else if (file.media_type === "image") {
    $("imageWrap").classList.remove("hidden");
    $("imagePreview").src = withToken(`/stream/${t.info_hash}/${file.index}`);
  } else if (file.media_type === "text") {
    $("textWrap").classList.remove("hidden");
    $("textPreview").textContent = "Đang tải nội dung trực tiếp từ swarm (Max Speed)...";
    try {
      const res = await fetch(withToken(`/stream/${t.info_hash}/${file.index}`), { credentials: "include" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      const txt = new TextDecoder("utf-8", { fatal: false }).decode(buf);
      if (state.media && state.media.infoHash === t.info_hash && state.media.fileIndex === file.index) {
        $("textPreview").textContent = txt || "(File trống)";
      }
    } catch (err) {
      $("textPreview").textContent = `Không đọc được file: ${err.message}`;
    }
  }
  $("mediaStage").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function downloadWebRtcFile(wf) {
  toast(`Đang kéo ${wf.name} qua WebRTC...`);
  wf.getBlobURL((err, url) => {
    if (err || !url) return toast(err?.message || "Chưa tìm thấy WebRTC peer", true);
    const a = document.createElement("a");
    a.href = url;
    a.download = wf.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
}

function srtToVtt(srt) {
  return "WEBVTT\n\n" + srt.replace(/\r+/g, "").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
}

/* FILE TREE */
function getCurrentDirectoryItems(files, cwd, query) {
  const q = query.trim().toLowerCase();
  if (q) return { folders: [], files: files.filter((f) => f.path.toLowerCase().includes(q)) };

  const prefix = cwd ? `${cwd}/` : "";
  const folderMap = new Map();
  const directFiles = [];

  for (const f of files) {
    if (prefix && !f.path.startsWith(prefix)) continue;
    const rest = prefix ? f.path.slice(prefix.length) : f.path;
    const slash = rest.indexOf("/");
    if (slash === -1) {
      directFiles.push(f);
    } else {
      const folderName = rest.slice(0, slash);
      const folderPath = prefix ? `${cwd}/${folderName}` : folderName;
      let entry = folderMap.get(folderName);
      if (!entry) {
        entry = { name: folderName, path: folderPath, size: 0, count: 0 };
        folderMap.set(folderName, entry);
      }
      entry.size += f.size;
      entry.count += 1;
    }
  }

  return {
    folders: Array.from(folderMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
    files: directFiles.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function renderBreadcrumbs(rootLabel) {
  const parts = state.cwdPath ? state.cwdPath.split("/") : [];
  let html = `<button class="crumb ${parts.length === 0 ? "current" : ""}" data-path="">${esc(rootLabel)}</button>`;
  let acc = "";
  parts.forEach((p, idx) => {
    acc = acc ? `${acc}/${p}` : p;
    const isLast = idx === parts.length - 1;
    html += `<span class="crumb-sep">/</span><button class="crumb ${isLast ? "current" : ""}" data-path="${esc(acc)}">${esc(p)}</button>`;
  });
  $("breadcrumbs").innerHTML = html;

  const zipFolderBtn = $("btnZipFolder");
  if (state.mode === "backend" && state.cwdPath && state.currentHash) {
    zipFolderBtn.classList.remove("hidden");
    zipFolderBtn.href = withToken(`/zip/${state.currentHash}?prefix=${encodeURIComponent(state.cwdPath)}`);
  } else {
    zipFolderBtn.classList.add("hidden");
  }
}

function renderExplorer() {
  const t = getTorrentByHash(state.currentHash);
  if (!t) {
    if (state.snapshot) {
      $("expTitle").textContent = "Torrent chưa được nạp hoặc đã hết hạn cache";
      $("expMetaLoading").classList.add("hidden");
      $("fileBrowserCard").classList.add("hidden");
    }
    return;
  }

  const isBackend = state.mode === "backend";
  $("expTitle").textContent = t.name;
  $("expStateBadge").textContent = t.state_label;
  $("expStateBadge").className = `badge ${t.state_key}`;
  $("expDl").textContent = fmtSpeed(t.download_rate);
  $("expSeeds").textContent = t.num_seeds;
  $("expPeers").textContent = t.num_peers;
  $("expSize").textContent = t.total_size ? fmtBytes(t.total_size) : "Đang lấy kích thước...";
  if (isBackend) $("btnZipRoot").href = withToken(`/zip/${t.info_hash}`);

  const showProg = t.total_cached > 0 || t.full_download;
  $("expProgressWrap").classList.toggle("hidden", !showProg);
  if (showProg) {
    $("expProgressFill").style.width = `${Math.min(100, t.progress)}%`;
    $("expProgressFill").className = `progress-fill${t.progress >= 100 ? " done" : ""}`;
    $("expProgressText").textContent = `Đã tải: ${t.progress.toFixed(1)}% (${fmtBytes(t.total_cached)} / ${fmtBytes(t.total_size)})`;
    $("expExportNote").textContent = t.exported ? "✓ Đã xuất ra thư mục lưu" : "";
  }
  $("btnSaveDisk").classList.toggle("hidden", !isBackend || state.cloudMode || t.total_cached <= 0);
  $("btnBoostPeer").classList.toggle("hidden", !isBackend);

  if (!t.has_metadata) {
    $("expMetaLoading").classList.remove("hidden");
    $("fileBrowserCard").classList.add("hidden");
    return;
  }

  $("expMetaLoading").classList.add("hidden");
  $("fileBrowserCard").classList.remove("hidden");

  const files = t.files || [];
  if (!state.cwdPath && !state.searchQuery && files.length > 0) {
    const firstSlash = files[0].path.indexOf("/");
    if (firstSlash > 0) {
      const rootPrefix = files[0].path.slice(0, firstSlash);
      if (files.every((f) => f.path.startsWith(rootPrefix + "/"))) {
        state.cwdPath = rootPrefix;
      }
    }
  }

  const { folders, files: directFiles } = getCurrentDirectoryItems(files, state.cwdPath, state.searchQuery);
  const treeKey = JSON.stringify({
    mode: state.mode,
    ih: t.info_hash,
    cwd: state.cwdPath,
    q: state.searchQuery,
    folders: folders.map((x) => `${x.path}:${x.count}`),
    files: directFiles.map((f) => `${f.index}:${f.progress}:${f.priority}`),
  });

  if (treeKey === state.lastTreeKey) return;
  state.lastTreeKey = treeKey;
  renderBreadcrumbs("Root");

  let rowsHtml = "";
  for (const dir of folders) {
    const zipBtn = isBackend
      ? `<a class="btn btn-ghost btn-sm btn-stop-prop" href="${withToken(`/zip/${t.info_hash}?prefix=${encodeURIComponent(dir.path)}`)}">📦 Tải ZIP</a>`
      : "";
    rowsHtml += `
      <div class="ft-row folder" data-folder="${esc(dir.path)}">
        <div class="ft-main">
          <div class="ft-icon">${ICONS.folder}</div>
          <div class="ft-info">
            <div class="ft-name">${esc(dir.name)}</div>
            <div class="ft-sub tabular"><span>${dir.count} file</span><span>•</span><span>${fmtBytes(dir.size)}</span></div>
          </div>
        </div>
        <div class="ft-actions">
          ${zipBtn}
          <button class="btn btn-secondary btn-sm">Mở →</button>
        </div>
      </div>
    `;
  }

  for (const f of directFiles) {
    const canPreview = ["video", "audio", "image", "text"].includes(f.media_type);
    const playLabel = f.media_type === "video" || f.media_type === "audio" ? "▶ Phát" : "👁 Xem";
    const dlUrl = isBackend ? withToken(`/dl/${t.info_hash}/${f.index}/${encodeURIComponent(f.name)}`) : "";
    let tagClass = "";
    let tagText = "Sẵn sàng";
    if (f.progress >= 100) {
      tagClass = "done";
      tagText = "100%";
    } else if (f.progress > 0) {
      tagClass = "active";
      tagText = `Đang kéo ${f.progress.toFixed(1)}%`;
    }

    rowsHtml += `
      <div class="ft-row">
        <div class="ft-main">
          <div class="ft-icon">${ICONS[f.media_type] || ICONS.other}</div>
          <div class="ft-info">
            <div class="ft-name">${esc(state.searchQuery ? f.path : f.name)}</div>
            <div class="ft-sub tabular">
              <span>${fmtBytes(f.size)}</span>
              <span class="cache-tag ${tagClass}">${tagText}</span>
            </div>
          </div>
        </div>
        <div class="ft-actions">
          ${canPreview ? `<button class="btn btn-primary btn-sm btn-preview" data-idx="${f.index}">${playLabel}</button>` : ""}
          ${isBackend
            ? `<a class="btn btn-secondary btn-sm" href="${dlUrl}">⬇ Tải trực tiếp</a>
               <button class="btn btn-ghost btn-sm btn-copy-dl" data-dl="${esc(dlUrl)}">🔗 Link IDM</button>`
            : `<button class="btn btn-secondary btn-sm btn-wt-dl" data-idx="${f.index}">⬇ Tải (WebRTC)</button>`}
        </div>
      </div>
    `;
  }

  $("fileTreeRows").innerHTML = rowsHtml || `<div class="empty-muted">Không có file nào khớp bộ lọc.</div>`;
}

function renderHomeLibrary() {
  const g = state.snapshot?.global || {};
  const torrents = state.snapshot?.torrents || [];
  $("libCount").textContent = torrents.length;
  $("homeDiskInfo").textContent = state.mode === "backend"
    ? `Cache: ${fmtBytes(g.cache_bytes || 0)} / ${fmtBytes(g.max_cache_bytes || 0)} • Trống: ${fmtBytes(g.disk_free || 0)}`
    : `WebRTC Trackers: ${WEBRTC_TRACKERS.length} • Trực tiếp trên trình duyệt`;

  const html = torrents.length
    ? torrents.map((t) => `
      <div class="shelf-item">
        <div class="shelf-meta">
          <div class="shelf-name" title="${esc(t.name)}">${esc(t.name)}</div>
          <div class="shelf-sub tabular">${fmtBytes(t.total_size)} • ${esc(t.state_label)}${t.download_rate > 0 ? ` • ${fmtSpeed(t.download_rate)}` : ""}</div>
        </div>
        <button class="btn btn-primary btn-sm btn-open-hash" data-hash="${t.info_hash}">Mở</button>
      </div>
    `).join("")
    : `<div class="empty-muted">Chưa có torrent nào được mở. Hãy dán Magnet hoặc kéo thả file .torrent ở trên.</div>`;

  $("recentLibraryShelf").innerHTML = html;

  $("drawerCacheInfo").textContent = state.mode === "backend"
    ? `Cache: ${fmtBytes(g.cache_bytes || 0)} / ${fmtBytes(g.max_cache_bytes || 0)}`
    : `Chế độ Browser WebRTC`;
  $("drawerList").innerHTML = torrents.length
    ? torrents.map((t) => `
      <div class="shelf-item">
        <div class="shelf-meta">
          <div class="shelf-name" title="${esc(t.name)}">${esc(t.name)}</div>
          <div class="shelf-sub tabular">${fmtBytes(t.total_size)} • ${esc(t.state_label)}</div>
        </div>
        <button class="btn btn-primary btn-sm btn-open-hash" data-hash="${t.info_hash}">Mở</button>
        <button class="btn btn-danger btn-sm btn-del-hash" data-hash="${t.info_hash}">Xóa</button>
      </div>
    `).join("")
    : `<div class="empty-muted">Thư viện đang trống.</div>`;
}

function renderSnapshot(snap) {
  state.snapshot = snap;
  applyModeUI();
  const g = snap.global;
  $("navDlText").textContent = `↓ ${fmtSpeed(g.download_rate)}`;
  $("navTrackerText").textContent = `${g.tracker_count} Trackers • ${g.active_peers} Peers`;
  $("navSpeedPill").classList.toggle("active", g.download_rate > 0);
  $("cfgCacheSize").textContent = fmtBytes(g.cache_bytes);

  renderHomeLibrary();
  if (state.currentHash) renderExplorer();
}

async function refreshLocalShelf() {
  if (state.mode !== "backend" || state.cloudMode) return;
  try {
    const data = await apiJson("/api/folder-torrents");
    const items = data.torrents || [];
    $("localTorrentShelf").innerHTML = items.length
      ? items.map((it) => `
        <div class="shelf-item">
          <div class="shelf-meta">
            <div class="shelf-name" title="${esc(it.filename)}">${esc(it.name || it.filename)}</div>
            <div class="shelf-sub tabular">${fmtBytes(it.total_size)} • ${it.num_files} file</div>
          </div>
          <button class="btn btn-primary btn-sm btn-open-local" data-path="${esc(it.path)}">Mở ngay</button>
        </div>
      `).join("")
      : `<div class="empty-muted">Không có file .torrent nào trong thư mục lưu.</div>`;
  } catch {}
}

async function uploadTorrentFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith(".torrent"));
  if (!files.length) return toast("Vui lòng chọn file .torrent hợp lệ", true);

  if (state.mode === "webrtc") {
    try {
      const opened = await openInWebRtc(files[0]);
      toast(`Đã mở ${opened.name} (WebRTC)`);
      openExplorer(opened.info_hash);
    } catch (err) {
      toast(err.message || "Không đọc được file .torrent", true);
    }
    return;
  }

  const fd = new FormData();
  for (const f of files) fd.append("files", f);
  try {
    const res = await apiJson("/api/open/upload", { method: "POST", body: fd });
    if (res.opened && res.opened.length) {
      toast(`Đã mở ${res.opened[0].name}`);
      const snap = await apiJson("/api/state");
      renderSnapshot(snap);
      openExplorer(res.opened[0].info_hash);
    }
  } catch (err) {
    toast(err.message, true);
  }
}

function connectWs() {
  if (state.mode !== "backend") return;
  if (state.ws && state.ws.readyState <= 1) return;

  let wsBase;
  if (state.apiBase) {
    const u = new URL(state.apiBase);
    wsBase = `${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}`;
  } else {
    wsBase = `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}`;
  }
  const tok = state.authToken ? `?token=${encodeURIComponent(state.authToken)}` : "";
  const ws = new WebSocket(`${wsBase}/ws${tok}`);
  state.ws = ws;
  ws.onopen = () => {
    $("wsBadge").textContent = "LIVE";
    $("wsBadge").className = "ws-badge live";
  };
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === "snapshot") renderSnapshot(msg.data);
    } catch {}
  };
  ws.onclose = () => {
    if (state.mode !== "backend") return;
    $("wsBadge").textContent = "OFFLINE";
    $("wsBadge").className = "ws-badge offline";
    setTimeout(connectWs, 2000);
  };
}

async function activateBackendMode(baseUrl) {
  if (state.ws) {
    state.ws.close();
    state.ws = null;
  }
  state.mode = "backend";
  state.apiBase = baseUrl.replace(/\/+$/, "");

  const auth = await apiJson("/api/auth/status");
  if (auth.auth_required && !auth.authenticated) {
    $("authGate").classList.remove("hidden");
    return;
  }
  state.authToken = auth.token || "";
  connectWs();
  const snap = await apiJson("/api/state");
  renderSnapshot(snap);
  if (!snap.global.cloud_mode) refreshLocalShelf();
}

function activateWebRtcMode() {
  if (state.ws) {
    state.ws.close();
    state.ws = null;
  }
  state.mode = "webrtc";
  state.apiBase = "";
  renderSnapshot(buildWebRtcSnapshot());
}

function openSettingsModal() {
  $("cfgEngineUrl").value = state.apiBase || localStorage.getItem("webtor_engine_url") || "";
  $("engineConnectStatus").textContent = state.mode === "backend"
    ? `Đang kết nối Max-Speed Engine (${state.apiBase || location.origin})`
    : "Đang chạy chế độ Browser WebRTC (chưa nối Engine backend)";

  const cfg = state.snapshot?.config || {};
  const g = state.snapshot?.global || {};
  if (state.mode === "backend") {
    if (g.cloud_mode) {
      $("shareUrlLabel").textContent = "Địa chỉ Web truy cập:";
      $("lanUrlText").textContent = location.origin + location.pathname;
    } else {
      $("shareUrlLabel").textContent = "Truy cập từ điện thoại / TV / máy khác cùng Wi-Fi:";
      $("lanUrlText").textContent = `http://${g.lan_ip || "127.0.0.1"}:${g.port || 8765}`;
    }
    $("cfgSavePath").value = cfg.default_save_path || "";
    $("cfgConnections").value = cfg.connections_limit ?? 2000;
    $("cfgActiveDownloads").value = cfg.active_downloads ?? 50;
    $("cfgDlLimit").value = Math.round((cfg.download_rate_limit || 0) / 1024);
    $("cfgUlLimit").value = Math.round((cfg.upload_rate_limit || 0) / 1024);
    $("cfgMaxCacheGb").value = cfg.max_cache_gb ?? 4.0;
    $("cfgCacheTtl").value = cfg.cache_ttl_minutes ?? 60;
    $("cfgAutoStopSeeding").checked = cfg.auto_stop_seeding !== false;
  }
  $("trackerRefreshStatus").textContent = "";
  $("settingsModal").classList.remove("hidden");
}

function bindEvents() {
  $("authForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("authError").textContent = "";
    try {
      const res = await apiJson("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: $("authPassword").value }),
      });
      state.authToken = res.token || "";
      $("authPassword").value = "";
      $("authGate").classList.add("hidden");
      connectWs();
      const snap = await apiJson("/api/state");
      renderSnapshot(snap);
    } catch (err) {
      $("authError").textContent = err.message;
    }
  });

  $("btnGoHome").addEventListener("click", () => goHome(true));
  $("btnBackHome").addEventListener("click", () => goHome(true));
  $("btnQuickConnectEngine").addEventListener("click", openSettingsModal);

  window.addEventListener("hashchange", () => {
    const h = parseRouteHash();
    if (h) openExplorer(h, false);
    else goHome(false);
  });

  $("magnetForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    let magnet = $("magnetInput").value.trim();
    if (!magnet) return toast("Hãy dán Magnet URI hoặc Info-Hash", true);
    if (/^[0-9a-fA-F]{40}$/.test(magnet)) magnet = `magnet:?xt=urn:btih:${magnet.toLowerCase()}`;

    if (state.mode === "webrtc") {
      try {
        const opened = await openInWebRtc(magnet);
        $("magnetInput").value = "";
        openExplorer(opened.info_hash);
      } catch (err) {
        toast(err.message || "Magnet không hợp lệ", true);
      }
      return;
    }

    try {
      const res = await apiJson("/api/open/magnet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ magnet }),
      });
      $("magnetInput").value = "";
      if (res.opened && res.opened.length) {
        const snap = await apiJson("/api/state");
        renderSnapshot(snap);
        openExplorer(res.opened[0].info_hash);
      }
    } catch (err) {
      toast(err.message, true);
    }
  });

  $("btnBrowseFiles").addEventListener("click", (e) => { e.stopPropagation(); $("fileInput").click(); });
  $("dropZone").addEventListener("click", () => $("fileInput").click());
  $("fileInput").addEventListener("change", (e) => {
    uploadTorrentFiles(e.target.files);
    e.target.value = "";
  });

  const dz = $("dropZone");
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    uploadTorrentFiles(e.dataTransfer.files);
  });

  let dragCounter = 0;
  window.addEventListener("dragenter", (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
      dragCounter++;
      $("globalDropOverlay").classList.remove("hidden");
    }
  });
  window.addEventListener("dragleave", () => {
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) $("globalDropOverlay").classList.add("hidden");
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragCounter = 0;
    $("globalDropOverlay").classList.add("hidden");
    if (e.target !== dz && !dz.contains(e.target) && e.dataTransfer?.files?.length) {
      uploadTorrentFiles(e.dataTransfer.files);
    }
  });

  $("btnRefreshLocal").addEventListener("click", refreshLocalShelf);
  $("localTorrentShelf").addEventListener("click", async (e) => {
    const btn = e.target.closest(".btn-open-local");
    if (!btn) return;
    try {
      const res = await apiJson("/api/open/local", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: btn.dataset.path }),
      });
      if (res.opened && res.opened.length) {
        const snap = await apiJson("/api/state");
        renderSnapshot(snap);
        openExplorer(res.opened[0].info_hash);
      }
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.body.addEventListener("click", async (e) => {
    const openBtn = e.target.closest(".btn-open-hash");
    if (openBtn) return openExplorer(openBtn.dataset.hash);

    const delBtn = e.target.closest(".btn-del-hash");
    if (delBtn) {
      const h = delBtn.dataset.hash;
      if (state.mode === "webrtc") {
        const wt = state.wtTorrents.get(h);
        if (wt) wt.destroy();
        state.wtTorrents.delete(h);
        renderSnapshot(buildWebRtcSnapshot());
        if (state.currentHash === h) goHome(true);
        toast("Đã xóa torrent");
        return;
      }
      try {
        await apiJson(`/api/torrents/${h}?delete_cache=1`, { method: "DELETE" });
        if (state.currentHash === h) goHome(true);
        toast("Đã xóa khỏi thư viện và dọn cache");
      } catch (err) {
        toast(err.message, true);
      }
    }
  });

  $("btnSharePage").addEventListener("click", () => {
    if (!state.currentHash) return;
    const base = `${location.origin}${location.pathname}`;
    copyText(`${base}#/t/${state.currentHash}`, "Đã copy Link chia sẻ trang Torrent");
  });

  $("btnDownloadAll").addEventListener("click", async () => {
    if (!state.currentHash || state.mode !== "backend") return;
    try {
      await apiJson(`/api/torrents/${state.currentHash}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "download_all" }),
      });
      toast("Đang tải toàn bộ torrent (Max Speed)");
    } catch (err) {
      toast(err.message, true);
    }
  });

  $("btnSaveDisk").addEventListener("click", async () => {
    if (!state.currentHash || state.mode !== "backend") return;
    try {
      const res = await apiJson(`/api/torrents/${state.currentHash}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_to_disk" }),
      });
      toast(`Đã lưu ra: ${res.saved_to}`);
    } catch (err) {
      toast(err.message, true);
    }
  });

  $("btnBoostPeer").addEventListener("click", async () => {
    if (!state.currentHash || state.mode !== "backend") return;
    await apiJson(`/api/torrents/${state.currentHash}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "boost" }),
    });
    toast("Đã kích hoạt Boost Peer (96+ Trackers + 5 DHT Routers)");
  });

  $("btnCopyMagnet").addEventListener("click", () => {
    const t = getTorrentByHash(state.currentHash);
    if (t) copyText(t.magnet, "Đã copy Magnet URI");
  });

  $("btnDeleteCurrent").addEventListener("click", async () => {
    if (!state.currentHash) return;
    if (state.mode === "webrtc") {
      const wt = state.wtTorrents.get(state.currentHash);
      if (wt) wt.destroy();
      state.wtTorrents.delete(state.currentHash);
      renderSnapshot(buildWebRtcSnapshot());
      toast("Đã xóa torrent");
      goHome(true);
      return;
    }
    await apiJson(`/api/torrents/${state.currentHash}?delete_cache=1`, { method: "DELETE" });
    toast("Đã xóa torrent & cache");
    goHome(true);
  });

  $("breadcrumbs").addEventListener("click", (e) => {
    const b = e.target.closest(".crumb");
    if (!b) return;
    state.cwdPath = b.dataset.path;
    state.lastTreeKey = "";
    renderExplorer();
  });

  $("fileSearch").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    state.lastTreeKey = "";
    renderExplorer();
  });

  $("fileTreeRows").addEventListener("click", (e) => {
    if (e.target.closest(".btn-stop-prop")) return;

    const prevBtn = e.target.closest(".btn-preview");
    if (prevBtn) {
      const t = getTorrentByHash(state.currentHash);
      const file = t?.files?.find((f) => f.index === Number(prevBtn.dataset.idx));
      if (t && file) openMediaPreview(t, file);
      return;
    }

    const wtDlBtn = e.target.closest(".btn-wt-dl");
    if (wtDlBtn) {
      const wt = state.wtTorrents.get(state.currentHash);
      const wf = wt?.files?.[Number(wtDlBtn.dataset.idx)];
      if (wf) downloadWebRtcFile(wf);
      return;
    }

    const copyBtn = e.target.closest(".btn-copy-dl");
    if (copyBtn) {
      const href = copyBtn.dataset.dl;
      const full = href.startsWith("http") ? href : `${location.origin}${href}`;
      copyText(full, "Đã copy Link HTTP trực tiếp (dán vào IDM / VLC)");
      return;
    }

    const folderRow = e.target.closest(".ft-row.folder");
    if (folderRow) {
      state.cwdPath = folderRow.dataset.folder;
      state.lastTreeKey = "";
      renderExplorer();
    }
  });

  $("btnCloseMedia").addEventListener("click", closeMediaStage);
  $("mediaCopyLinkBtn").addEventListener("click", () => {
    if (!state.media) return;
    const path = withToken(`/stream/${state.media.infoHash}/${state.media.fileIndex}`);
    const full = path.startsWith("http") ? path : `${location.origin}${path}`;
    copyText(full, "Đã copy link Stream cho VLC / PotPlayer");
  });

  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.media || state.media.mediaType !== "video") return;
      state.media.mode = btn.dataset.mode;
      setVideoSource(state.media.infoHash, state.media.fileIndex, state.media.mode);
    });
  });

  $("btnAddSubtitle").addEventListener("click", () => $("subtitleInput").click());
  $("subtitleInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const raw = await file.text();
    const vtt = file.name.toLowerCase().endsWith(".srt") ? srtToVtt(raw) : raw;
    if (state.subtitleUrl) URL.revokeObjectURL(state.subtitleUrl);
    state.subtitleUrl = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));
    const vp = $("videoPlayer");
    vp.querySelectorAll("track").forEach((tr) => tr.remove());
    const track = document.createElement("track");
    track.kind = "subtitles";
    track.label = file.name;
    track.srclang = "vi";
    track.src = state.subtitleUrl;
    track.default = true;
    vp.appendChild(track);
    toast(`Đã nạp phụ đề: ${file.name}`);
    e.target.value = "";
  });

  $("btnOpenLibrary").addEventListener("click", () => $("libraryDrawer").classList.remove("hidden"));
  $("btnCloseLibrary").addEventListener("click", () => $("libraryDrawer").classList.add("hidden"));
  document.querySelector(".drawer-backdrop").addEventListener("click", () => $("libraryDrawer").classList.add("hidden"));

  const clearCacheAction = async () => {
    if (state.mode !== "backend") return;
    const res = await apiJson("/api/cache/clear", { method: "POST" });
    toast(`Đã dọn ${fmtBytes(res.freed_bytes)} cache`);
    if (state.currentHash) goHome(true);
  };
  $("btnDrawerClearCache").addEventListener("click", clearCacheAction);
  $("btnClearCache").addEventListener("click", clearCacheAction);

  $("btnOpenSettings").addEventListener("click", openSettingsModal);
  $("btnCloseSettings").addEventListener("click", () => $("settingsModal").classList.add("hidden"));
  document.querySelector(".modal-backdrop").addEventListener("click", () => $("settingsModal").classList.add("hidden"));
  $("btnCopyLanUrl").addEventListener("click", () => copyText($("lanUrlText").textContent, "Đã copy địa chỉ Web"));

  $("btnConnectEngine").addEventListener("click", async () => {
    const raw = $("cfgEngineUrl").value.trim().replace(/\/+$/, "");
    if (!raw) {
      localStorage.removeItem("webtor_engine_url");
      activateWebRtcMode();
      $("engineConnectStatus").textContent = "Đã chuyển về chế độ Browser WebRTC";
      toast("Đã chuyển về chế độ Browser WebRTC");
      return;
    }
    $("engineConnectStatus").textContent = `Đang kiểm tra ${raw}/health...`;
    const ok = await probeHealth(raw, 4000);
    if (!ok) {
      $("engineConnectStatus").textContent = `Không kết nối được tới ${raw} (hãy chắc chắn server đang chạy)`;
      return toast("Không kết nối được tới Engine URL", true);
    }
    localStorage.setItem("webtor_engine_url", raw);
    await activateBackendMode(raw);
    $("engineConnectStatus").textContent = `✓ Đã kết nối Max-Speed Engine (${ok.trackers} trackers, FFmpeg: ${ok.ffmpeg ? "Có" : "Không"})`;
    toast("Đã kết nối Max-Speed Engine thành công!");
  });

  document.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.preset;
      if (p === "max") {
        $("cfgConnections").value = 2000;
        $("cfgActiveDownloads").value = 50;
        $("cfgDlLimit").value = 0;
        $("cfgUlLimit").value = 0;
      } else if (p === "balanced") {
        $("cfgConnections").value = 500;
        $("cfgActiveDownloads").value = 10;
        $("cfgDlLimit").value = 0;
        $("cfgUlLimit").value = 2048;
      } else {
        $("cfgConnections").value = 150;
        $("cfgActiveDownloads").value = 3;
        $("cfgDlLimit").value = 5120;
        $("cfgUlLimit").value = 512;
      }
    });
  });

  $("btnRefreshTrackers").addEventListener("click", async () => {
    $("trackerRefreshStatus").textContent = "Đang cập nhật...";
    try {
      const res = await apiJson("/api/trackers/refresh", { method: "POST" });
      $("trackerRefreshStatus").textContent = `Đã nạp ${res.tracker_count} trackers`;
      toast(`Đã làm mới ${res.tracker_count} trackers`);
    } catch (err) {
      $("trackerRefreshStatus").textContent = err.message;
    }
  });

  $("btnSaveSettings").addEventListener("click", async () => {
    if (state.mode !== "backend") return $("settingsModal").classList.add("hidden");
    try {
      await apiJson("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          default_save_path: $("cfgSavePath").value.trim(),
          connections_limit: Number($("cfgConnections").value),
          active_downloads: Number($("cfgActiveDownloads").value),
          download_rate_limit: Math.max(0, Number($("cfgDlLimit").value)) * 1024,
          upload_rate_limit: Math.max(0, Number($("cfgUlLimit").value)) * 1024,
          max_cache_gb: Number($("cfgMaxCacheGb").value),
          cache_ttl_minutes: Number($("cfgCacheTtl").value),
          auto_stop_seeding: $("cfgAutoStopSeeding").checked,
        }),
      });
      $("settingsModal").classList.add("hidden");
      toast("Đã lưu cấu hình Max Speed & Cache");
    } catch (err) {
      toast(err.message, true);
    }
  });
}

async function discoverPublishedEngineUrl() {
  const ts = Date.now();
  for (const manifestUrl of ENGINE_MANIFEST_URLS) {
    try {
      const res = await fetch(`${manifestUrl}?t=${ts}`, { cache: "no-store" });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && typeof data.url === "string" && data.url.startsWith("http")) {
        return data.url.replace(/\/+$/, "");
      }
    } catch {}
  }
  return "";
}

async function init() {
  bindEvents();

  const qsEngine = new URLSearchParams(location.search).get("engine");
  if (qsEngine) localStorage.setItem("webtor_engine_url", qsEngine.replace(/\/+$/, ""));

  // 1. Check same-origin Python Max-Speed Engine first (skip on static *.github.io)
  const isStaticGhPages = location.hostname.endsWith(".github.io");
  const sameOriginOk = isStaticGhPages ? null : await probeHealth("", 1200);
  if (sameOriginOk) {
    await activateBackendMode("");
  } else {
    // 2. Discover published public HTTPS tunnel (docs/engine.json), saved URL, or local 127.0.0.1
    const published = await discoverPublishedEngineUrl();
    const saved = (localStorage.getItem("webtor_engine_url") || "").trim();
    const seen = new Set();
    const candidates = [qsEngine, published, saved, LOCAL_DEFAULT_ENGINE].filter((u) => {
      const clean = (u || "").trim().replace(/\/+$/, "");
      if (!clean || seen.has(clean)) return false;
      seen.add(clean);
      return true;
    });
    let connected = false;
    for (const url of candidates) {
      const ok = await probeHealth(url, 3500);
      if (ok) {
        await activateBackendMode(url);
        connected = true;
        break;
      }
    }
    // 3. Fallback cleanly to Pure GitHub Pages Browser WebRTC Mode
    if (!connected) {
      activateWebRtcMode();
    }
  }

  const routeHash = parseRouteHash();
  if (routeHash) openExplorer(routeHash, false);
}

init();
