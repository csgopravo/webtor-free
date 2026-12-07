const state = {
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

function withToken(path) {
  if (!state.authToken) return path;
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}token=${encodeURIComponent(state.authToken)}`;
}

function toast(msg, isErr = false) {
  const el = document.createElement("div");
  el.className = `toast${isErr ? " err" : ""}`;
  el.textContent = msg;
  $("toastStack").appendChild(el);
  setTimeout(() => el.remove(), 3500);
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

async function apiJson(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    $("authGate").classList.remove("hidden");
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function getTorrentByHash(hash) {
  if (!state.snapshot || !hash) return null;
  return (state.snapshot.torrents || []).find((t) => t.info_hash === hash) || null;
}

function applyModeLayout(isCloud) {
  state.cloudMode = Boolean(isCloud);
  $("modePill").textContent = isCloud ? "CLOUD • UNLIMITED MAX SPEED" : "LOCAL • UNLIMITED MAX SPEED";
  $("localShelfCard").classList.toggle("hidden", isCloud);
  $("homeShelves").classList.toggle("single", isCloud);
  $("btnDownloadAll").classList.toggle("hidden", isCloud);
  $("savePathField").classList.toggle("hidden", isCloud);
  if (isCloud) $("btnSaveDisk").classList.add("hidden");
}

/* ROUTING */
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
    history.pushState({ hash }, "", `/t/${hash}`);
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
    history.pushState({}, "", "/");
  }
  $("viewExplorer").classList.add("hidden");
  $("viewHome").classList.remove("hidden");
  if (!state.cloudMode) refreshLocalShelf();
  renderHomeLibrary();
}

/* MEDIA STAGE (Independent from 500ms WS ticks) */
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
      const res = await fetch(withToken(`/stream/${t.info_hash}/${file.index}`));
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

function srtToVtt(srt) {
  return "WEBVTT\n\n" + srt.replace(/\r+/g, "").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
}

/* FILE TREE BUILDER */
function getCurrentDirectoryItems(files, cwd, query) {
  const q = query.trim().toLowerCase();
  if (q) {
    return {
      folders: [],
      files: files.filter((f) => f.path.toLowerCase().includes(q)),
    };
  }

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

  const folders = Array.from(folderMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  directFiles.sort((a, b) => a.name.localeCompare(b.name));
  return { folders, files: directFiles };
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
  if (state.cwdPath && state.currentHash) {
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

  $("expTitle").textContent = t.name;
  $("expStateBadge").textContent = t.state_label;
  $("expStateBadge").className = `badge ${t.state_key}`;
  $("expDl").textContent = fmtSpeed(t.download_rate);
  $("expSeeds").textContent = t.num_seeds;
  $("expPeers").textContent = t.num_peers;
  $("expSize").textContent = t.total_size ? fmtBytes(t.total_size) : "Đang lấy kích thước...";
  $("btnZipRoot").href = withToken(`/zip/${t.info_hash}`);

  const showProg = t.total_cached > 0 || t.full_download;
  $("expProgressWrap").classList.toggle("hidden", !showProg);
  if (showProg) {
    $("expProgressFill").style.width = `${Math.min(100, t.progress)}%`;
    $("expProgressFill").className = `progress-fill${t.progress >= 100 ? " done" : ""}`;
    $("expProgressText").textContent = `Đã cache trên server: ${t.progress.toFixed(1)}% (${fmtBytes(t.total_cached)} / ${fmtBytes(t.total_size)})`;
    $("expExportNote").textContent = t.exported ? "✓ Đã xuất ra thư mục lưu" : "";
  }
  $("btnSaveDisk").classList.toggle("hidden", state.cloudMode || t.total_cached <= 0);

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
    const zipHref = withToken(`/zip/${t.info_hash}?prefix=${encodeURIComponent(dir.path)}`);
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
          <a class="btn btn-ghost btn-sm btn-stop-prop" href="${zipHref}">📦 Tải ZIP</a>
          <button class="btn btn-secondary btn-sm">Mở →</button>
        </div>
      </div>
    `;
  }

  for (const f of directFiles) {
    const canPreview = ["video", "audio", "image", "text"].includes(f.media_type);
    const playLabel = f.media_type === "video" || f.media_type === "audio" ? "▶ Phát" : "👁 Xem";
    const dlPath = withToken(`/dl/${t.info_hash}/${f.index}/${encodeURIComponent(f.name)}`);
    let tagClass = "";
    let tagText = "Sẵn sàng";
    if (f.progress >= 100) {
      tagClass = "done";
      tagText = "Đã cache 100%";
    } else if (f.progress > 0 || f.priority > 0) {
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
          <a class="btn btn-secondary btn-sm" href="${dlPath}">⬇ Tải trực tiếp</a>
          <button class="btn btn-ghost btn-sm btn-copy-dl" data-dl="${dlPath}">🔗 Link IDM</button>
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
  $("homeDiskInfo").textContent = `Cache: ${fmtBytes(g.cache_bytes || 0)} / ${fmtBytes(g.max_cache_bytes || 0)} • Trống: ${fmtBytes(g.disk_free || 0)}`;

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

  $("drawerCacheInfo").textContent = `Cache: ${fmtBytes(g.cache_bytes || 0)} / ${fmtBytes(g.max_cache_bytes || 0)}`;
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
  const g = snap.global;
  applyModeLayout(g.cloud_mode);
  $("navDlText").textContent = `↓ ${fmtSpeed(g.download_rate)}`;
  $("navTrackerText").textContent = `${g.tracker_count} Trackers • ${g.active_peers} Peers`;
  $("navSpeedPill").classList.toggle("active", g.download_rate > 0);
  $("cfgCacheSize").textContent = fmtBytes(g.cache_bytes);

  renderHomeLibrary();
  if (state.currentHash) renderExplorer();
}

async function refreshLocalShelf() {
  if (state.cloudMode) return;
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
  if (state.ws && state.ws.readyState <= 1) return;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}${withToken("/ws")}`);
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
    $("wsBadge").textContent = "OFFLINE";
    $("wsBadge").className = "ws-badge offline";
    setTimeout(connectWs, 1800);
  };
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
      await bootstrapAuthenticated();
    } catch (err) {
      $("authError").textContent = err.message;
    }
  });

  $("btnGoHome").addEventListener("click", () => goHome(true));
  $("btnBackHome").addEventListener("click", () => goHome(true));

  window.addEventListener("popstate", () => {
    const m = location.pathname.match(/^\/t\/([0-9a-fA-F]{40})$/);
    if (m) openExplorer(m[1], false);
    else goHome(false);
  });

  $("magnetForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const magnet = $("magnetInput").value.trim();
    if (!magnet) return toast("Hãy dán Magnet URI hoặc Info-Hash", true);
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
      try {
        await apiJson(`/api/torrents/${delBtn.dataset.hash}?delete_cache=1`, { method: "DELETE" });
        if (state.currentHash === delBtn.dataset.hash) goHome(true);
        toast("Đã xóa khỏi thư viện và dọn cache");
      } catch (err) {
        toast(err.message, true);
      }
    }
  });

  $("btnSharePage").addEventListener("click", () => {
    if (!state.currentHash) return;
    copyText(`${location.origin}/t/${state.currentHash}`, "Đã copy Link chia sẻ trang Torrent");
  });

  $("btnDownloadAll").addEventListener("click", async () => {
    if (!state.currentHash) return;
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
    if (!state.currentHash) return;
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
    if (!state.currentHash) return;
    await apiJson(`/api/torrents/${state.currentHash}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "boost" }),
    });
    toast("Đã kích hoạt Boost Peer (80+ Trackers + 5 DHT Routers)");
  });

  $("btnCopyMagnet").addEventListener("click", () => {
    const t = getTorrentByHash(state.currentHash);
    if (t) copyText(t.magnet, "Đã copy Magnet URI");
  });

  $("btnDeleteCurrent").addEventListener("click", async () => {
    if (!state.currentHash) return;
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

    const copyBtn = e.target.closest(".btn-copy-dl");
    if (copyBtn) {
      copyText(`${location.origin}${copyBtn.dataset.dl}`, "Đã copy Link HTTP trực tiếp (dán vào IDM / VLC)");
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
    const url = `${location.origin}${withToken(`/stream/${state.media.infoHash}/${state.media.fileIndex}`)}`;
    copyText(url, "Đã copy link Stream cho VLC / PotPlayer");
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
    const res = await apiJson("/api/cache/clear", { method: "POST" });
    toast(`Đã dọn ${fmtBytes(res.freed_bytes)} cache`);
    if (state.currentHash) goHome(true);
  };
  $("btnDrawerClearCache").addEventListener("click", clearCacheAction);
  $("btnClearCache").addEventListener("click", clearCacheAction);

  $("btnOpenSettings").addEventListener("click", () => {
    const cfg = state.snapshot?.config || {};
    const g = state.snapshot?.global || {};
    if (g.cloud_mode) {
      $("shareUrlLabel").textContent = "Địa chỉ Web công khai (chia sẻ hoặc mở trên mọi thiết bị):";
      $("lanUrlText").textContent = location.origin;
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
    $("trackerRefreshStatus").textContent = "";
    $("settingsModal").classList.remove("hidden");
  });

  $("btnCloseSettings").addEventListener("click", () => $("settingsModal").classList.add("hidden"));
  document.querySelector(".modal-backdrop").addEventListener("click", () => $("settingsModal").classList.add("hidden"));
  $("btnCopyLanUrl").addEventListener("click", () => copyText($("lanUrlText").textContent, "Đã copy địa chỉ Web"));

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

async function bootstrapAuthenticated() {
  connectWs();
  try {
    const snap = await apiJson("/api/state");
    renderSnapshot(snap);
    if (!snap.global.cloud_mode) refreshLocalShelf();
  } catch {}
  const m = location.pathname.match(/^\/t\/([0-9a-fA-F]{40})$/);
  if (m) openExplorer(m[1], false);
}

async function init() {
  bindEvents();
  try {
    const auth = await apiJson("/api/auth/status");
    if (auth.auth_required && !auth.authenticated) {
      $("authGate").classList.remove("hidden");
      return;
    }
    state.authToken = auth.token || "";
  } catch {}
  await bootstrapAuthenticated();
}

init();
