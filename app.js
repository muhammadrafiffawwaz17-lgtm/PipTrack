const firebaseConfig = {
  apiKey: "AIzaSyD1XA6o-h7h57hjmnj8BVqXiGyLngNh60U",
  authDomain: "piptrack.firebaseapp.com",
  projectId: "piptrack",
  storageBucket: "piptrack.firebasestorage.app",
  messagingSenderId: "976832731466",
  appId: "1:976832731466:web:1cc631789837324c76c9b3",
  measurementId: "G-DC7DW3MBGM"
};

const APP_VERSION = "1.2.0";
const RELEASE_NOTES_ID = "piptrack_release_seen_" + APP_VERSION;
const LOCAL_STORAGE_KEY = "piptrack_local_state_v1";

let db = null;
let auth = null;
let currentUser = null;
let isDemoMode = false;

let state = {
  models: [],
  logs: [],
  users: []
};

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function getActiveUserId() {
  if (currentUser && currentUser.uid) return currentUser.uid;
  return "demo-user-local";
}

function initFirebaseSafe() {
  const envStatus = document.getElementById("env-status");
  try {
    if (window.firebase && firebaseConfig.apiKey) {
      if (!firebase.apps.length) {
        firebase.initializeApp(firebaseConfig);
      }
      auth = firebase.auth();
      db = firebase.firestore();
      envStatus.innerHTML = `<span class="pulse-dot"></span><span>Firebase siap (${firebaseConfig.projectId}) · v${APP_VERSION}</span>`;

      auth.onAuthStateChanged(async (user) => {
        if (user) {
          isDemoMode = false;
          currentUser = user;
          await loadCloudData();
          showMainApp(`${user.email || user.uid} · Cloud`, "Admin / Operator");
        } else if (!isDemoMode) {
          currentUser = null;
          showLoginScreen();
        }
      });
    } else {
      envStatus.innerHTML = `<span class="pulse-dot"></span><span>Mode Lokal siap · gunakan Mode Uji Coba Lokal / Demo</span>`;
    }
  } catch (_) {
    envStatus.innerHTML = `<span class="pulse-dot"></span><span>Fallback Lokal aktif</span>`;
  }
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      state.models = Array.isArray(parsed.models) ? parsed.models : [];
      state.logs = Array.isArray(parsed.logs) ? parsed.logs : [];
      state.users = Array.isArray(parsed.users) ? parsed.users : [];
    }
  } catch (_) {}

  if (!state.models.length) {
    state.models = [
      {
        id: "mdl-sample-1",
        name: "Model A-101",
        line: "Line 1",
        cycle: 1,
        currentStock: 120,
        userId: getActiveUserId()
      }
    ];
  }
}

function saveLocalState() {
  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(state));
}

async function loadCloudData() {
  loadLocalState();
  if (!db || !currentUser) return;
  try {
    const uid = currentUser.uid;
    const [modelsSnap, logsSnap] = await Promise.all([
      db.collection("piptrack_models").where("userId", "==", uid).get(),
      db.collection("piptrack_logs").where("userId", "==", uid).get()
    ]);

    const cloudModels = modelsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const cloudLogs = logsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

    if (cloudModels.length) state.models = cloudModels;
    if (cloudLogs.length) state.logs = cloudLogs;
    saveLocalState();
  } catch (err) {
    console.warn("Gagal membaca Firestore, memakai cache lokal:", err);
  }
}

async function persistModel(model) {
  model.userId = getActiveUserId();
  saveLocalState();
  if (db && currentUser && !isDemoMode) {
    try {
      await db.collection("piptrack_models").doc(model.id).set(model, { merge: true });
    } catch (err) {
      console.warn("Gagal simpan model ke Firestore:", err);
    }
  }
}

async function persistLog(logEntry) {
  logEntry.userId = getActiveUserId();
  saveLocalState();
  if (db && currentUser && !isDemoMode) {
    try {
      await db.collection("piptrack_logs").doc(logEntry.id).set(logEntry, { merge: true });
    } catch (err) {
      console.warn("Gagal simpan log ke Firestore:", err);
    }
  }
}

function showLoginScreen() {
  document.getElementById("main-screen").classList.add("hidden");
  document.getElementById("login-screen").classList.remove("hidden");
}

function showMainApp(sessionLabel, roleLabel) {
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("main-screen").classList.remove("hidden");
  document.getElementById("session-badge").textContent = sessionLabel;
  document.getElementById("active-user-info").textContent = `${sessionLabel} · Peran: ${roleLabel}`;
  document.getElementById("sync-status").textContent = isDemoMode
    ? "Mode Demo Lokal · Tersimpan di browser"
    : "Terhubung ke Firestore (piptrack)";

  renderAll();
  checkBackgroundReleaseOnce();
}

function calculateProduction(todayStock, shipped, damaged, prevStock) {
  return Number(todayStock || 0) + Number(shipped || 0) + Number(damaged || 0) - Number(prevStock || 0);
}

function updateFormulaPreview() {
  const prev = Number(document.getElementById("log-prev-stock").value || 0);
  const today = Number(document.getElementById("log-today-stock").value || 0);
  const shipped = Number(document.getElementById("log-shipped").value || 0);
  const damaged = Number(document.getElementById("log-damaged").value || 0);
  const prod = calculateProduction(today, shipped, damaged, prev);
  document.getElementById("calc-production").textContent = prod;
}

function syncPrevStockFromSelectedModel() {
  const modelId = document.getElementById("log-model-select").value;
  const model = state.models.find((m) => m.id === modelId);
  if (model) {
    document.getElementById("log-prev-stock").value = Number(model.currentStock || 0);
    document.getElementById("cycle-indicator").textContent = `Siklus #${model.cycle || 1}`;
  }
  updateFormulaPreview();
}

function renderKpi() {
  const totalModels = state.models.length;
  const totalStock = state.models.reduce((acc, m) => acc + Number(m.currentStock || 0), 0);
  const todayStr = todayISO();
  const todayProd = state.logs
    .filter((l) => l.date === todayStr)
    .reduce((acc, l) => {
      const val =
        l.manualOverride !== null && l.manualOverride !== undefined
          ? Number(l.manualOverride)
          : Number(l.production || 0);
      return acc + val;
    }, 0);

  document.getElementById("kpi-models").textContent = totalModels;
  document.getElementById("kpi-stock").textContent = totalStock;
  document.getElementById("kpi-today-prod").textContent = todayProd;
  document.getElementById("kpi-logs").textContent = state.logs.length;
}

function renderModels() {
  const select = document.getElementById("log-model-select");
  const grid = document.getElementById("models-list");
  select.innerHTML = "";
  grid.innerHTML = "";

  state.models.forEach((m) => {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = `${m.name} (${m.line || "Umum"}) · Siklus #${m.cycle || 1}`;
    select.appendChild(opt);

    const tile = document.createElement("div");
    tile.className = "model-tile";
    tile.innerHTML = `
      <div>
        <div class="model-tile-head">
          <div>
            <div class="model-tile-title">${escapeHtml(m.name)}</div>
            <div class="model-tile-line">${escapeHtml(m.line || "Line Umum")}</div>
          </div>
          <span class="chip chip-blue">Siklus #${m.cycle || 1}</span>
        </div>
        <div class="model-stock-box" style="margin-top:12px;">
          <span>Stok Aktif</span>
          <strong>${Number(m.currentStock || 0)}</strong>
        </div>
      </div>
      <button type="button" class="btn btn-sm btn-danger-soft" data-reset-id="${m.id}">
        Mulai Siklus Baru (Dari 0)
      </button>
    `;
    grid.appendChild(tile);
  });

  grid.querySelectorAll("[data-reset-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-reset-id");
      const target = state.models.find((item) => item.id === id);
      if (!target) return;
      target.cycle = Number(target.cycle || 1) + 1;
      target.currentStock = 0;
      await persistModel(target);
      renderAll();
    });
  });

  syncPrevStockFromSelectedModel();
}

function renderHistory() {
  const tbody = document.getElementById("history-tbody");
  const query = (document.getElementById("history-search").value || "").toLowerCase().trim();
  tbody.innerHTML = "";

  const filtered = state.logs.filter((l) => {
    if (!query) return true;
    return (
      (l.modelName || "").toLowerCase().includes(query) ||
      (l.date || "").toLowerCase().includes(query) ||
      String(l.cycle || "").includes(query)
    );
  });

  filtered.forEach((l) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(l.date)}</td>
      <td><strong>${escapeHtml(l.modelName)}</strong></td>
      <td>#${l.cycle || 1}</td>
      <td>${l.prevStock}</td>
      <td>${l.todayStock}</td>
      <td>${l.shipped}</td>
      <td>${l.damaged}</td>
      <td><strong>${l.production}</strong></td>
      <td>${l.manualOverride !== null && l.manualOverride !== undefined ? l.manualOverride : "—"}</td>
    `;
    tbody.appendChild(tr);
  });
}

function renderReport() {
  const dateVal = document.getElementById("report-date").value || todayISO();
  const overrideSelect = document.getElementById("override-log-select");
  const dayLogs = state.logs.filter((l) => l.date === dateVal);

  overrideSelect.innerHTML = "";
  dayLogs.forEach((l) => {
    const opt = document.createElement("option");
    opt.value = l.id;
    opt.textContent = `${l.modelName} (Auto: ${l.production})`;
    overrideSelect.appendChild(opt);
  });

  const selectedId = overrideSelect.value;
  const selectedLog = dayLogs.find((l) => l.id === selectedId);
  document.getElementById("override-value-input").value =
    selectedLog && selectedLog.manualOverride !== null && selectedLog.manualOverride !== undefined
      ? selectedLog.manualOverride
      : "";

  const lines = [
    `LAPORAN PRODUKSI & STOK / 生产与库存日报`,
    `Tanggal / 日期: ${dateVal}`,
    `----------------------------------------`
  ];

  if (!dayLogs.length) {
    lines.push("Belum ada log pada tanggal ini / 当日暂无记录。");
  } else {
    let totalProd = 0;
    dayLogs.forEach((l) => {
      const effectiveProd =
        l.manualOverride !== null && l.manualOverride !== undefined
          ? Number(l.manualOverride)
          : Number(l.production);
      totalProd += effectiveProd;
      const overrideTag =
        l.manualOverride !== null && l.manualOverride !== undefined ? " [Manual / 手动调整]" : "";
      lines.push(
        `• ${l.modelName} (Siklus/周期 #${l.cycle || 1}): Produksi/产量 ${effectiveProd}${overrideTag} | Stok/库存 ${l.todayStock} | Kirim/发货 ${l.shipped} | Rusak/不良 ${l.damaged}`
      );
    });
    lines.push(`----------------------------------------`);
    lines.push(`Total Produksi / 总产量: ${totalProd}`);
  }

  document.getElementById("report-output").value = lines.join("\n");
}

function renderUsersTab() {
  const list = document.getElementById("users-role-list");
  list.innerHTML = `
    <div class="surface-tile">
      <span class="muted-label">Peran Sistem</span>
      <strong>Admin</strong>
      <span class="helper-copy">Akses penuh: tambah model, reset siklus ke 0, input log, override laporan, ekspor data.</span>
    </div>
    <div class="surface-tile">
      <span class="muted-label">Peran Sistem</span>
      <strong>Supervisor</strong>
      <span class="helper-copy">Input harian, penyesuaian angka laporan grup, dan ekspor riwayat.</span>
    </div>
    <div class="surface-tile">
      <span class="muted-label">Peran Sistem</span>
      <strong>Operator</strong>
      <span class="helper-copy">Input log harian dan melihat laporan serta riwayat.</span>
    </div>
  `;
}

function renderAll() {
  renderKpi();
  renderModels();
  renderHistory();
  renderReport();
  renderUsersTab();
}

function exportCsv() {
  const headers = [
    "Tanggal",
    "Model",
    "Siklus",
    "StokKemarin",
    "StokHariIni",
    "Shipped",
    "Damaged",
    "ProduksiOtomatis",
    "OverrideManual"
  ];
  const rows = state.logs.map((l) => [
    l.date,
    l.modelName,
    l.cycle || 1,
    l.prevStock,
    l.todayStock,
    l.shipped,
    l.damaged,
    l.production,
    l.manualOverride ?? ""
  ]);

  const csvContent =
    [headers, ...rows]
      .map((r) => r.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(","))
      .join("\n");

  const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `PipTrack_${todayISO()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function checkBackgroundReleaseOnce() {
  if (localStorage.getItem(RELEASE_NOTES_ID)) return;
  const banner = document.getElementById("release-banner");
  document.getElementById("release-title").textContent = `PipTrack v${APP_VERSION} · Modern UI`;
  document.getElementById("release-notes").textContent =
    "Antarmuka diperbarui dengan ringkasan KPI, tata letak kartu modern, rumus otomatis, siklus dari 0, laporan ID & Mandarin dengan override manual, serta ekspor CSV/Excel.";
  banner.classList.remove("hidden");
}

function escapeHtml(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("log-date").value = todayISO();
  document.getElementById("report-date").value = todayISO();
  loadLocalState();
  initFirebaseSafe();

  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("login-error");
    errEl.classList.add("hidden");
    const email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;

    if (!auth) {
      errEl.textContent = "Firebase Auth belum tersedia. Gunakan Mode Uji Coba Lokal / Demo.";
      errEl.classList.remove("hidden");
      return;
    }

    try {
      await auth.signInWithEmailAndPassword(email, password);
    } catch (err) {
      errEl.textContent = err.message || "Gagal masuk. Periksa email/password atau coba Mode Demo.";
      errEl.classList.remove("hidden");
    }
  });

  document.getElementById("demo-mode-btn").addEventListener("click", () => {
    isDemoMode = true;
    currentUser = { uid: "demo-user-local", email: "demo@piptrack.local" };
    loadLocalState();
    showMainApp("Mode Uji Coba Lokal", "Admin");
  });

  document.getElementById("logout-btn").addEventListener("click", async () => {
    if (auth && !isDemoMode) {
      try { await auth.signOut(); } catch (_) {}
    }
    isDemoMode = false;
    currentUser = null;
    showLoginScreen();
  });

  document.querySelectorAll(".sub-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".sub-tab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  document.getElementById("add-model-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("new-model-name").value.trim();
    const line = document.getElementById("new-model-line").value.trim();
    const stock = Number(document.getElementById("new-model-stock").value || 0);
    if (!name) return;

    const newModel = {
      id: "mdl-" + Date.now(),
      name,
      line,
      cycle: 1,
      currentStock: stock,
      userId: getActiveUserId()
    };
    state.models.push(newModel);
    await persistModel(newModel);
    e.target.reset();
    document.getElementById("new-model-stock").value = "0";
    renderAll();
  });

  ["log-prev-stock", "log-today-stock", "log-shipped", "log-damaged"].forEach((id) => {
    document.getElementById(id).addEventListener("input", updateFormulaPreview);
  });

  document.getElementById("log-model-select").addEventListener("change", syncPrevStockFromSelectedModel);

  document.getElementById("daily-log-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const modelId = document.getElementById("log-model-select").value;
    const model = state.models.find((m) => m.id === modelId);
    if (!model) return;

    const date = document.getElementById("log-date").value || todayISO();
    const prevStock = Number(document.getElementById("log-prev-stock").value || 0);
    const todayStock = Number(document.getElementById("log-today-stock").value || 0);
    const shipped = Number(document.getElementById("log-shipped").value || 0);
    const damaged = Number(document.getElementById("log-damaged").value || 0);
    const production = calculateProduction(todayStock, shipped, damaged, prevStock);

    const logEntry = {
      id: "log-" + Date.now(),
      modelId: model.id,
      modelName: model.name,
      cycle: model.cycle || 1,
      date,
      prevStock,
      todayStock,
      shipped,
      damaged,
      production,
      manualOverride: null,
      userId: getActiveUserId()
    };

    model.currentStock = todayStock;
    state.logs.unshift(logEntry);
    await persistModel(model);
    await persistLog(logEntry);

    document.getElementById("log-shipped").value = "0";
    document.getElementById("log-damaged").value = "0";
    renderAll();
  });

  document.getElementById("report-date").addEventListener("change", renderReport);
  document.getElementById("override-log-select").addEventListener("change", renderReport);

  document.getElementById("apply-override-btn").addEventListener("click", async () => {
    const id = document.getElementById("override-log-select").value;
    const rawVal = document.getElementById("override-value-input").value;
    const logItem = state.logs.find((l) => l.id === id);
    if (!logItem || rawVal === "") return;
    logItem.manualOverride = Number(rawVal);
    await persistLog(logItem);
    renderAll();
  });

  document.getElementById("clear-override-btn").addEventListener("click", async () => {
    const id = document.getElementById("override-log-select").value;
    const logItem = state.logs.find((l) => l.id === id);
    if (!logItem) return;
    logItem.manualOverride = null;
    await persistLog(logItem);
    renderAll();
  });

  document.getElementById("copy-report-btn").addEventListener("click", async () => {
    const txt = document.getElementById("report-output").value;
    try {
      await navigator.clipboard.writeText(txt);
      alert("Laporan berhasil disalin!");
    } catch (_) {
      document.getElementById("report-output").select();
      document.execCommand("copy");
      alert("Laporan disalin!");
    }
  });

  document.getElementById("history-search").addEventListener("input", renderHistory);
  document.getElementById("export-csv-btn").addEventListener("click", exportCsv);
  document.getElementById("dismiss-release-btn").addEventListener("click", () => {
    localStorage.setItem(RELEASE_NOTES_ID, "1");
    document.getElementById("release-banner").classList.add("hidden");
  });
});
