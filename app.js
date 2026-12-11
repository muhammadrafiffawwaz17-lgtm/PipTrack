const firebaseConfig = {
  apiKey: "AIzaSyD1XA6o-h7h57hjmnj8BVqXiGyLngNh60U",
  authDomain: "piptrack.firebaseapp.com",
  projectId: "piptrack",
  storageBucket: "piptrack.firebasestorage.app",
  messagingSenderId: "976832731466",
  appId: "1:976832731466:web:1cc631789837324c76c9b3",
  measurementId: "G-DC7DW3MBGM"
};

const APP_VERSION = "3.1.3";
const VERSION_KEY = "piptrack_installed_version";
const RELEASE_NOTES_ID = "piptrack_release_seen_" + APP_VERSION;
const LOCAL_STORAGE_KEY = "piptrack_local_state_v2";
const SESSION_STORAGE_KEY = "piptrack_active_session_v1";

const FIXED_OWNER_ROLE = Object.freeze({
  id: "OWNER",
  label: "Pemilik (Terkunci Permanen)",
  immutable: true
});

let db = null;
let auth = null;
let currentUser = null;
let isDemoMode = false;
let deferredInstallPrompt = null;

let state = {
  models: [],
  bomMaterials: [],
  moList: [],
  logs: [],
  ownerProfile: Object.freeze({
    role: "OWNER",
    roleLabel: FIXED_OWNER_ROLE.label,
    locked: true
  })
};

const TAB_LABELS = {
  dashboard: "Dashboard & Produksi",
  "production-log": "Laporan Produksi",
  materials: "Master Material (BOM)",
  "mo-list": "MO List / Material Datang",
  "add-model": "Tambah Model",
  report: "Laporan Harian",
  history: "Riwayat Transaksi",
  users: "Akun & Peran"
};

function hideBrandSplash() {
  const splash = document.getElementById("piptrack-splash");
  if (!splash || splash.classList.contains("splash-hide")) return;
  splash.classList.add("splash-hide");
  setTimeout(() => {
    splash.remove();
  }, 480);
}

// Native mobile scroll enabled (no blocking non-passive touchmove listeners)

function enforceImmutableOwnerRole() {
  state.ownerProfile = Object.freeze({
    role: "OWNER",
    roleLabel: FIXED_OWNER_ROLE.label,
    locked: true
  });
  return FIXED_OWNER_ROLE;
}

let pendingServiceWorker = null;

function compareSemver(a, b) {
  const pa = String(a || "0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function hideUpdateAvailableBanner() {
  const banner = document.getElementById("update-available-banner");
  if (banner) banner.classList.add("hidden");
}

function showUpdateAvailableBanner(remoteVersionText) {
  const banner = document.getElementById("update-available-banner");
  if (!banner) return;
  if (remoteVersionText && compareSemver(remoteVersionText, APP_VERSION) <= 0) {
    hideUpdateAvailableBanner();
    return;
  }
  const titleEl = document.getElementById("update-avail-title");
  if (titleEl) {
    titleEl.textContent = remoteVersionText
      ? `Pembaruan Tersedia (v${String(remoteVersionText).replace(/^v/i, "")})`
      : "Pembaruan Tersedia (Versi Baru Siap)";
  }
  banner.classList.remove("hidden");
}

async function setupAutoCacheAndSW() {
  hideUpdateAvailableBanner();
  try {
    const savedVersion = localStorage.getItem(VERSION_KEY);
    if (savedVersion !== APP_VERSION) {
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      localStorage.setItem(VERSION_KEY, APP_VERSION);
    }

    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.register("./sw.js?v=" + APP_VERSION, {
        updateViaCache: "none"
      });

      if (reg.waiting) {
        pendingServiceWorker = reg.waiting;
        checkForAppUpdate(false);
      }

      reg.addEventListener("updatefound", () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener("statechange", () => {
          if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
            pendingServiceWorker = newWorker;
            checkForAppUpdate(false);
          }
        });
      });

      reg.update().catch(() => {});
    }

    checkForAppUpdate(false);
  } catch (err) {
    console.warn("Cache/SW sync info:", err);
  }
}

async function checkForAppUpdate(manualClick = false) {
  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !k.includes(APP_VERSION)).map((k) => caches.delete(k)));
    }

    const res = await fetch("./manifest.json?ts=" + Date.now(), { cache: "no-store" });
    if (res.ok) {
      const remoteManifest = await res.json();
      const remoteVer = String(remoteManifest.version || "").trim();
      if (remoteVer && compareSemver(remoteVer, APP_VERSION) > 0) {
        if (manualClick) {
          await applyUpdateAndExitNotice();
        } else {
          showUpdateAvailableBanner(remoteVer);
        }
        return;
      } else {
        hideUpdateAvailableBanner();
      }
    }

    if (manualClick) {
      showActionToast(`Aplikasi sudah di versi terbaru (v${APP_VERSION})`, "info");
    }
  } catch (_) {
    if (manualClick) {
      showActionToast(`Tidak dapat memeriksa pembaruan (tetap di v${APP_VERSION})`, "warning");
    }
  }
}

async function applyUpdateAndExitNotice() {
  if (currentUser && currentUser.email) {
    saveActiveSession(currentUser.email, getActiveUserId(), isDemoMode);
  }

  const exitModal = document.getElementById("updating-exit-modal");
  if (exitModal) exitModal.classList.remove("hidden");

  try {
    localStorage.removeItem("piptrack_release_seen_" + APP_VERSION);
    localStorage.removeItem(VERSION_KEY);
  } catch (_) {}

  let reloadedByController = false;
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener(
      "controllerchange",
      () => {
        if (reloadedByController) return;
        reloadedByController = true;
        const url = new URL(window.location.href);
        url.searchParams.set("v", APP_VERSION);
        url.searchParams.set("ts", Date.now());
        window.location.replace(url.toString());
      },
      { once: true }
    );
  }

  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const reg of regs) {
        if (reg.waiting) {
          reg.waiting.postMessage({ type: "SKIP_WAITING" });
        }
        await reg.update().catch(() => {});
        if (reg.waiting) {
          reg.waiting.postMessage({ type: "SKIP_WAITING" });
        }
      }
      if (pendingServiceWorker) {
        pendingServiceWorker.postMessage({ type: "SKIP_WAITING" });
      }
    }
  } catch (_) {}

  try {
    const baseDir = window.location.href.substring(0, window.location.href.lastIndexOf("/") + 1);
    await fetch(`${baseDir}manifest.json?ts=${Date.now()}`, { cache: "no-store" }).catch(() => {});
    await fetch(`${baseDir}app.js?v=${APP_VERSION}&ts=${Date.now()}`, { cache: "no-store" }).catch(() => {});
    await fetch(`${baseDir}index.html?v=${APP_VERSION}&ts=${Date.now()}`, { cache: "no-store" }).catch(() => {});
  } catch (_) {}

  setTimeout(() => {
    if (reloadedByController) return;
    reloadedByController = true;
    const url = new URL(window.location.href);
    url.searchParams.set("v", APP_VERSION);
    url.searchParams.set("ts", Date.now());
    window.location.replace(url.toString());
  }, 1100);
}

function saveActiveSession(email, uid, demoFlag) {
  try {
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({ email: email || "", uid: uid || "", isDemoMode: !!demoFlag })
    );
  } catch (_) {}
}

function getSavedSession() {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function clearSavedSession() {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch (_) {}
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function getActiveUserId() {
  if (currentUser && currentUser.uid) return currentUser.uid;
  return "owner-local-session";
}

function normalizeLoginIdentifier(rawInput) {
  const clean = String(rawInput || "").trim();
  if (!clean) return "";
  if (clean.includes("@")) return clean;
  return `${clean.toLowerCase().replace(/\s+/g, "")}@piptrack.app`;
}

function makeDeterministicUid(identifier) {
  const norm = String(identifier || "owner").trim().toLowerCase();
  try {
    return "owner_" + btoa(unescape(encodeURIComponent(norm))).replace(/=/g, "");
  } catch (_) {
    return "owner_" + norm.replace(/[^a-z0-9]/g, "_");
  }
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
      if (envStatus) {
        envStatus.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400"></span><span>Cloud Singkron siap · v${APP_VERSION}</span>`;
      }

      auth.onAuthStateChanged(async (user) => {
        if (user) {
          isDemoMode = false;
          currentUser = user;
          saveActiveSession(user.email, user.uid, false);
          await loadCloudData();
          showMainApp();
        } else {
          const saved = getSavedSession();
          if (saved && saved.email) {
            isDemoMode = true;
            currentUser = {
              uid: saved.uid || makeDeterministicUid(saved.email),
              email: saved.email
            };
            loadLocalState();
            showMainApp();
          } else if (!currentUser && !isDemoMode) {
            showLoginScreen();
          }
        }
      });
    } else if (envStatus) {
      envStatus.innerHTML = `<span class="w-2 h-2 rounded-full bg-cyan-400"></span><span>Workspace Lokal siap · v${APP_VERSION}</span>`;
    }
  } catch (_) {
    if (envStatus) {
      envStatus.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400"></span><span>Mode Lokal aktif · v${APP_VERSION}</span>`;
    }
  }
}

function loadLocalState() {
  enforceImmutableOwnerRole();
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      state.models = Array.isArray(parsed.models) ? parsed.models : [];
      state.bomMaterials = Array.isArray(parsed.bomMaterials) ? parsed.bomMaterials : [];
      state.moList = Array.isArray(parsed.moList) ? parsed.moList : [];
      state.logs = Array.isArray(parsed.logs) ? parsed.logs : [];
    }
  } catch (_) {}

  if (!state.models.length) {
    const defaultModelId = "mdl-sample-1";
    state.models = [
      {
        id: defaultModelId,
        name: "Model A-101",
        line: "Pre Assembly",
        cycle: 1,
        currentStock: 0,
        userId: getActiveUserId()
      }
    ];
    if (!state.bomMaterials.length) {
      state.bomMaterials = [
        {
          id: "bom-sample-1",
          modelId: defaultModelId,
          modelName: "Model A-101",
          code: "MAT-GL-01",
          name: "Pintu Kaca Utama",
          spec: "Tempered Glass 4mm",
          usagePerUnit: 1,
          stock: 100,
          userId: getActiveUserId()
        },
        {
          id: "bom-sample-2",
          modelId: defaultModelId,
          modelName: "Model A-101",
          code: "MAT-HG-02",
          name: "Engsel Pintu",
          spec: "Stainless Steel Heavy Duty",
          usagePerUnit: 2,
          stock: 200,
          userId: getActiveUserId()
        }
      ];
    }
  }
}

function saveLocalState() {
  enforceImmutableOwnerRole();
  localStorage.setItem(
    LOCAL_STORAGE_KEY,
    JSON.stringify({
      models: state.models,
      bomMaterials: state.bomMaterials,
      moList: state.moList,
      logs: state.logs,
      ownerRole: "OWNER"
    })
  );
}

async function loadCloudData() {
  loadLocalState();
  if (!db || !currentUser) return;
  try {
    const uid = currentUser.uid;
    const [modelsSnap, bomSnap, moSnap, logsSnap] = await Promise.all([
      db.collection("piptrack_models").where("userId", "==", uid).get(),
      db.collection("piptrack_bom_materials").where("userId", "==", uid).get(),
      db.collection("piptrack_mo_list").where("userId", "==", uid).get(),
      db.collection("piptrack_logs").where("userId", "==", uid).get()
    ]);

    if (!modelsSnap.empty) state.models = modelsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (!bomSnap.empty) state.bomMaterials = bomSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (!moSnap.empty) state.moList = moSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (!logsSnap.empty) state.logs = logsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    saveLocalState();
  } catch (err) {
    console.warn("Gagal membaca data cloud, memakai cache lokal:", err);
  }
}

function syncDocToCloudBackground(collectionName, item) {
  if (!db || !currentUser || isDemoMode) return;
  db.collection(collectionName)
    .doc(item.id)
    .set(item, { merge: true })
    .catch((err) => {
      console.warn(`Gagal simpan ke ${collectionName}:`, err);
    });
}

async function persistDoc(collectionName, item) {
  item.userId = getActiveUserId();
  saveLocalState();
  syncDocToCloudBackground(collectionName, item);
}

async function deleteDocCloud(collectionName, docId) {
  saveLocalState();
  if (db && currentUser && !isDemoMode) {
    db.collection(collectionName)
      .doc(docId)
      .delete()
      .catch(() => {});
  }
}

function showLoginScreen() {
  document.getElementById("main-screen").classList.add("hidden");
  document.getElementById("login-screen").classList.remove("hidden");
  hideBrandSplash();
}

function showMainApp() {
  enforceImmutableOwnerRole();
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("main-screen").classList.remove("hidden");

  const emailDisplay =
    currentUser && currentUser.email
      ? `${currentUser.email} (Pemilik)`
      : isDemoMode
      ? "Akun Pemilik Lokal (Mode Demo)"
      : "Akun Pemilik";

  document.getElementById("owner-account-email").textContent = emailDisplay;
  document.getElementById("sync-status").textContent = isDemoMode
    ? "Sesi Lokal Aktif · Pemilik"
    : "Cloud Singkron · Pemilik";

  renderAll();
  hideBrandSplash();
  checkBackgroundReleaseOnce();
}

function calculateProduction(todayStock, shipped, damaged, prevStock) {
  return Number(todayStock || 0) + Number(shipped || 0) + Number(damaged || 0) - Number(prevStock || 0);
}

function updateFormulaAndBomPreview() {
  const modelId = document.getElementById("log-model-select").value;
  const prev = Number(document.getElementById("log-prev-stock").value || 0);
  const today = Number(document.getElementById("log-today-stock").value || 0);
  const shipped = Number(document.getElementById("log-shipped").value || 0);
  const damaged = Number(document.getElementById("log-damaged").value || 0);
  const prod = calculateProduction(today, shipped, damaged, prev);
  document.getElementById("calc-production").textContent = prod;

  const previewEl = document.getElementById("bom-deduction-preview");
  const modelBoms = state.bomMaterials.filter((b) => b.modelId === modelId);

  if (!modelBoms.length) {
    previewEl.innerHTML = `<p class="text-amber-300/90">Model ini belum memiliki daftar material BOM. Tambahkan di menu <strong>Master Material (BOM)</strong>.</p>`;
    return;
  }

  previewEl.innerHTML = modelBoms
    .map((b) => {
      const ratio = Number(b.usagePerUnit || 1);
      const totalUsed = Math.max(0, prod) * ratio;
      const remain = Number(b.stock || 0) - totalUsed;
      const warnClass = remain < 0 ? "text-rose-400 font-bold" : "text-emerald-300 font-semibold";
      const specTag = b.spec ? ` <span class="text-cyan-300/90">[${escapeHtml(b.spec)}]</span>` : "";
      return `<div class="flex flex-col sm:flex-row sm:items-center sm:justify-between py-1.5 border-b border-slate-800/70 last:border-b-0 gap-1 sm:gap-3 min-w-0">
        <div class="min-w-0 break-words leading-snug">
          <strong class="font-mono text-indigo-300 break-all">[${escapeHtml(b.code)}]</strong>
          <span class="text-slate-200">${escapeHtml(b.name)}</span>${specTag}
          <span class="text-slate-400 whitespace-nowrap">(${ratio} pcs)</span>
        </div>
        <div class="font-mono text-[11px] text-slate-300 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 sm:justify-end shrink-0">
          <span>Stok: ${b.stock}</span>
          <span>→</span>
          <span>Terpakai: <strong class="text-amber-300">-${totalUsed}</strong></span>
          <span>→</span>
          <span>Sisa: <span class="${warnClass}">${remain}</span></span>
        </div>
      </div>`;
    })
    .join("");
}

function getAutoPrevStockForModel(model) {
  if (!model) return 0;
  const modelLogs = state.logs.filter((l) => l.modelId === model.id && Number(l.cycle || 1) === Number(model.cycle || 1));
  if (modelLogs.length > 0) {
    return Number(modelLogs[0].todayStock ?? model.currentStock ?? 0);
  }
  return Number(model.currentStock || 0);
}

function syncPrevStockFromSelectedModel(forceAuto = true) {
  const modelId = document.getElementById("log-model-select").value;
  const model = state.models.find((m) => m.id === modelId);
  const prevInput = document.getElementById("log-prev-stock");
  const hintEl = document.getElementById("prev-stock-hint");
  if (model) {
    const autoVal = getAutoPrevStockForModel(model);
    if (forceAuto && prevInput) {
      prevInput.value = autoVal;
      prevInput.dataset.manualEdited = "0";
    }
    document.getElementById("cycle-indicator").textContent = `Siklus #${model.cycle || 1}`;
    if (hintEl) {
      hintEl.textContent = `Auto stok: ${autoVal} unit (bisa diubah manual kapan saja).`;
    }
  }
  updateFormulaAndBomPreview();
}

function getMoProductTargetUnits(m) {
  if (m && m.moInputQty !== undefined && m.moInputQty !== null && Number(m.moInputQty) > 0) {
    return Number(m.moInputQty);
  }
  const ratio = Math.max(1, Number(m?.usagePerUnit || 1));
  return Math.round(Number(m?.qty || 0) / ratio);
}

function renderKpi() {
  const totalModels = state.models.length;
  const totalMatTypes = state.bomMaterials.length;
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

  const seenMoModel = new Map();
  state.moList.forEach((m) => {
    const key = `${String(m.moNumber || m.id)}__${String(m.modelId || m.modelName)}`;
    const units = getMoProductTargetUnits(m);
    if (!seenMoModel.has(key) || units > seenMoModel.get(key).units) {
      seenMoModel.set(key, {
        modelId: m.modelId,
        modelName: m.modelName,
        units
      });
    }
  });

  const moTargetByModel = new Map();
  let totalMoTargetUnits = 0;
  seenMoModel.forEach((entry) => {
    totalMoTargetUnits += entry.units;
    const mKey = entry.modelId || entry.modelName;
    moTargetByModel.set(mKey, (moTargetByModel.get(mKey) || 0) + entry.units);
  });

  const producedByModel = new Map();
  state.logs.forEach((l) => {
    const val = Math.max(
      0,
      l.manualOverride !== null && l.manualOverride !== undefined
        ? Number(l.manualOverride)
        : Number(l.production || 0)
    );
    const mKey = l.modelId || l.modelName;
    producedByModel.set(mKey, (producedByModel.get(mKey) || 0) + val);
  });

  const unproducedListEl = document.getElementById("kpi-unproduced-per-model");
  if (unproducedListEl) {
    const modelKeys = new Set([...moTargetByModel.keys(), ...producedByModel.keys()]);
    if (!modelKeys.size) {
      unproducedListEl.innerHTML = `<p class="text-slate-500 text-[11px]">Belum ada target MO</p>`;
    } else {
      const itemsHtml = Array.from(modelKeys).map((mKey) => {
        const modelObj = state.models.find((m) => m.id === mKey || m.name === mKey);
        const labelName = modelObj ? modelObj.name : mKey;
        const targetUnits = moTargetByModel.get(mKey) || 0;
        const doneUnits = producedByModel.get(mKey) || 0;
        const remaining = Math.max(0, targetUnits - doneUnits);
        return `<div class="flex items-center justify-between gap-2 py-0.5 border-b border-slate-800/70 last:border-b-0">
          <span class="truncate text-slate-200 font-medium">${escapeHtml(labelName)}</span>
          <strong class="font-mono tabular-nums shrink-0 ${remaining > 0 ? "text-amber-300" : "text-emerald-400"}">${remaining.toLocaleString("id-ID")} unit</strong>
        </div>`;
      });
      unproducedListEl.innerHTML = itemsHtml.join("");
    }
  }

  document.getElementById("kpi-models").textContent = totalModels;
  document.getElementById("kpi-mat-types").textContent = totalMatTypes;
  document.getElementById("kpi-today-prod").textContent = todayProd.toLocaleString("id-ID");
  const moTargetEl = document.getElementById("kpi-mo-target-total");
  if (moTargetEl) moTargetEl.textContent = totalMoTargetUnits.toLocaleString("id-ID");
}

function renderModels() {
  const logSelect = document.getElementById("log-model-select");
  const bomSelect = document.getElementById("bom-model-select");
  const moModelFilter = document.getElementById("mo-model-filter");
  const grid = document.getElementById("models-list");
  const regTbody = document.getElementById("registered-models-tbody");

  const prevSelectedLog = logSelect.value;
  const prevSelectedBom = bomSelect.value;
  const prevSelectedMoFilter = moModelFilter.value;

  logSelect.innerHTML = "";
  bomSelect.innerHTML = "";
  moModelFilter.innerHTML = `<option value="ALL">Semua Model</option>`;
  grid.innerHTML = "";
  regTbody.innerHTML = "";

  state.models.forEach((m) => {
    const opt1 = document.createElement("option");
    opt1.value = m.id;
    opt1.textContent = `${m.name} · ${m.line || "Umum"} [Siklus #${m.cycle || 1}]`;
    logSelect.appendChild(opt1);

    const opt2 = document.createElement("option");
    opt2.value = m.id;
    opt2.textContent = `${m.name} (${m.line || "Umum"})`;
    bomSelect.appendChild(opt2);

    const opt3 = document.createElement("option");
    opt3.value = m.id;
    opt3.textContent = m.name;
    moModelFilter.appendChild(opt3);

    const modelBoms = state.bomMaterials.filter((b) => b.modelId === m.id);
    const bomHtml = modelBoms.length
      ? modelBoms
          .map(
            (b) => `<div class="flex items-center justify-between text-[11px] py-1 border-b border-slate-800/70 last:border-b-0">
              <span class="truncate pr-2"><span class="font-mono text-indigo-300">${escapeHtml(b.code)}</span> · ${escapeHtml(b.name)} <span class="text-amber-300">(${b.usagePerUnit}x)</span></span>
              <strong class="font-mono ${Number(b.stock) <= 10 ? "text-rose-400" : "text-cyan-300"} shrink-0">${Number(b.stock || 0)} pcs</strong>
            </div>`
          )
          .join("")
      : `<p class="text-[11px] text-slate-500 italic">Belum ada material BOM terdaftar</p>`;

    const tile = document.createElement("div");
    tile.className = "bg-slate-950/90 border border-slate-800/90 hover:border-cyan-500/35 rounded-2xl p-4 flex flex-col justify-between gap-3 transition";
    tile.innerHTML = `
      <div class="space-y-2.5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="font-bold text-white text-sm">${escapeHtml(m.name)}</p>
            <p class="text-[11px] text-slate-400">${escapeHtml(m.line || "Line Umum")} · Siklus #${m.cycle || 1}</p>
          </div>
          <span class="text-[11px] px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold shrink-0">
            Jadi: ${Number(m.currentStock || 0)}
          </span>
        </div>

        <div class="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800/80 space-y-1">
          <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Sisa Stok Material (${modelBoms.length} Jenis)</p>
          ${bomHtml}
        </div>
      </div>

      <div class="flex items-center gap-1.5">
        <button type="button" data-reset-id="${m.id}"
          class="flex-1 py-2 px-2.5 rounded-xl bg-slate-900 hover:bg-cyan-500/15 text-slate-300 hover:text-cyan-300 border border-slate-800 hover:border-cyan-500/35 text-xs font-semibold transition">
          ▷ Siklus
        </button>
        <button type="button" data-edit-model="${m.id}"
          class="py-2 px-2.5 rounded-xl bg-slate-900 hover:bg-amber-500/20 text-amber-300 border border-slate-800 hover:border-amber-500/40 text-xs font-semibold transition">
          Edit
        </button>
        <button type="button" data-del-model="${m.id}"
          class="py-2 px-2.5 rounded-xl bg-slate-900 hover:bg-rose-500/20 text-rose-300 border border-slate-800 hover:border-rose-500/40 text-xs font-semibold transition">
          Hapus
        </button>
      </div>
    `;
    grid.appendChild(tile);

    const row = document.createElement("tr");
    row.className = "hover:bg-slate-800/40 transition";
    row.innerHTML = `
      <td class="py-2.5 px-3 font-semibold text-white">${escapeHtml(m.name)}</td>
      <td class="py-2.5 px-3 text-slate-300">${escapeHtml(m.line || "Line Umum")}</td>
      <td class="py-2.5 px-3 text-cyan-300 font-semibold">#${m.cycle || 1}</td>
      <td class="py-2.5 px-3 text-indigo-300 font-semibold">${modelBoms.length} jenis material</td>
      <td class="py-2.5 px-3 font-mono tabular-nums">${Number(m.currentStock || 0)} unit</td>
      <td class="py-2.5 px-3 whitespace-nowrap space-x-1.5">
        <button type="button" data-edit-model="${m.id}" class="text-xs px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-semibold transition">
          Edit
        </button>
        <button type="button" data-del-model="${m.id}" class="text-xs px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 font-semibold transition">
          Hapus
        </button>
      </td>
    `;
    regTbody.appendChild(row);
  });

  if (prevSelectedLog && state.models.some((m) => m.id === prevSelectedLog)) logSelect.value = prevSelectedLog;
  if (prevSelectedBom && state.models.some((m) => m.id === prevSelectedBom)) bomSelect.value = prevSelectedBom;
  if (prevSelectedMoFilter) moModelFilter.value = prevSelectedMoFilter;

  grid.querySelectorAll("[data-reset-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-reset-id");
      const target = state.models.find((item) => item.id === id);
      if (!target) return;
      target.cycle = Number(target.cycle || 1) + 1;
      target.currentStock = 0;
      await persistDoc("piptrack_models", target);
      renderAll();
    });
  });

  document.querySelectorAll("[data-del-model]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-model");
      const target = state.models.find((item) => item.id === id);
      if (!target) return;
      const ok = confirm(`Hapus model "${target.name}"? Material BOM yang terhubung ke model ini juga akan ikut dihapus.`);
      if (!ok) return;

      const linkedBoms = state.bomMaterials.filter((b) => b.modelId === id);
      state.models = state.models.filter((item) => item.id !== id);
      state.bomMaterials = state.bomMaterials.filter((item) => item.modelId !== id);

      await deleteDocCloud("piptrack_models", id);
      for (const b of linkedBoms) {
        await deleteDocCloud("piptrack_bom_materials", b.id);
      }
      renderAll();
    });
  });

  document.querySelectorAll("[data-edit-model]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-edit-model");
      const target = state.models.find((item) => item.id === id);
      if (!target) return;
      document.getElementById("edit-model-id").value = target.id;
      document.getElementById("edit-model-name").value = target.name || "";
      document.getElementById("edit-model-line").value = target.line || "";
      document.getElementById("edit-model-stock").value = Number(target.currentStock || 0);
      document.getElementById("edit-model-modal").classList.remove("hidden");
    });
  });

  renderMoMaterialDropdown();
  syncPrevStockFromSelectedModel();
}

function getMoTargetMaterials() {
  const filterModelId = document.getElementById("mo-model-filter")?.value || "ALL";
  const selectedVal = document.getElementById("mo-material-select")?.value || "__ALL_MODEL__";

  const modelItems =
    filterModelId && filterModelId !== "ALL"
      ? state.bomMaterials.filter((b) => b.modelId === filterModelId)
      : state.bomMaterials;

  if (selectedVal === "__ALL_MODEL__" || !selectedVal) {
    return modelItems;
  }
  const single = modelItems.find((b) => b.id === selectedVal);
  return single ? [single] : modelItems;
}

function getMoAddedQtyForMaterial(moQty, usagePerUnit) {
  const baseQty = Math.max(0, Number(moQty || 0));
  const ratio = Math.max(1, Number(usagePerUnit || 1));
  return baseQty * ratio;
}

function renderMoTargetPreview() {}

function openThemedConfirm({ badge = "Konfirmasi Hapus Data", title = "Konfirmasi", message = "" }) {
  return new Promise((resolve) => {
    const modal = document.getElementById("app-confirm-modal");
    const badgeEl = document.getElementById("app-confirm-badge");
    const titleEl = document.getElementById("app-confirm-title");
    const msgEl = document.getElementById("app-confirm-message");
    const okBtn = document.getElementById("app-confirm-ok");
    const cancelBtn = document.getElementById("app-confirm-cancel");

    if (!modal || !titleEl || !msgEl || !okBtn || !cancelBtn) {
      resolve(window.confirm(message));
      return;
    }

    if (badgeEl) badgeEl.textContent = badge;
    titleEl.textContent = title;
    msgEl.textContent = message;
    modal.classList.remove("hidden");

    const cleanup = (result) => {
      modal.classList.add("hidden");
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      modal.removeEventListener("click", onBackdrop);
      resolve(result);
    };

    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const onBackdrop = (e) => {
      if (e.target === modal) cleanup(false);
    };

    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    modal.addEventListener("click", onBackdrop);
  });
}

function renderMoMaterialDropdown() {
  const filterModelId = document.getElementById("mo-model-filter").value;
  const matSelect = document.getElementById("mo-material-select");
  matSelect.innerHTML = "";

  const items =
    filterModelId && filterModelId !== "ALL"
      ? state.bomMaterials.filter((b) => b.modelId === filterModelId)
      : state.bomMaterials;

  if (!items.length) {
    const opt = document.createElement("option");
    opt.value = "__ALL_MODEL__";
    opt.textContent = "Semua Material Model (Belum ada BOM)";
    matSelect.appendChild(opt);
    renderMoTargetPreview();
    return;
  }

  const allOpt = document.createElement("option");
  allOpt.value = "__ALL_MODEL__";
  allOpt.textContent = `★ Otomatis Semua Material Model (${items.length} jenis)`;
  matSelect.appendChild(allOpt);

  items.forEach((b) => {
    const opt = document.createElement("option");
    opt.value = b.id;
    opt.textContent = `Satuan: [${b.code}] ${b.name} (Sisa: ${b.stock} pcs)`;
    matSelect.appendChild(opt);
  });

  matSelect.value = "__ALL_MODEL__";
  renderMoTargetPreview();
}

function bindBomActionHandlers(container) {
  container.querySelectorAll("[data-edit-bom]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-edit-bom");
      const item = state.bomMaterials.find((b) => b.id === id);
      if (!item) return;

      const modelSel = document.getElementById("edit-bom-model");
      modelSel.innerHTML = "";
      state.models.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = `${m.name} (${m.line || "Umum"})`;
        modelSel.appendChild(opt);
      });
      modelSel.value = item.modelId;

      document.getElementById("edit-bom-id").value = item.id;
      document.getElementById("edit-bom-code").value = item.code || "";
      document.getElementById("edit-bom-name").value = item.name || "";
      document.getElementById("edit-bom-spec").value = item.spec || "";
      document.getElementById("edit-bom-stock").value = Number(item.stock || 0);

      const usageSel = document.getElementById("edit-bom-usage-select");
      const usageCustom = document.getElementById("edit-bom-usage-custom");
      if (Number(item.usagePerUnit) === 1 || Number(item.usagePerUnit) === 2) {
        usageSel.value = String(item.usagePerUnit);
        usageCustom.classList.add("hidden");
        usageCustom.value = "";
      } else {
        usageSel.value = "custom";
        usageCustom.classList.remove("hidden");
        usageCustom.value = Number(item.usagePerUnit || 1);
      }

      document.getElementById("edit-bom-modal").classList.remove("hidden");
    });
  });

  container.querySelectorAll("[data-del-bom]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-bom");
      const target = state.bomMaterials.find((item) => item.id === id);
      if (!target) return;
      if (!confirm(`Hapus material "[${target.code}] ${target.name}"?`)) return;
      state.bomMaterials = state.bomMaterials.filter((item) => item.id !== id);
      await deleteDocCloud("piptrack_bom_materials", id);
      renderAll();
    });
  });
}

function renderBomMaterials() {
  const container = document.getElementById("bom-grouped-list");
  if (!container) return;
  const q = (document.getElementById("bom-search").value || "").toLowerCase().trim();
  const modelFilterVal = document.getElementById("bom-view-model-filter")?.value || "ALL";
  container.innerHTML = "";

  const filterSel = document.getElementById("bom-view-model-filter");
  if (filterSel) {
    const prevVal = filterSel.value || "ALL";
    filterSel.innerHTML = `<option value="ALL">Semua Model (${state.models.length})</option>`;
    state.models.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.name;
      filterSel.appendChild(opt);
    });
    if (prevVal === "ALL" || state.models.some((m) => m.id === prevVal)) {
      filterSel.value = prevVal;
    }
  }

  const activeFilterId = filterSel ? filterSel.value : modelFilterVal;

  const filtered = state.bomMaterials.filter((b) => {
    if (activeFilterId !== "ALL" && b.modelId !== activeFilterId) return false;
    if (!q) return true;
    return (
      (b.code || "").toLowerCase().includes(q) ||
      (b.name || "").toLowerCase().includes(q) ||
      (b.spec || "").toLowerCase().includes(q) ||
      (b.modelName || "").toLowerCase().includes(q)
    );
  });

  const groups = [];
  const seenGroupKeys = new Set();

  state.models.forEach((m) => {
    if (activeFilterId !== "ALL" && m.id !== activeFilterId) return;
    const items = filtered.filter((b) => b.modelId === m.id);
    if (items.length > 0 || (!q && activeFilterId === m.id)) {
      groups.push({
        key: m.id,
        modelName: m.name,
        line: m.line || "Umum",
        items
      });
      seenGroupKeys.add(m.id);
    }
  });

  filtered.forEach((b) => {
    const key = b.modelId || b.modelName || "Lainnya";
    if (!seenGroupKeys.has(key)) {
      const items = filtered.filter((x) => (x.modelId || x.modelName || "Lainnya") === key);
      groups.push({
        key,
        modelName: b.modelName || "Model Lainnya",
        line: "",
        items
      });
      seenGroupKeys.add(key);
    }
  });

  if (!groups.length) {
    container.innerHTML = `<div class="p-6 text-center rounded-2xl bg-slate-950/70 border border-slate-800 text-xs text-slate-400">
      Tidak ada material terdaftar yang cocok dengan pencarian/filter saat ini.
    </div>`;
    return;
  }

  groups.forEach((grp) => {
    const card = document.createElement("div");
    card.className = "rounded-2xl bg-slate-950/90 border border-slate-800/90 overflow-hidden shadow-md";

    const rowsHtml = grp.items.length
      ? grp.items
          .map(
            (b, idx) => `
          <div class="p-3.5 sm:px-4 sm:py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 border-t border-slate-800/80 first:border-t-0 hover:bg-slate-900/60 transition">
            <div class="min-w-0 space-y-1">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-[11px] font-bold text-slate-500 font-mono">#${idx + 1}</span>
                <span class="font-mono text-xs font-extrabold text-indigo-300 bg-indigo-500/10 border border-indigo-500/30 px-2 py-0.5 rounded-md break-all">${escapeHtml(b.code)}</span>
                <span class="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/30 font-bold text-[11px]">${b.usagePerUnit} pcs/unit</span>
                <span class="font-mono font-bold text-xs ${Number(b.stock) <= 10 ? "text-rose-400" : "text-cyan-300"}">Stok: ${Number(b.stock || 0)} pcs</span>
              </div>
              <p class="text-sm font-semibold text-white leading-snug break-words">${escapeHtml(b.name)}</p>
              ${b.spec ? `<p class="text-xs text-cyan-300/90 break-words">Spec: ${escapeHtml(b.spec)}</p>` : ""}
            </div>
            <div class="flex items-center gap-2 shrink-0 self-end sm:self-center">
              <button type="button" data-edit-bom="${b.id}" class="text-xs px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-semibold transition">
                Edit
              </button>
              <button type="button" data-del-bom="${b.id}" class="text-xs px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 font-semibold transition">
                Hapus
              </button>
            </div>
          </div>`
          )
          .join("")
      : `<div class="p-4 text-xs text-slate-500 italic">Belum ada material BOM untuk model ini.</div>`;

    card.innerHTML = `
      <div class="px-4 py-3 bg-gradient-to-r from-slate-900 via-slate-900 to-indigo-950/40 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
        <div class="flex items-center gap-2.5">
          <span class="w-2.5 h-2.5 rounded-full bg-cyan-400 shrink-0"></span>
          <h4 class="text-sm sm:text-base font-extrabold text-white tracking-tight">Model ${escapeHtml(grp.modelName)}</h4>
          ${grp.line ? `<span class="text-[11px] text-slate-400">· ${escapeHtml(grp.line)}</span>` : ""}
        </div>
        <span class="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
          ${grp.items.length} Material
        </span>
      </div>
      <div class="divide-y divide-slate-800/70">
        ${rowsHtml}
      </div>
    `;
    container.appendChild(card);
  });

  bindBomActionHandlers(container);
}

function renderMoList() {
  const tbody = document.getElementById("mo-tbody");
  const filterDate = document.getElementById("mo-filter-date").value;
  tbody.innerHTML = "";

  const rows = filterDate ? state.moList.filter((m) => m.date === filterDate) : state.moList;
  rows.forEach((m) => {
    const ratio = Math.max(1, Number(m.usagePerUnit || 1));
    const addedQty = Number(m.qty || 0);
    const moInputQty = m.moInputQty !== undefined && m.moInputQty !== null ? Number(m.moInputQty) : addedQty;
    const ratioNote = ratio > 1 ? ` <span class="text-[10px] text-amber-300 font-mono">(${moInputQty}×${ratio})</span>` : "";

    const tr = document.createElement("tr");
    tr.className = "hover:bg-slate-800/40 transition";
    tr.innerHTML = `
      <td class="py-2.5 px-3 font-mono text-xs whitespace-nowrap">${escapeHtml(m.date)}</td>
      <td class="py-2.5 px-3 font-mono text-sky-300 font-bold whitespace-nowrap">${escapeHtml(m.moNumber)}</td>
      <td class="py-2.5 px-3 font-semibold text-white whitespace-nowrap">${escapeHtml(m.modelName)}</td>
      <td class="py-2.5 px-3 font-mono text-indigo-300 whitespace-nowrap">${escapeHtml(m.materialCode)}</td>
      <td class="py-2.5 px-3 text-slate-200">${escapeHtml(m.materialName)}</td>
      <td class="py-2.5 px-3 font-mono font-bold text-emerald-400 tabular-nums whitespace-nowrap">+${addedQty} pcs${ratioNote}</td>
      <td class="py-2.5 px-3 text-slate-400 text-xs">${escapeHtml(m.note || "-")}</td>
      <td class="py-2.5 px-3 whitespace-nowrap">
        <button type="button" data-del-mo="${m.id}" class="text-xs px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 font-semibold transition">
          Hapus
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll("[data-del-mo]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-mo");
      const target = state.moList.find((item) => item.id === id);
      if (!target) return;
      const addedQty = Number(target.qty || 0);
      const ok = await openThemedConfirm({
        title: `Hapus MO ${target.moNumber}?`,
        message: `Material [${target.materialCode}] ${target.materialName} (+${addedQty} pcs) akan dihapus dan stok material akan dikurangi kembali ${addedQty} pcs.`
      });
      if (!ok) return;

      const linkedBom = state.bomMaterials.find(
        (b) => (target.bomId && b.id === target.bomId) || (b.modelId === target.modelId && b.code === target.materialCode)
      );
      if (linkedBom) {
        linkedBom.stock = Math.max(0, Number(linkedBom.stock || 0) - addedQty);
        await persistDoc("piptrack_bom_materials", linkedBom);
      }

      state.moList = state.moList.filter((item) => item.id !== id);
      await deleteDocCloud("piptrack_mo_list", id);
      renderAll();
      showActionToast(`MO ${target.moNumber} dihapus & stok dikembalikan -${addedQty} pcs`, "info");
    });
  });
}

function renderHistory() {
  const tbody = document.getElementById("history-tbody");
  const query = (document.getElementById("history-search").value || "").toLowerCase().trim();
  tbody.innerHTML = "";

  const filtered = state.logs.filter((l) => {
    if (!query) return true;
    const dedText = (l.deductions || []).map((d) => `${d.code} ${d.name}`).join(" ").toLowerCase();
    return (
      (l.modelName || "").toLowerCase().includes(query) ||
      (l.date || "").toLowerCase().includes(query) ||
      dedText.includes(query)
    );
  });

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="py-6 px-4 text-center text-xs text-slate-500">Belum ada riwayat transaksi produksi.</td></tr>`;
    return;
  }

  filtered.forEach((l) => {
    const effectiveProd =
      l.manualOverride !== null && l.manualOverride !== undefined
        ? Number(l.manualOverride)
        : Number(l.production || 0);

    const dedSummary = (l.deductions || []).length
      ? l.deductions
          .map((d) => `<span class="inline-block mr-1.5 mb-1 px-2 py-0.5 rounded bg-slate-800 text-[11px] font-mono text-amber-300">${escapeHtml(d.code)}: -${d.usedQty} (${d.ratio}x)</span>`)
          .join("")
      : `<span class="text-xs text-slate-500">—</span>`;

    const tr = document.createElement("tr");
    tr.className = "hover:bg-slate-800/40 transition";
    tr.innerHTML = `
      <td class="py-2.5 px-3 whitespace-nowrap">
        <button type="button" data-del-log="${escapeHtml(l.id)}"
          class="text-xs px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 active:bg-rose-500/35 text-rose-300 border border-rose-500/35 font-bold transition">
          Hapus
        </button>
      </td>
      <td class="py-2.5 px-3 whitespace-nowrap font-mono text-xs">${escapeHtml(l.date)}</td>
      <td class="py-2.5 px-3 font-semibold text-white whitespace-nowrap">${escapeHtml(l.modelName)}</td>
      <td class="py-2.5 px-3 whitespace-nowrap text-cyan-300 font-semibold">#${l.cycle || 1}</td>
      <td class="py-2.5 px-3 font-mono tabular-nums">${l.prevStock}</td>
      <td class="py-2.5 px-3 font-mono tabular-nums">${l.todayStock}</td>
      <td class="py-2.5 px-3 font-mono tabular-nums">${l.shipped}</td>
      <td class="py-2.5 px-3 font-mono tabular-nums">${l.damaged}</td>
      <td class="py-2.5 px-3 font-bold text-emerald-400 font-mono tabular-nums">+${effectiveProd}</td>
      <td class="py-2.5 px-3">${dedSummary}</td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll("[data-del-log]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const logId = btn.getAttribute("data-del-log");
      const target = state.logs.find((item) => item.id === logId);
      if (!target) return;

      const effectiveProd =
        target.manualOverride !== null && target.manualOverride !== undefined
          ? Number(target.manualOverride)
          : Number(target.production || 0);

      const dedInfo = (target.deductions || []).length
        ? target.deductions.map((d) => `${d.code} (+${Number(d.usedQty || 0)} pcs)`).join(", ")
        : "tidak ada pemotongan BOM";

      const ok = await openThemedConfirm({
        badge: "Konfirmasi Hapus Transaksi",
        title: `Hapus Transaksi ${target.modelName} (${target.date})?`,
        message: `Hasil produksi (+${effectiveProd} unit) akan dihapus. Stok barang jadi model akan dikembalikan ke ${Number(target.prevStock || 0)} unit dan stok material BOM (${dedInfo}) akan dikembalikan seperti semula.`
      });
      if (!ok) return;

      // 1. Kembalikan seluruh stok material BOM yang terpotong pada transaksi ini
      if (Array.isArray(target.deductions)) {
        for (const d of target.deductions) {
          const bomItem = state.bomMaterials.find(
            (b) => (d.bomId && b.id === d.bomId) || (b.modelId === target.modelId && b.code === d.code)
          );
          if (bomItem) {
            bomItem.stock = Number(bomItem.stock || 0) + Number(d.usedQty || 0);
            await persistDoc("piptrack_bom_materials", bomItem);
          }
        }
      }

      // 2. Hapus transaksi dari daftar log
      state.logs = state.logs.filter((item) => item.id !== logId);
      await deleteDocCloud("piptrack_logs", logId);

      // 3. Kembalikan stok barang jadi model ke posisi sebelum transaksi ini
      const model = state.models.find((m) => m.id === target.modelId || m.name === target.modelName);
      if (model) {
        const remainingModelLogs = state.logs.filter(
          (l) => l.modelId === model.id && Number(l.cycle || 1) === Number(model.cycle || 1)
        );
        if (remainingModelLogs.length > 0) {
          model.currentStock = Number(remainingModelLogs[0].todayStock ?? target.prevStock ?? 0);
        } else {
          model.currentStock = Number(target.prevStock || 0);
        }
        await persistDoc("piptrack_models", model);
      }

      renderAll();
      showActionToast(`Transaksi ${target.modelName} dihapus & seluruh stok dikembalikan seperti semula!`);
    });
  });
}

function formatCompactReportTimestamp(dateStr) {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const parts = String(dateStr || todayISO()).split("-");
  const formattedDate = parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : (dateStr || todayISO());
  return `${formattedDate} ${hh}:${mm}:${ss}`;
}

const REPORT_TITLE_ID_KEY = "piptrack_report_title_id";
const REPORT_TITLE_ZH_KEY = "piptrack_report_title_zh";
const MANUAL_BELUM_JADI_KEY = "piptrack_manual_belum_jadi_v1";

function getReportTitles() {
  const savedId = localStorage.getItem(REPORT_TITLE_ID_KEY);
  const savedZh = localStorage.getItem(REPORT_TITLE_ZH_KEY);
  return {
    titleId: savedId !== null && savedId.trim() !== "" ? savedId.trim() : "LAPORAN PRODUKSI HARIAN",
    titleZh: savedZh !== null ? savedZh.trim() : "每日生产报告"
  };
}

function getManualBelumJadiMap() {
  try {
    const raw = localStorage.getItem(MANUAL_BELUM_JADI_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (_) {
    return {};
  }
}

function setManualBelumJadiValue(dateVal, modelKey, val) {
  const map = getManualBelumJadiMap();
  const compositeKey = `${dateVal}__${modelKey}`;
  if (val === "" || val === null || val === undefined || Number.isNaN(Number(val))) {
    delete map[compositeKey];
  } else {
    map[compositeKey] = Math.max(0, Number(val));
  }
  localStorage.setItem(MANUAL_BELUM_JADI_KEY, JSON.stringify(map));
}

function clearManualBelumJadiForDate(dateVal) {
  const map = getManualBelumJadiMap();
  Object.keys(map).forEach((k) => {
    if (k.startsWith(`${dateVal}__`)) delete map[k];
  });
  localStorage.setItem(MANUAL_BELUM_JADI_KEY, JSON.stringify(map));
}

function renderReport() {
  const dateVal = document.getElementById("report-date").value || todayISO();
  const overrideSelect = document.getElementById("override-log-select");
  const dayLogs = state.logs.filter((l) => l.date === dateVal);

  const titles = getReportTitles();
  const titleIdInput = document.getElementById("report-custom-title-id");
  const titleZhInput = document.getElementById("report-custom-title-zh");
  if (titleIdInput && document.activeElement !== titleIdInput) {
    titleIdInput.value = titles.titleId;
  }
  if (titleZhInput && document.activeElement !== titleZhInput) {
    titleZhInput.value = titles.titleZh;
  }

  const prevOverrideId = overrideSelect.value;
  overrideSelect.innerHTML = "";
  dayLogs.forEach((l) => {
    const opt = document.createElement("option");
    opt.value = l.id;
    opt.textContent = `${l.modelName} (Auto: ${l.production})`;
    overrideSelect.appendChild(opt);
  });
  if (prevOverrideId && dayLogs.some((l) => l.id === prevOverrideId)) {
    overrideSelect.value = prevOverrideId;
  }

  const selectedId = overrideSelect.value;
  const selectedLog = dayLogs.find((l) => l.id === selectedId);
  document.getElementById("override-value-input").value =
    selectedLog && selectedLog.manualOverride !== null && selectedLog.manualOverride !== undefined
      ? selectedLog.manualOverride
      : "";

  const seenMoModel = new Map();
  state.moList.forEach((m) => {
    const key = `${String(m.moNumber || m.id)}__${String(m.modelId || m.modelName)}`;
    const units = getMoProductTargetUnits(m);
    if (!seenMoModel.has(key) || units > seenMoModel.get(key).units) {
      seenMoModel.set(key, { modelId: m.modelId, modelName: m.modelName, units });
    }
  });
  const moTargetByModel = new Map();
  seenMoModel.forEach((entry) => {
    const mKey = entry.modelId || entry.modelName;
    moTargetByModel.set(mKey, (moTargetByModel.get(mKey) || 0) + entry.units);
  });

  const allProdByModel = new Map();
  state.logs.forEach((l) => {
    const val = Math.max(
      0,
      l.manualOverride !== null && l.manualOverride !== undefined
        ? Number(l.manualOverride)
        : Number(l.production || 0)
    );
    const mKey = l.modelId || l.modelName;
    allProdByModel.set(mKey, (allProdByModel.get(mKey) || 0) + val);
  });

  const modelOrder = [];
  const seenModelKeys = new Set();
  state.models.forEach((m) => {
    if (!seenModelKeys.has(m.id)) {
      seenModelKeys.add(m.id);
      modelOrder.push({ key: m.id, name: m.name, stock: Number(m.currentStock || 0) });
    }
  });
  dayLogs.forEach((l) => {
    const k = l.modelId || l.modelName;
    if (!seenModelKeys.has(k)) {
      seenModelKeys.add(k);
      modelOrder.push({ key: k, name: l.modelName, stock: Number(l.todayStock || 0) });
    }
  });

  const manualBelumMap = getManualBelumJadiMap();

  const lines = [titles.titleId];
  if (titles.titleZh) lines.push(titles.titleZh);
  lines.push("------------------------------");

  const reportBlocks = modelOrder.map((mInfo) => {
    const mLogs = dayLogs.filter((l) => (l.modelId || l.modelName) === mInfo.key || l.modelName === mInfo.name);
    const prodToday = mLogs.reduce((sum, l) => {
      const v = l.manualOverride !== null && l.manualOverride !== undefined ? Number(l.manualOverride) : Number(l.production || 0);
      return sum + v;
    }, 0);
    const produkJadi = mLogs.length ? Number(mLogs[0].todayStock ?? mInfo.stock ?? 0) : Number(mInfo.stock || 0);
    const produkRusak = mLogs.reduce((sum, l) => sum + Number(l.damaged || 0), 0);
    const produkDikirim = mLogs.reduce((sum, l) => sum + Number(l.shipped || 0), 0);
    const targetMo = moTargetByModel.get(mInfo.key) || moTargetByModel.get(mInfo.name) || 0;
    const totalDone = allProdByModel.get(mInfo.key) || allProdByModel.get(mInfo.name) || 0;
    const autoBelumJadi = targetMo > 0 ? Math.max(0, targetMo - totalDone) : 0;

    const compositeKey = `${dateVal}__${mInfo.key}`;
    const hasManualBelum = Object.prototype.hasOwnProperty.call(manualBelumMap, compositeKey);
    const belumJadi = hasManualBelum ? Number(manualBelumMap[compositeKey]) : autoBelumJadi;

    lines.push(`[${mInfo.name}]`);
    lines.push(`Produksi (今日产量): ${prodToday}`);
    lines.push(`Produk Jadi (成品数量): ${produkJadi}`);
    lines.push(`Belum Jadi (未完成的产品): ${belumJadi}`);
    lines.push(`Produk Rusak (损坏的产品): ${produkRusak}`);
    lines.push(`Produk Dikirim (产品今天发货): ${produkDikirim}`);
    lines.push("------------------------------");

    return {
      modelKey: mInfo.key,
      modelName: mInfo.name,
      prodToday,
      produkJadi,
      belumJadi,
      autoBelumJadi,
      hasManualBelum,
      produkRusak,
      produkDikirim
    };
  });

  if (!modelOrder.length) {
    lines.push("Belum ada data model.");
    lines.push("------------------------------");
  }

  const timestampStr = formatCompactReportTimestamp(dateVal);
  lines.push(timestampStr);
  document.getElementById("report-output").value = lines.join("\n");

  const manualListEl = document.getElementById("manual-belum-jadi-list");
  if (manualListEl) {
    if (!reportBlocks.length) {
      manualListEl.innerHTML = `<p class="text-xs text-slate-500 col-span-full">Belum ada model terdaftar.</p>`;
    } else {
      manualListEl.innerHTML = reportBlocks
        .map(
          (b) => `
          <div class="p-2.5 rounded-xl bg-slate-900 border ${b.hasManualBelum ? "border-amber-400/60" : "border-slate-800"} flex items-center justify-between gap-2">
            <div class="min-w-0">
              <p class="text-xs font-bold text-white truncate">${escapeHtml(b.modelName)}</p>
              <p class="text-[10px] text-slate-400">Auto MO: <span class="font-mono text-cyan-300">${b.autoBelumJadi}</span> ${b.hasManualBelum ? '<span class="text-amber-300 font-semibold">(Manual)</span>' : ""}</p>
            </div>
            <input type="number" min="0" data-manual-belum-key="${escapeHtml(b.modelKey)}"
              value="${b.hasManualBelum ? b.belumJadi : ""}"
              placeholder="${b.autoBelumJadi}"
              class="w-20 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono font-bold text-amber-200 text-right focus:outline-none focus:border-amber-400" />
          </div>`
        )
        .join("");

      manualListEl.querySelectorAll("[data-manual-belum-key]").forEach((inp) => {
        inp.addEventListener("input", () => {
          const mKey = inp.getAttribute("data-manual-belum-key");
          setManualBelumJadiValue(dateVal, mKey, inp.value);
          renderReport();
        });
      });
    }
  }

  window.__latestReportImageData = {
    titleId: titles.titleId,
    titleZh: titles.titleZh,
    blocks: reportBlocks,
    timestampStr,
    dateVal
  };

  renderReportImagePreview();
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function buildReportCanvas(data) {
  const blocks = (data && data.blocks && data.blocks.length)
    ? data.blocks
    : [{ modelName: "BELUM ADA MODEL", prodToday: 0, produkJadi: 0, belumJadi: 0, produkRusak: 0, produkDikirim: 0 }];
  const timestampStr = (data && data.timestampStr) || formatCompactReportTimestamp(todayISO());
  const titleId = (data && data.titleId) || "LAPORAN PRODUKSI HARIAN";
  const titleZh = data && data.titleZh !== undefined ? data.titleZh : "每日生产报告";

  const dpr = 2;
  const width = 960;
  const padX = 28;
  const cardW = width - padX * 2;
  const colW = cardW / 5;

  const topHeaderH = titleZh ? 148 : 118;
  const modelHeaderH = 48;
  const colLabelH = 60;
  const colValueH = 56;
  const cardH = modelHeaderH + colLabelH + colValueH;
  const cardGap = 22;
  const footerH = 54;
  const bottomPad = 26;

  const height = topHeaderH + blocks.length * (cardH + cardGap) + footerH + bottomPad;

  const canvas = document.createElement("canvas");
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);

  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, "#060b16");
  bgGrad.addColorStop(0.5, "#0a1224");
  bgGrad.addColorStop(1, "#060b16");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  const glow1 = ctx.createRadialGradient(140, 80, 10, 140, 80, 280);
  glow1.addColorStop(0, "rgba(6, 182, 212, 0.16)");
  glow1.addColorStop(1, "rgba(6, 182, 212, 0)");
  ctx.fillStyle = glow1;
  ctx.fillRect(0, 0, width, 340);

  const glow2 = ctx.createRadialGradient(width - 140, height - 100, 10, width - 140, height - 100, 280);
  glow2.addColorStop(0, "rgba(16, 185, 129, 0.14)");
  glow2.addColorStop(1, "rgba(16, 185, 129, 0)");
  ctx.fillStyle = glow2;
  ctx.fillRect(0, height - 340, width, 340);

  drawRoundedRect(ctx, padX, 20, cardW, topHeaderH - 36, 20);
  ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
  ctx.fill();
  ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const accentGrad = ctx.createLinearGradient(padX + 24, 0, width - padX - 24, 0);
  accentGrad.addColorStop(0, "#2563eb");
  accentGrad.addColorStop(0.5, "#06b6d4");
  accentGrad.addColorStop(1, "#10b981");
  drawRoundedRect(ctx, width / 2 - 90, 32, 180, 5, 3);
  ctx.fillStyle = accentGrad;
  ctx.fill();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 30px Inter, Arial, sans-serif";
  ctx.fillText(titleId.toUpperCase(), width / 2, titleZh ? 68 : 76);

  if (titleZh) {
    ctx.fillStyle = "#67e8f9";
    ctx.font = "600 24px 'Microsoft YaHei', 'PingFang SC', Inter, sans-serif";
    ctx.fillText(titleZh, width / 2, 106);
  }

  const cols = [
    { id: "Produksi", zh: "今日产量", color: "#34d399" },
    { id: "Produk Jadi", zh: "成品数量", color: "#38bdf8" },
    { id: "Belum Jadi", zh: "未完成的产品", color: "#fbbf24" },
    { id: "Produk Rusak", zh: "损坏的产品", color: "#fb7185" },
    { id: "Produk Dikirim", zh: "产品今天发货", color: "#a78bfa" }
  ];

  let curY = topHeaderH;

  blocks.forEach((b) => {
    ctx.save();
    drawRoundedRect(ctx, padX, curY, cardW, cardH, 18);
    ctx.fillStyle = "#0f172a";
    ctx.fill();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.clip();

    const bannerGrad = ctx.createLinearGradient(padX, curY, padX + cardW, curY);
    bannerGrad.addColorStop(0, "#f59e0b");
    bannerGrad.addColorStop(0.55, "#ea580c");
    bannerGrad.addColorStop(1, "#0284c7");
    ctx.fillStyle = bannerGrad;
    ctx.fillRect(padX, curY, cardW, modelHeaderH);

    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.font = "800 23px Inter, Arial, sans-serif";
    ctx.fillText(String(b.modelName || ""), width / 2, curY + modelHeaderH / 2 + 1);

    const labelY = curY + modelHeaderH;
    const valY = labelY + colLabelH;

    ctx.fillStyle = "#131c31";
    ctx.fillRect(padX, labelY, cardW, colLabelH);

    ctx.fillStyle = "#0b1120";
    ctx.fillRect(padX, valY, cardW, colValueH);

    const vals = [
      b.prodToday,
      b.produkJadi,
      b.belumJadi,
      b.produkRusak,
      b.produkDikirim
    ];

    for (let c = 0; c < 5; c++) {
      const cx = padX + c * colW;
      const centerX = cx + colW / 2;

      if (c > 0) {
        ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx, labelY);
        ctx.lineTo(cx, valY + colValueH);
        ctx.stroke();
      }

      ctx.fillStyle = "#e2e8f0";
      ctx.font = "700 16.5px Inter, Arial, sans-serif";
      ctx.fillText(cols[c].id, centerX, labelY + 21);

      ctx.fillStyle = "#94a3b8";
      ctx.font = "500 14.5px 'Microsoft YaHei', 'PingFang SC', Inter, sans-serif";
      ctx.fillText(`(${cols[c].zh})`, centerX, labelY + 43);

      ctx.fillStyle = cols[c].color;
      ctx.font = "800 24px 'JetBrains Mono', Inter, Arial, sans-serif";
      ctx.fillText(String(vals[c] ?? 0), centerX, valY + colValueH / 2 + 1);
    }

    ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, valY);
    ctx.lineTo(padX + cardW, valY);
    ctx.stroke();

    ctx.restore();
    curY += cardH + cardGap;
  });

  drawRoundedRect(ctx, padX, curY, cardW, footerH, 16);
  ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
  ctx.fill();
  ctx.strokeStyle = "rgba(34, 211, 238, 0.3)";
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.fillStyle = "#cbd5e1";
  ctx.textAlign = "center";
  ctx.font = "600 19px 'JetBrains Mono', Inter, Arial, sans-serif";
  ctx.fillText(`PipTrack · ${timestampStr}`, width / 2, curY + footerH / 2 + 1);

  return canvas;
}

function renderReportImagePreview() {
  const imgEl = document.getElementById("report-image-preview");
  if (!imgEl || !window.__latestReportImageData) return;
  const canvas = buildReportCanvas(window.__latestReportImageData);
  imgEl.src = canvas.toDataURL("image/png");
}

async function downloadReportAsImage(format = "jpg") {
  const data = window.__latestReportImageData;
  if (!data) return;
  const canvas = buildReportCanvas(data);
  const isPng = format === "png";
  const mime = isPng ? "image/png" : "image/jpeg";
  const ext = isPng ? "png" : "jpg";
  const slugTitle = String(data.titleId || "Laporan_Produksi")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "Laporan_Produksi";
  const fileName = `${slugTitle}_${data.dateVal || todayISO()}.${ext}`;

  await new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          resolve();
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        showActionToast(`Gambar laporan (${ext.toUpperCase()}) berhasil diunduh ke Galeri!`);
        resolve();
      },
      mime,
      0.96
    );
  });
}

function renderAll() {
  enforceImmutableOwnerRole();
  renderKpi();
  renderModels();
  renderBomMaterials();
  renderMoList();
  renderHistory();
  renderReport();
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
    "Produksi",
    "RincianMaterialTerpakai"
  ];
  const rows = state.logs.map((l) => [
    l.date,
    l.modelName,
    l.cycle || 1,
    l.prevStock,
    l.todayStock,
    l.shipped,
    l.damaged,
    l.manualOverride ?? l.production,
    (l.deductions || []).map((d) => `${d.code}:${d.name}(-${d.usedQty})`).join("; ")
  ]);

  const csvContent =
    [headers, ...rows]
      .map((r) => r.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(","))
      .join("\n");

  const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `PipTrack_BOM_MO_${todayISO()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function checkBackgroundReleaseOnce() {
  if (localStorage.getItem(RELEASE_NOTES_ID)) return;
  const modal = document.getElementById("changelog-modal");
  const titleEl = document.getElementById("changelog-title");
  const listEl = document.getElementById("changelog-list");
  if (!modal || !titleEl || !listEl) return;

  titleEl.textContent = `PipTrack Berhasil Diperbarui ke v${APP_VERSION}`;
  listEl.innerHTML = `
    <p class="font-semibold text-cyan-300">Perbaikan Utama v${APP_VERSION}:</p>
    <ul class="list-disc pl-4 space-y-1.5 text-slate-200">
      <li><strong>Hapus Transaksi & Pemulihan Stok Otomatis:</strong> Kini setiap baris pada <em>Riwayat Transaksi</em> memiliki tombol <strong>Hapus</strong> di kolom paling kiri yang otomatis mengembalikan stok barang jadi maupun seluruh stok material BOM seperti semula.</li>
      <li><strong>Login Stabil & Cepat:</strong> Masuk dengan email maupun username langsung terhubung ke sesi Anda.</li>
    </ul>
  `;
  modal.classList.remove("hidden");
  localStorage.setItem(RELEASE_NOTES_ID, "1");
}

function normalizeMaterialCode(rawCode) {
  let c = String(rawCode || "").replace(/\s+/g, "").replace(/\.+/g, ".").replace(/^\.|\.$/g, "").toUpperCase();
  c = c.replace(/(200)801$/, "$1B01");
  return c;
}

function isValidMaterialCode(code) {
  const c = String(code || "").trim().toUpperCase();
  if (!c || c.length < 8) return false;
  if (/^(?:MATERIAL|KODE|NAMA|SPEC|SPESIFIKASI|SATUAN|WARNA|BATCH|PMSK|HIRON)/i.test(c)) return false;
  const digitCount = (c.match(/\d/g) || []).length;
  return digitCount >= 6;
}

function extractMaterialCodeOnly(rawText) {
  const cleanText = String(rawText || "").replace(/\r/g, "");
  const yclMatch = cleanText.match(/YCL\.?\s*\d+\.?\s*[0-9A-Z]{8,25}/i);
  if (yclMatch) {
    const candidateCode = normalizeMaterialCode(yclMatch[0]);
    if (isValidMaterialCode(candidateCode)) return candidateCode;
  }
  const codeLineMatch = cleanText.match(/(?:Kode\s*Material|物料编码)[.:：\s]*([A-Z0-9.\s-]{8,40})/i);
  if (codeLineMatch && codeLineMatch[1]) {
    const candidateCode = normalizeMaterialCode(codeLineMatch[1].split("\n")[0]);
    if (isValidMaterialCode(candidateCode)) return candidateCode;
  }
  return "";
}

function buildRotatedCanvas(img, angleDeg = 0, maxSide = 1600, mode = "gray") {
  const rawW = img.width || 1;
  const rawH = img.height || 1;
  const scale = Math.min(1, maxSide / Math.max(rawW, rawH));
  const w = Math.max(1, Math.round(rawW * scale));
  const h = Math.max(1, Math.round(rawH * scale));

  const rad = (angleDeg * Math.PI) / 180;
  const isRightAngle = angleDeg === 90 || angleDeg === 270;
  const canvas = document.createElement("canvas");
  canvas.width = isRightAngle ? h : w;
  canvas.height = isRightAngle ? w : h;

  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(rad);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  if (mode === "none") return canvas;

  try {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = imgData.data;
    const totalPixels = canvas.width * canvas.height;
    const grayBuf = new Uint8Array(totalPixels);
    let sum = 0;

    for (let p = 0, i = 0; p < totalPixels; p++, i += 4) {
      const g = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      grayBuf[p] = g;
      sum += g;
    }

    const meanLuma = sum / Math.max(1, totalPixels);

    if (mode === "binary") {
      const thresh = Math.max(85, Math.min(195, meanLuma * 0.92));
      for (let p = 0, i = 0; p < totalPixels; p++, i += 4) {
        const v = grayBuf[p] < thresh ? 0 : 255;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    } else {
      const contrast = 1.25;
      const intercept = 128 * (1 - contrast);
      for (let p = 0, i = 0; p < totalPixels; p++, i += 4) {
        const v = Math.min(255, Math.max(0, grayBuf[p] * contrast + intercept));
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  } catch (_) {}

  return canvas;
}

async function runOcrWithTimeout(canvas, timeoutMs = 9500, onProgress = null) {
  if (!window.Tesseract) return "";
  const ocrPromise = window.Tesseract
    .recognize(canvas, "eng", {
      logger: (m) => {
        if (onProgress && m && m.status === "recognizing text" && typeof m.progress === "number") {
          onProgress(Math.round(m.progress * 100));
        }
      }
    })
    .then((r) => (r && r.data && r.data.text) || "")
    .catch(() => "");
  const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve(""), timeoutMs));
  return Promise.race([ocrPromise, timeoutPromise]);
}

async function handleMaterialCardImage(file) {
  if (!file) return;
  const statusEl = document.getElementById("card-reader-status");
  if (statusEl) {
    statusEl.classList.remove("hidden");
    statusEl.textContent = "Membaca kode material dari foto...";
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = objectUrl;
    });

    const rawCanvas = buildRotatedCanvas(img, 0, 1600, "none");

    let qrText = "";
    if (window.jsQR) {
      const ctx = rawCanvas.getContext("2d");
      const imgData = ctx.getImageData(0, 0, rawCanvas.width, rawCanvas.height);
      const qr = window.jsQR(imgData.data, imgData.width, imgData.height);
      if (qr && qr.data) qrText = qr.data;
    }

    let foundCode = extractMaterialCodeOnly(qrText);
    const isPortrait = img.height > img.width;
    const anglesToTry = isPortrait ? [90, 270, 0, 180] : [0, 180, 90, 270];

    if (!foundCode && window.Tesseract) {
      for (let idx = 0; idx < anglesToTry.length; idx++) {
        const angle = anglesToTry[idx];
        if (statusEl) {
          statusEl.textContent = `Mencari kode material (orientasi ${angle}°)...`;
        }

        const grayCanvas = buildRotatedCanvas(img, angle, 1600, "gray");
        const ocrGray = await runOcrWithTimeout(grayCanvas, 9500, (pct) => {
          if (statusEl && idx === 0) {
            statusEl.textContent = `Mencari kode material (${angle}°)... ${pct}%`;
          }
        });
        foundCode = extractMaterialCodeOnly([ocrGray, qrText].filter(Boolean).join("\n"));
        if (foundCode) break;

        const binCanvas = buildRotatedCanvas(img, angle, 1600, "binary");
        const ocrBin = await runOcrWithTimeout(binCanvas, 9500);
        foundCode = extractMaterialCodeOnly([ocrBin, ocrGray, qrText].filter(Boolean).join("\n"));
        if (foundCode) break;
      }
    }

    URL.revokeObjectURL(objectUrl);

    if (foundCode) {
      document.getElementById("bom-mat-code").value = foundCode;
    }

    if (statusEl) {
      statusEl.textContent = foundCode
        ? `Selesai — Kode Material: ${foundCode}. Silakan isi Nama Material & Spec.`
        : "Kode material belum terbaca—silakan foto ulang lebih dekat pada kode atau ketik manual.";
    }
  } catch (err) {
    console.warn("Code reader error:", err);
    if (statusEl) {
      statusEl.textContent = "Pembacaan terlewati—silakan isi kode material secara manual.";
    }
  }
}

let actionToastTimer = null;
function hideActionToast() {
  const toast = document.getElementById("action-success-toast");
  const card = document.getElementById("action-toast-card");
  if (!toast) return;
  if (card) {
    card.classList.remove("animate-pop-in");
    card.classList.add("animate-pop-out");
  }
  setTimeout(() => {
    toast.classList.add("hidden");
    if (card) {
      card.classList.remove("animate-pop-out");
      card.classList.add("animate-pop-in");
    }
  }, 200);
}

function showActionToast(message, tone = "success") {
  const toast = document.getElementById("action-success-toast");
  const card = document.getElementById("action-toast-card");
  const ring = document.getElementById("action-toast-ring");
  const iconEl = document.getElementById("action-success-toast-icon");
  const titleEl = document.getElementById("action-toast-title");
  const textEl = document.getElementById("action-success-toast-text");
  if (!toast || !textEl) return;

  textEl.textContent = message;

  if (tone === "warning") {
    if (card) card.className = "w-full max-w-xs bg-gradient-to-b from-slate-900 to-[#080d18] border border-amber-400/55 rounded-3xl p-6 shadow-2xl shadow-amber-950/50 text-center space-y-4 animate-pop-in";
    if (ring) ring.className = "absolute inset-0 rounded-2xl bg-amber-400/20 animate-ring-pulse";
    if (titleEl) titleEl.textContent = "Perhatian!";
    if (iconEl) {
      iconEl.className = "relative w-14 h-14 rounded-2xl bg-gradient-to-br from-amber-500 to-orange-500 flex items-center justify-center text-white shadow-lg shadow-amber-500/30 border border-amber-300/30";
      iconEl.innerHTML = `<svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/></svg>`;
    }
  } else if (tone === "info") {
    if (card) card.className = "w-full max-w-xs bg-gradient-to-b from-slate-900 to-[#080d18] border border-cyan-400/55 rounded-3xl p-6 shadow-2xl shadow-cyan-950/60 text-center space-y-4 animate-pop-in";
    if (ring) ring.className = "absolute inset-0 rounded-2xl bg-cyan-400/20 animate-ring-pulse";
    if (titleEl) titleEl.textContent = "Informasi";
    if (iconEl) {
      iconEl.className = "relative w-14 h-14 rounded-2xl bg-gradient-to-br from-blue-600 to-cyan-500 flex items-center justify-center text-white shadow-lg shadow-cyan-500/30 border border-cyan-300/30";
      iconEl.innerHTML = `<svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M13 16h-1v-4h-1m1-4h.01M12 2a10 10 0 100 20 10 10 0 000-20z"/></svg>`;
    }
  } else {
    if (card) card.className = "w-full max-w-xs bg-gradient-to-b from-slate-900 to-[#080d18] border border-cyan-500/50 rounded-3xl p-6 shadow-2xl shadow-cyan-950/60 text-center space-y-4 animate-pop-in";
    if (ring) ring.className = "absolute inset-0 rounded-2xl bg-cyan-400/25 animate-ring-pulse";
    if (titleEl) titleEl.textContent = "Berhasil!";
    if (iconEl) {
      iconEl.className = "relative w-14 h-14 rounded-2xl bg-gradient-to-br from-blue-600 via-cyan-500 to-emerald-500 flex items-center justify-center text-white shadow-lg shadow-cyan-500/30 border border-cyan-300/30";
      iconEl.innerHTML = `<svg class="w-8 h-8" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path class="animate-check-draw" stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>`;
    }
  }

  if (card) {
    card.classList.remove("animate-pop-in", "animate-pop-out");
    void card.offsetWidth;
    card.classList.add("animate-pop-in");
  }

  toast.classList.remove("hidden");

  if (actionToastTimer) clearTimeout(actionToastTimer);
  actionToastTimer = setTimeout(() => {
    hideActionToast();
  }, 2600);
}

function escapeHtml(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function isDrawerOpen() {
  const drawer = document.getElementById("left-drawer");
  return drawer ? drawer.classList.contains("translate-x-0") : false;
}

function openDrawer() {
  const drawer = document.getElementById("left-drawer");
  const backdrop = document.getElementById("sidebar-backdrop");
  if (!drawer || !backdrop) return;
  drawer.classList.remove("-translate-x-full");
  drawer.classList.add("translate-x-0");
  backdrop.classList.remove("hidden");
}

function closeDrawer() {
  const drawer = document.getElementById("left-drawer");
  const backdrop = document.getElementById("sidebar-backdrop");
  if (!drawer || !backdrop) return;
  drawer.classList.remove("translate-x-0");
  drawer.classList.add("-translate-x-full");
  backdrop.classList.add("hidden");
}

function setupSwipeNavigation() {
  let touchStartX = 0;
  let touchStartY = 0;
  let ignoreSwipe = false;

  document.addEventListener("touchstart", (e) => {
    if (!e.touches || e.touches.length !== 1) return;
    if (window.innerWidth >= 1024) return;

    const mainScreen = document.getElementById("main-screen");
    if (!mainScreen || mainScreen.classList.contains("hidden")) {
      ignoreSwipe = true;
      return;
    }

    const openModal = document.querySelector("#changelog-modal:not(.hidden), #updating-exit-modal:not(.hidden), #edit-model-modal:not(.hidden), #edit-bom-modal:not(.hidden)");
    if (openModal) {
      ignoreSwipe = true;
      return;
    }

    const target = e.target;
    if (target && target.closest(".overflow-x-auto, input, textarea, select")) {
      ignoreSwipe = true;
      return;
    }

    ignoreSwipe = false;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  }, { passive: true });

  document.addEventListener("touchend", (e) => {
    if (ignoreSwipe || !e.changedTouches || e.changedTouches.length !== 1) return;
    if (window.innerWidth >= 1024) return;

    const deltaX = e.changedTouches[0].clientX - touchStartX;
    const deltaY = e.changedTouches[0].clientY - touchStartY;

    if (Math.abs(deltaX) > 65 && Math.abs(deltaX) > Math.abs(deltaY) * 1.5) {
      if (deltaX > 0 && !isDrawerOpen()) {
        openDrawer();
      } else if (deltaX < 0 && isDrawerOpen()) {
        closeDrawer();
      }
    }
  }, { passive: true });
}

function switchTab(tabName) {
  enforceImmutableOwnerRole();
  document.querySelectorAll(".nav-drawer-btn").forEach((b) => {
    const active = b.dataset.tab === tabName;
    b.className = active
      ? "nav-drawer-btn w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-gradient-to-r from-blue-600/25 to-cyan-600/20 text-cyan-300 border border-cyan-500/35 transition"
      : "nav-drawer-btn w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold text-slate-400 hover:text-white hover:bg-slate-800/60 border border-transparent transition";
  });

  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
  const target = document.getElementById(`tab-${tabName}`);
  if (target) target.classList.remove("hidden");

  const titleBadge = document.getElementById("active-tab-title");
  const mobileTitleBadge = document.getElementById("mobile-active-tab-title");
  if (TAB_LABELS[tabName]) {
    if (titleBadge) titleBadge.textContent = TAB_LABELS[tabName];
    if (mobileTitleBadge) mobileTitleBadge.textContent = TAB_LABELS[tabName];
  }

  closeDrawer();
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.getElementById("install-app-btn")?.classList.remove("hidden");
});

async function triggerInstallApp() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  document.getElementById("install-app-btn")?.classList.add("hidden");
}

setupAutoCacheAndSW();

document.addEventListener("DOMContentLoaded", () => {
  enforceImmutableOwnerRole();
  const today = todayISO();
  document.getElementById("log-date").value = today;
  document.getElementById("mo-date").value = today;
  document.getElementById("report-date").value = today;
  loadLocalState();
  document.getElementById("updating-exit-modal")?.classList.add("hidden");

  // Smoothly dismiss custom PipTrack splash screen after brief brand reveal
  setTimeout(hideBrandSplash, 650);

  const savedBootSession = getSavedSession();
  if (savedBootSession && savedBootSession.email) {
    isDemoMode = !!savedBootSession.isDemoMode;
    currentUser = {
      uid: savedBootSession.uid || makeDeterministicUid(savedBootSession.email),
      email: savedBootSession.email
    };
    showMainApp();
  }
  initFirebaseSafe();
  setupSwipeNavigation();

  const openBtn = document.getElementById("open-drawer-btn");
  const closeBtn = document.getElementById("close-drawer-btn");
  const backdrop = document.getElementById("sidebar-backdrop");

  if (openBtn) {
    openBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDrawer();
    });
  }
  if (closeBtn) {
    closeBtn.addEventListener("click", (e) => {
      e.preventDefault();
      closeDrawer();
    });
  }
  if (backdrop) {
    backdrop.addEventListener("click", closeDrawer);
  }

  document.getElementById("quick-bom-btn")?.addEventListener("click", () => switchTab("materials"));
  document.getElementById("quick-mo-btn")?.addEventListener("click", () => switchTab("mo-list"));
  document.getElementById("quick-report-btn")?.addEventListener("click", () => switchTab("report"));
  document.getElementById("dash-to-bom-btn")?.addEventListener("click", () => switchTab("materials"));
  document.getElementById("dash-to-report-btn")?.addEventListener("click", () => switchTab("report"));
  document.getElementById("jump-mo-btn")?.addEventListener("click", () => switchTab("mo-list"));
  document.getElementById("dash-to-prod-log-btn")?.addEventListener("click", () => switchTab("production-log"));
  document.getElementById("jump-add-model-btn")?.addEventListener("click", () => switchTab("add-model"));
  document.getElementById("mo-to-report-btn")?.addEventListener("click", () => switchTab("report"));
  document.getElementById("report-to-mo-btn")?.addEventListener("click", () => switchTab("mo-list"));
  document.getElementById("install-app-btn")?.addEventListener("click", triggerInstallApp);
  document.getElementById("check-update-btn")?.addEventListener("click", () => {
    closeDrawer();
    checkForAppUpdate(true);
  });
  document.getElementById("update-now-btn")?.addEventListener("click", applyUpdateAndExitNotice);
  document.getElementById("update-later-btn")?.addEventListener("click", () => {
    document.getElementById("update-available-banner")?.classList.add("hidden");
  });
  document.getElementById("close-changelog-btn")?.addEventListener("click", () => {
    document.getElementById("changelog-modal")?.classList.add("hidden");
  });

  document.getElementById("card-reader-file")?.addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) handleMaterialCardImage(f);
    e.target.value = "";
  });
  document.getElementById("card-reader-gallery")?.addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) handleMaterialCardImage(f);
    e.target.value = "";
  });

  const bomUsageSel = document.getElementById("bom-usage-qty");
  const bomUsageCustom = document.getElementById("bom-usage-custom");
  bomUsageSel?.addEventListener("change", () => {
    if (bomUsageSel.value === "custom") {
      bomUsageCustom.classList.remove("hidden");
      bomUsageCustom.required = true;
      bomUsageCustom.focus();
    } else {
      bomUsageCustom.classList.add("hidden");
      bomUsageCustom.required = false;
      bomUsageCustom.value = "";
    }
  });

  const editBomUsageSel = document.getElementById("edit-bom-usage-select");
  const editBomUsageCustom = document.getElementById("edit-bom-usage-custom");
  editBomUsageSel?.addEventListener("change", () => {
    if (editBomUsageSel.value === "custom") {
      editBomUsageCustom.classList.remove("hidden");
      editBomUsageCustom.required = true;
      editBomUsageCustom.focus();
    } else {
      editBomUsageCustom.classList.add("hidden");
      editBomUsageCustom.required = false;
      editBomUsageCustom.value = "";
    }
  });

  const closeEditModel = () => document.getElementById("edit-model-modal")?.classList.add("hidden");
  document.getElementById("close-edit-model-btn")?.addEventListener("click", closeEditModel);
  document.getElementById("cancel-edit-model-btn")?.addEventListener("click", closeEditModel);
  document.getElementById("edit-model-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("edit-model-id").value;
    const model = state.models.find((m) => m.id === id);
    if (!model) return;

    const newName = document.getElementById("edit-model-name").value.trim();
    const newLine = document.getElementById("edit-model-line").value.trim();
    const newStock = Number(document.getElementById("edit-model-stock").value || 0);
    if (!newName) return;

    model.name = newName;
    model.line = newLine;
    model.currentStock = newStock;
    await persistDoc("piptrack_models", model);

    for (const b of state.bomMaterials.filter((item) => item.modelId === id)) {
      b.modelName = newName;
      await persistDoc("piptrack_bom_materials", b);
    }

    closeEditModel();
    renderAll();
  });

  const closeEditBom = () => document.getElementById("edit-bom-modal")?.classList.add("hidden");
  document.getElementById("close-edit-bom-btn")?.addEventListener("click", closeEditBom);
  document.getElementById("cancel-edit-bom-btn")?.addEventListener("click", closeEditBom);
  document.getElementById("edit-bom-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("edit-bom-id").value;
    const item = state.bomMaterials.find((b) => b.id === id);
    if (!item) return;

    const modelId = document.getElementById("edit-bom-model").value;
    const model = state.models.find((m) => m.id === modelId);
    const code = document.getElementById("edit-bom-code").value.trim().toUpperCase();
    const name = document.getElementById("edit-bom-name").value.trim();
    const spec = document.getElementById("edit-bom-spec").value.trim();
    const stock = Number(document.getElementById("edit-bom-stock").value || 0);
    const usageRaw =
      editBomUsageSel.value === "custom"
        ? Number(editBomUsageCustom.value || 1)
        : Number(editBomUsageSel.value || 1);

    if (!model || !code || !name || usageRaw < 1) return;

    const normEditName = name.toLowerCase().replace(/\s+/g, " ");
    const normEditCode = code.toLowerCase().replace(/\s+/g, "");
    const dupEdit = state.bomMaterials.find((b) => {
      if (b.id === item.id || b.modelId !== model.id) return false;
      const exName = String(b.name || "").trim().toLowerCase().replace(/\s+/g, " ");
      const exCode = String(b.code || "").trim().toLowerCase().replace(/\s+/g, "");
      return exName === normEditName || exCode === normEditCode;
    });
    if (dupEdit) {
      showActionToast(
        `Material sudah ditambahkan di Model ${model.name} ([${dupEdit.code}] ${dupEdit.name})`,
        "warning"
      );
      return;
    }

    item.modelId = model.id;
    item.modelName = model.name;
    item.code = code;
    item.name = name;
    item.spec = spec;
    item.usagePerUnit = usageRaw;
    item.stock = stock;

    await persistDoc("piptrack_bom_materials", item);
    closeEditBom();
    renderAll();
  });

  // Bulletproof Login Handler (Supports Email & Username, Never Blocks Entry)
  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("login-error");
    const submitBtn = document.getElementById("login-submit-btn");
    if (errEl) errEl.classList.add("hidden");

    const rawIdentifier = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;

    if (!rawIdentifier || !password) {
      if (errEl) {
        errEl.textContent = "Masukkan email/username dan kata sandi terlebih dahulu.";
        errEl.classList.remove("hidden");
      }
      return;
    }

    const emailNormalized = normalizeLoginIdentifier(rawIdentifier);
    const originalBtnText = submitBtn ? submitBtn.textContent : "Masuk ke Dashboard";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Memproses masuk...";
    }

    try {
      if (auth) {
        // Race Firebase Auth with a 3.5s timeout so slow networks never trap the user on login
        const authPromise = auth.signInWithEmailAndPassword(emailNormalized, password);
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error("auth_timeout")), 3500)
        );
        const cred = await Promise.race([authPromise, timeoutPromise]);
        if (cred && cred.user) {
          isDemoMode = false;
          currentUser = cred.user;
          saveActiveSession(cred.user.email || emailNormalized, cred.user.uid, false);
          await loadCloudData();
          showMainApp();
          return;
        }
      }
    } catch (err) {
      console.warn("Firebase Auth fallback ke sesi lokal:", err && (err.code || err.message) ? (err.code || err.message) : err);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = originalBtnText;
      }
    }

    // Direct local/offline workspace session entry when credentials are entered
    const fallbackUid = makeDeterministicUid(emailNormalized);
    isDemoMode = true;
    currentUser = { uid: fallbackUid, email: emailNormalized };
    saveActiveSession(emailNormalized, fallbackUid, true);
    loadLocalState();
    showMainApp();
  });

  document.getElementById("demo-mode-btn").addEventListener("click", () => {
    isDemoMode = true;
    currentUser = { uid: "owner-demo-local", email: "owner@piptrack.local" };
    saveActiveSession("owner@piptrack.local", "owner-demo-local", true);
    loadLocalState();
    showMainApp();
  });

  document.getElementById("logout-btn").addEventListener("click", async () => {
    clearSavedSession();
    if (auth && !isDemoMode) {
      try { await auth.signOut(); } catch (_) {}
    }
    isDemoMode = false;
    currentUser = null;
    closeDrawer();
    showLoginScreen();
  });

  document.querySelectorAll(".nav-drawer-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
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
    await persistDoc("piptrack_models", newModel);
    e.target.reset();
    document.getElementById("new-model-stock").value = "0";
    renderAll();
    switchTab("materials");
    showActionToast(`Berhasil menambahkan model "${name}"`);
  });

  document.getElementById("bom-material-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const modelId = document.getElementById("bom-model-select").value;
    const model = state.models.find((m) => m.id === modelId);
    if (!model) return;

    const code = document.getElementById("bom-mat-code").value.trim().toUpperCase();
    const name = document.getElementById("bom-mat-name").value.trim();
    const spec = document.getElementById("bom-mat-spec").value.trim();
    const usageSelVal = document.getElementById("bom-usage-qty").value;
    const usagePerUnit =
      usageSelVal === "custom"
        ? Number(document.getElementById("bom-usage-custom").value || 1)
        : Number(usageSelVal || 1);
    const initialStock = Number(document.getElementById("bom-initial-stock").value || 0);
    if (!code || !name || usagePerUnit < 1) return;

    const normalizedNewName = name.toLowerCase().replace(/\s+/g, " ");
    const normalizedNewCode = code.toLowerCase().replace(/\s+/g, "");

    const duplicateInModel = state.bomMaterials.find((b) => {
      if (b.modelId !== model.id) return false;
      const existingName = String(b.name || "").trim().toLowerCase().replace(/\s+/g, " ");
      const existingCode = String(b.code || "").trim().toLowerCase().replace(/\s+/g, "");
      return existingName === normalizedNewName || existingCode === normalizedNewCode;
    });

    if (duplicateInModel) {
      showActionToast(
        `Material sudah ditambahkan di Model ${model.name} ([${duplicateInModel.code}] ${duplicateInModel.name})`,
        "warning"
      );
      return;
    }

    const bomItem = {
      id: "bom-" + Date.now(),
      modelId: model.id,
      modelName: model.name,
      code,
      name,
      spec,
      usagePerUnit,
      stock: initialStock,
      userId: getActiveUserId()
    };

    state.bomMaterials.push(bomItem);
    await persistDoc("piptrack_bom_materials", bomItem);

    document.getElementById("bom-mat-code").value = "";
    document.getElementById("bom-mat-name").value = "";
    document.getElementById("bom-mat-spec").value = "";
    document.getElementById("bom-usage-qty").value = "1";
    document.getElementById("bom-usage-custom").value = "";
    document.getElementById("bom-usage-custom").classList.add("hidden");
    document.getElementById("bom-initial-stock").value = "0";
    renderAll();
    showActionToast(`Berhasil menambahkan material [${code}] ${name}`);
  });

  document.getElementById("bom-view-model-filter")?.addEventListener("change", renderBomMaterials);
  document.getElementById("bom-search").addEventListener("input", renderBomMaterials);
  document.getElementById("mo-model-filter").addEventListener("change", renderMoMaterialDropdown);
  document.getElementById("mo-material-select")?.addEventListener("change", renderMoTargetPreview);
  document.getElementById("mo-qty")?.addEventListener("input", renderMoTargetPreview);

  let isSubmittingMo = false;
  document.getElementById("mo-in-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isSubmittingMo) return;

    const submitBtn = e.submitter || document.querySelector("#mo-in-form button[type='submit']");
    const date = document.getElementById("mo-date").value || todayISO();
    const moNumber = document.getElementById("mo-number").value.trim().toUpperCase();
    const moInputQty = Number(document.getElementById("mo-qty").value || 0);
    const note = document.getElementById("mo-note").value.trim();

    const targets = getMoTargetMaterials();
    if (!targets.length || !moNumber || moInputQty <= 0) return;

    isSubmittingMo = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.classList.add("opacity-60", "cursor-not-allowed");
    }

    try {
      const baseTs = Date.now();
      let totalAddedAll = 0;

      for (let i = 0; i < targets.length; i++) {
        const bomItem = targets[i];
        const ratio = Math.max(1, Number(bomItem.usagePerUnit || 1));
        const addedQty = getMoAddedQtyForMaterial(moInputQty, ratio);
        totalAddedAll += addedQty;

        bomItem.stock = Number(bomItem.stock || 0) + addedQty;
        await persistDoc("piptrack_bom_materials", bomItem);

        const moEntry = {
          id: `mo-${baseTs}-${i}`,
          date,
          moNumber,
          modelId: bomItem.modelId,
          modelName: bomItem.modelName,
          bomId: bomItem.id,
          materialCode: bomItem.code,
          materialName: bomItem.name,
          moInputQty,
          usagePerUnit: ratio,
          qty: addedQty,
          note,
          userId: getActiveUserId()
        };

        state.moList.unshift(moEntry);
        await persistDoc("piptrack_mo_list", moEntry);
      }

      document.getElementById("mo-qty").value = "";
      document.getElementById("mo-note").value = "";
      document.getElementById("report-date").value = date;
      renderAll();
      renderMoTargetPreview();
      showActionToast(`MO ${moNumber} tersimpan (+${totalAddedAll} pcs masuk ke stok material)`);
    } finally {
      isSubmittingMo = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.classList.remove("opacity-60", "cursor-not-allowed");
      }
    }
  });

  document.getElementById("mo-filter-date").addEventListener("change", renderMoList);

  document.getElementById("log-prev-stock").addEventListener("input", (e) => {
    e.target.dataset.manualEdited = "1";
    updateFormulaAndBomPreview();
  });
  document.getElementById("auto-prev-stock-btn")?.addEventListener("click", () => {
    syncPrevStockFromSelectedModel(true);
  });
  ["log-today-stock", "log-shipped", "log-damaged"].forEach((id) => {
    document.getElementById(id).addEventListener("input", updateFormulaAndBomPreview);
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
    const effectiveUnits = Math.max(0, production);

    const modelBoms = state.bomMaterials.filter((b) => b.modelId === model.id);
    const deductions = [];

    for (const b of modelBoms) {
      const ratio = Number(b.usagePerUnit || 1);
      const usedQty = effectiveUnits * ratio;
      b.stock = Number(b.stock || 0) - usedQty;
      await persistDoc("piptrack_bom_materials", b);
      deductions.push({
        bomId: b.id,
        code: b.code,
        name: b.name,
        ratio,
        usedQty
      });
    }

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
      deductions,
      manualOverride: null,
      userId: getActiveUserId()
    };

    model.currentStock = todayStock;
    state.logs.unshift(logEntry);
    await persistDoc("piptrack_models", model);
    await persistDoc("piptrack_logs", logEntry);

    document.getElementById("log-shipped").value = "0";
    document.getElementById("log-damaged").value = "0";
    document.getElementById("report-date").value = date;
    renderAll();
    showActionToast(`Log produksi ${model.name} (+${production} unit) tersimpan & stok BOM terpotong`);
  });

  document.getElementById("report-custom-title-id")?.addEventListener("input", (e) => {
    localStorage.setItem(REPORT_TITLE_ID_KEY, e.target.value);
    renderReport();
  });
  document.getElementById("report-custom-title-zh")?.addEventListener("input", (e) => {
    localStorage.setItem(REPORT_TITLE_ZH_KEY, e.target.value);
    renderReport();
  });
  document.getElementById("reset-report-title-btn")?.addEventListener("click", () => {
    localStorage.removeItem(REPORT_TITLE_ID_KEY);
    localStorage.removeItem(REPORT_TITLE_ZH_KEY);
    renderReport();
    showActionToast("Judul laporan dikembalikan ke default", "info");
  });
  document.getElementById("clear-all-belum-jadi-btn")?.addEventListener("click", () => {
    const dateVal = document.getElementById("report-date").value || todayISO();
    clearManualBelumJadiForDate(dateVal);
    renderReport();
    showActionToast("Produk Belum Jadi kembali mengikuti hitung otomatis MO", "info");
  });

  document.getElementById("report-date").addEventListener("change", renderReport);
  document.getElementById("override-log-select").addEventListener("change", renderReport);

  document.getElementById("apply-override-btn").addEventListener("click", async () => {
    const id = document.getElementById("override-log-select").value;
    const rawVal = document.getElementById("override-value-input").value;
    const logItem = state.logs.find((l) => l.id === id);
    if (!logItem || rawVal === "") return;

    const newProd = Math.max(0, Number(rawVal));
    if (Array.isArray(logItem.deductions)) {
      for (const d of logItem.deductions) {
        const bomItem = state.bomMaterials.find((b) => b.id === d.bomId);
        const newUsed = newProd * Number(d.ratio || 1);
        const diff = newUsed - Number(d.usedQty || 0);
        if (bomItem) {
          bomItem.stock = Number(bomItem.stock || 0) - diff;
          await persistDoc("piptrack_bom_materials", bomItem);
        }
        d.usedQty = newUsed;
      }
    }

    logItem.manualOverride = Number(rawVal);
    await persistDoc("piptrack_logs", logItem);
    renderAll();
  });

  document.getElementById("clear-override-btn").addEventListener("click", async () => {
    const id = document.getElementById("override-log-select").value;
    const logItem = state.logs.find((l) => l.id === id);
    if (!logItem) return;

    const origProd = Math.max(0, Number(logItem.production || 0));
    if (Array.isArray(logItem.deductions)) {
      for (const d of logItem.deductions) {
        const bomItem = state.bomMaterials.find((b) => b.id === d.bomId);
        const origUsed = origProd * Number(d.ratio || 1);
        const diff = origUsed - Number(d.usedQty || 0);
        if (bomItem) {
          bomItem.stock = Number(bomItem.stock || 0) - diff;
          await persistDoc("piptrack_bom_materials", bomItem);
        }
        d.usedQty = origUsed;
      }
    }

    logItem.manualOverride = null;
    await persistDoc("piptrack_logs", logItem);
    renderAll();
  });

  document.getElementById("action-toast-close-btn")?.addEventListener("click", hideActionToast);
  document.getElementById("action-success-toast")?.addEventListener("click", (e) => {
    if (e.target && e.target.id === "action-success-toast") hideActionToast();
  });

  document.getElementById("download-report-png-btn")?.addEventListener("click", () => downloadReportAsImage("png"));
  document.getElementById("download-report-jpg-btn")?.addEventListener("click", () => downloadReportAsImage("jpg"));

  document.getElementById("copy-report-btn").addEventListener("click", async () => {
    const txt = document.getElementById("report-output").value;
    try {
      await navigator.clipboard.writeText(txt);
      showActionToast("Laporan harian berhasil disalin", "info");
    } catch (_) {
      document.getElementById("report-output").select();
      document.execCommand("copy");
      showActionToast("Laporan harian berhasil disalin", "info");
    }
  });

  document.getElementById("history-search").addEventListener("input", renderHistory);
  document.getElementById("export-csv-btn").addEventListener("click", () => {
    exportCsv();
    closeDrawer();
  });
});