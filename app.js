const firebaseConfig = {
  apiKey: "AIzaSyD1XA6o-h7h57hjmnj8BVqXiGyLngNh60U",
  authDomain: "piptrack.firebaseapp.com",
  projectId: "piptrack",
  storageBucket: "piptrack.firebasestorage.app",
  messagingSenderId: "976832731466",
  appId: "1:976832731466:web:1cc631789837324c76c9b3",
  measurementId: "G-DC7DW3MBGM"
};

const APP_VERSION = "3.9.2";
function syncPipTrackVersionLabels() {
  const label = document.getElementById("sidebar-app-version");
  if (label) label.textContent = "v" + APP_VERSION;
}
syncPipTrackVersionLabels();

const VERSION_KEY = "piptrack_installed_version";
const RELEASE_NOTES_ID = "piptrack_release_seen_" + APP_VERSION;
const LOCAL_STORAGE_KEY = "piptrack_local_state_v2";
const OWNER_UID = "Iheza9THS3gHa5S3F6hHKLMhYvr1";
function getUserStorageKey() { return LOCAL_STORAGE_KEY + "_" + getActiveUserId(); }
function isOwnerAccount() { return !!(currentUser && currentUser.uid === OWNER_UID); }
const SESSION_STORAGE_KEY = "piptrack_active_session_v1";
const AUTH_WORKER_URL = String(window.PIPTRACK_AUTH_WORKER_URL || "").replace(/\/$/, "");
let authFlowBusy = false;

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
  moReceiptStatus: {}, // key: `${modelId}__${moNumber}` -> { received: bool, receivedAt: string, partialNotes: { [matKey]: { receivedQty: number, note: string } } }
  logs: [],
  rejects: [],
  dailyTargets: [],
  ownerProfile: Object.freeze({
    role: "OWNER",
    roleLabel: FIXED_OWNER_ROLE.label,
    locked: true
  })
};

const TAB_LABELS = {
  dashboard: "Dashboard",
  "daily-progress": "Progres Produksi",
  "target-settings": "Pengaturan Target",
  "production-log": "Laporan Produksi",
  materials: "BOM Material",
  "mo-list": "Manajemen MO",
  rejects: "Material Reject",
  "add-model": "Tambah Model",
  report: "Laporan Harian",
  history: "Riwayat Transaksi",
  users: "Akun & Peran"
};

async function callUsernameWorker(path, payload, idToken) {
  if (!AUTH_WORKER_URL) throw new Error("AUTH_BACKEND_NOT_CONFIGURED");
  const headers = { "content-type": "application/json" };
  if (idToken) headers.authorization = `Bearer ${idToken}`;
  const response = await fetch(`${AUTH_WORKER_URL}${path}`, {
    method: "POST", headers, body: JSON.stringify(payload || {})
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Layanan akun tidak dapat dihubungi.");
  return result;
}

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
  const owner = isOwnerAccount();
  state.ownerProfile = Object.freeze({
    role: owner ? "OWNER" : "USER",
    roleLabel: owner ? FIXED_OWNER_ROLE.label : "Pengguna",
    locked: owner
  });
  return state.ownerProfile;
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
    // Avoid clearing caches at startup. Old caches are removed by the new
    // service worker only after successful activation.
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.register("./sw.js?v=" + APP_VERSION, { updateViaCache: "none" });
      if (reg.waiting && navigator.serviceWorker.controller) pendingServiceWorker = reg.waiting;
      reg.addEventListener("updatefound", () => {
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener("statechange", () => {
          if (worker.state === "installed" && navigator.serviceWorker.controller) pendingServiceWorker = worker;
        });
      });
      await reg.update().catch(() => {});
    }
    checkForAppUpdate(false);
  } catch (err) {
    console.warn("Cache/SW sync info:", err);
  }
}

async function checkForAppUpdate(manualClick = false) {
  try {
    const res = await fetch("./manifest.json?ts=" + Date.now(), { cache: "no-store" });
    if (res.ok) {
      const remoteManifest = await res.json();
      const remoteVer = String(remoteManifest.version || "").trim();
      if (remoteVer && compareSemver(remoteVer, APP_VERSION) > 0) {
        if (manualClick) await applyUpdateAndExitNotice();
        else showUpdateAvailableBanner(remoteVer);
        return;
      }
      hideUpdateAvailableBanner();
    }
    if (manualClick) showActionToast(`Aplikasi sudah di versi terbaru (v${APP_VERSION})`, "info");
  } catch (_) {
    if (manualClick) showActionToast(`Tidak dapat memeriksa pembaruan (tetap di v${APP_VERSION})`, "warning");
  }
}

async function applyUpdateAndExitNotice() {
  if (window.__piptrackUpdateInProgress) return;
  window.__piptrackUpdateInProgress = true;
  if (currentUser && currentUser.email) saveActiveSession(currentUser.email, getActiveUserId(), isDemoMode);

  const updateButton = document.getElementById("update-now-btn");
  const exitModal = document.getElementById("updating-exit-modal");
  if (updateButton) { updateButton.disabled = true; updateButton.textContent = "Memperbarui…"; }
  if (exitModal) exitModal.classList.remove("hidden");

  try {
    if (!("serviceWorker" in navigator)) throw new Error("Service Worker tidak didukung browser ini.");
    const regs = await navigator.serviceWorker.getRegistrations();
    let reg = regs.find((item) => item.scope === new URL("./", window.location.href).href);
    if (!reg) reg = await navigator.serviceWorker.register("./sw.js?v=" + APP_VERSION, { updateViaCache: "none" });
    await reg.update();

    const installing = reg.installing;
    if (installing) {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Unduhan pembaruan belum selesai. Silakan coba lagi.")), 25000);
        const onState = () => {
          if (installing.state === "installed" || installing.state === "activated") { clearTimeout(timeout); resolve(); }
          if (installing.state === "redundant") { clearTimeout(timeout); reject(new Error("Pemasangan pembaruan gagal.")); }
        };
        installing.addEventListener("statechange", onState);
        onState();
      });
    }

    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
        error ? reject(error) : resolve();
      };
      const onControllerChange = () => finish();
      const timeout = setTimeout(() => finish(new Error("Pembaruan belum aktif. Coba lagi setelah koneksi stabil.")), 25000);
      navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
      const waiting = reg.waiting || pendingServiceWorker;
      if (waiting) waiting.postMessage({ type: "SKIP_WAITING" });
      if (reg.active && navigator.serviceWorker.controller === reg.active) finish();
    });

    const url = new URL(window.location.href);
    url.searchParams.set("updated", String(Date.now()));
    window.location.replace(url.toString());
  } catch (err) {
    window.__piptrackUpdateInProgress = false;
    if (exitModal) exitModal.classList.add("hidden");
    if (updateButton) { updateButton.disabled = false; updateButton.textContent = "Perbarui Sekarang"; }
    showActionToast(err.message || "Pembaruan gagal. Silakan coba lagi.", "warning");
  }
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
  // Gunakan tanggal lokal perangkat, bukan UTC. toISOString() dapat
  // menghasilkan tanggal kemarin pada zona waktu UTC+ (mis. Indonesia).
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

let piptrackLastAutoDate = todayISO();
function refreshDefaultDateInputs() {
  const currentToday = todayISO();
  if (currentToday === piptrackLastAutoDate) return;
  document.querySelectorAll('input[type="date"]').forEach((input) => {
    // Perbarui hanya nilai default yang masih menunjuk tanggal otomatis lama.
    // Tanggal transaksi lama atau tanggal yang dipilih pengguna tetap dipertahankan.
    if (input.value === piptrackLastAutoDate) input.value = currentToday;
  });
  piptrackLastAutoDate = currentToday;
}

if (typeof document !== "undefined") {
  window.addEventListener("focus", refreshDefaultDateInputs);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshDefaultDateInputs();
  });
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
        if (authFlowBusy) return;
        if (user) {
          if (user.uid !== OWNER_UID) {
            if (user.emailVerified !== true || !AUTH_WORKER_URL) {
              currentUser = null;
              clearSavedSession();
              showLoginScreen();
              try { await auth.signOut(); } catch (_) {}
              return;
            }
            try {
              const token = await user.getIdToken(true);
              await callUsernameWorker("/activate", {}, token);
              await callUsernameWorker("/validate-session", {}, token);
            } catch (sessionError) {
              currentUser = null;
              clearSavedSession();
              showLoginScreen();
              try { await auth.signOut(); } catch (_) {}
              return;
            }
          }
          isDemoMode = false;
          currentUser = user;
          saveActiveSession(user.email, user.uid, false);
          await loadCloudData();
          showMainApp();
        } else {
          if (!isDemoMode) {
            currentUser = null;
            clearSavedSession();
            stopCloudRealtimeSync();
            resetWorkspaceState();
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

function resetWorkspaceState() {
  state.models = [];
  state.bomMaterials = [];
  state.moList = [];
  state.moReceiptStatus = {};
  state.logs = [];
  state.rejects = [];
  state.dailyTargets = [];
  enforceImmutableOwnerRole();
}

function loadLocalState() {
  resetWorkspaceState();
  if (!currentUser || !currentUser.uid) return;
  const storageKey = getUserStorageKey();
  try {
    let raw = localStorage.getItem(storageKey);
    // One-time migration: only the verified existing OWNER may inherit the old shared local cache.
    if (!raw && isOwnerAccount()) {
      raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) localStorage.setItem(storageKey, raw);
    }
    if (raw) {
      const parsed = JSON.parse(raw);
      state.models = Array.isArray(parsed.models) ? parsed.models.map((m) => ({ ...m, active: m.active === false ? false : true })) : [];
      state.bomMaterials = Array.isArray(parsed.bomMaterials) ? parsed.bomMaterials : [];
      state.moList = Array.isArray(parsed.moList) ? parsed.moList : [];
      state.logs = Array.isArray(parsed.logs) ? parsed.logs : [];
      state.rejects = Array.isArray(parsed.rejects) ? parsed.rejects : [];
      state.dailyTargets = Array.isArray(parsed.dailyTargets) ? parsed.dailyTargets : [];
      state.moReceiptStatus = parsed.moReceiptStatus && typeof parsed.moReceiptStatus === "object" ? parsed.moReceiptStatus : {};
    }
  } catch (err) { console.warn("Cache lokal akun tidak dapat dibaca:", err); }

  // Sample data is limited to the explicitly selected demo workspace.
  if (isDemoMode && !state.models.length) {
    const defaultModelId = "mdl-sample-1";
    state.models = [{ id: defaultModelId, name: "Model A-101", line: "Pre Assembly", cycle: 1, currentStock: 0, userId: getActiveUserId() }];
    state.bomMaterials = [
      { id: "bom-sample-1", modelId: defaultModelId, modelName: "Model A-101", code: "MAT-GL-01", name: "Pintu Kaca Utama", spec: "Tempered Glass 4mm", usagePerUnit: 1, stock: 100, userId: getActiveUserId() },
      { id: "bom-sample-2", modelId: defaultModelId, modelName: "Model A-101", code: "MAT-HG-02", name: "Engsel Pintu", spec: "Stainless Steel Heavy Duty", usagePerUnit: 2, stock: 200, userId: getActiveUserId() }
    ];
  }
  enforceImmutableOwnerRole();
}

function saveLocalState() {
  enforceImmutableOwnerRole();
  if (!currentUser || !currentUser.uid) return;
  localStorage.setItem(
    getUserStorageKey(),
    JSON.stringify({
      models: state.models,
      bomMaterials: state.bomMaterials,
      moList: state.moList,
      logs: state.logs,
      rejects: state.rejects,
      dailyTargets: state.dailyTargets || [],
      moReceiptStatus: state.moReceiptStatus || {},
      ownerRole: "OWNER"
    })
  );
}

async function loadCloudData() {
  loadLocalState();
  if (!db || !currentUser) return;
  try {
    const uid = currentUser.uid;
    const [modelsSnap, bomSnap, moSnap, logsSnap, rejectsSnap] = await Promise.all([
      db.collection("piptrack_models").where("userId", "==", uid).get(),
      db.collection("piptrack_bom_materials").where("userId", "==", uid).get(),
      db.collection("piptrack_mo_list").where("userId", "==", uid).get(),
      db.collection("piptrack_logs").where("userId", "==", uid).get(),
      db.collection("piptrack_rejects").where("userId", "==", uid).get()
    ]);

    if (!modelsSnap.empty) {
      state.models = modelsSnap.docs.map((d) => {
        const data = d.data();
        return { id: d.id, ...data, active: data.active === false ? false : true };
      });
    }
    if (!bomSnap.empty) state.bomMaterials = bomSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (!moSnap.empty) state.moList = moSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (!logsSnap.empty) state.logs = logsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (!rejectsSnap.empty) state.rejects = rejectsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    try {
      const dailyTargetsSnap = await db.collection("piptrack_daily_targets").where("userId", "==", uid).get();
      if (!dailyTargetsSnap.empty) state.dailyTargets = dailyTargetsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (targetErr) {
      console.warn("Target produksi harian belum dapat dimuat dari cloud:", targetErr);
    }
    try {
      const recSnap = await db.collection("piptrack_mo_receipts").where("userId", "==", uid).get();
      if (!recSnap.empty) {
        const recMap = { ...(state.moReceiptStatus || {}) };
        recSnap.docs.forEach((d) => {
          const data = d.data();
          if (data && data.key) {
            recMap[data.key] = {
              received: !!data.received,
              receivedAt: data.receivedAt || null,
              partialNotes: data.partialNotes || {}
            };
          }
        });
        state.moReceiptStatus = recMap;
      }
    } catch (_) {}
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
  const role = isOwnerAccount() ? "OWNER" : (isDemoMode ? "DEMO" : "USER");
  const emailDisplay = currentUser && currentUser.email ? `${currentUser.email} (${role})` : `Workspace Lokal (${role})`;
  document.getElementById("owner-account-email").textContent = emailDisplay;
  document.getElementById("sync-status").textContent = isDemoMode ? "Sesi Lokal Aktif · DEMO" : `Cloud Sinkron · ${role}`;
  const roleBadge = document.getElementById("owner-role-badge");
  if (roleBadge) roleBadge.textContent = `Role: ${role}${role === "OWNER" ? " (Terkunci)" : ""}`;
  const roleHeading = document.getElementById("owner-role-heading");
  if (roleHeading) roleHeading.textContent = role === "OWNER" ? "Akun Utama Pemilik" : "Akun Pengguna";
  renderAll();
  hideBrandSplash();
  checkBackgroundReleaseOnce();
}

function calculateProduction(todayStock, shipped, damaged, prevStock) {
  return Number(todayStock || 0) + Number(shipped || 0) + Number(damaged || 0) - Number(prevStock || 0);
}


function isModelActive(m) {
  return m && m.active !== false;
}

function getActiveModels() {
  return state.models.filter(isModelActive);
}

// Resolve legacy MO records that stored only a short model label. Prefer stable IDs;
// use a short-code fallback only when the match is unambiguous (400A legacy is
// explicitly associated with the Red Frame model from the user's confirmation).
function resolveModelForMo(entry) {
  const byId = state.models.find((m) => entry?.modelId && String(m.id) === String(entry.modelId));
  const shortLabel = String(entry?.modelName || byId?.name || '').trim().replace(/^model\s+/i, '');
  const norm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const code = norm(shortLabel);
  const isGenericName = (name) => {
    const value = String(name || '').trim();
    return /^model\s+[a-z0-9-]+$/i.test(value) || /^[a-z0-9-]+$/i.test(value);
  };
  // A full registered model name always wins over legacy short labels.
  if (byId && !isGenericName(byId.name)) return byId;
  const exact = state.models.find(m => norm(m.name) === norm(entry?.modelName) && !isGenericName(m.name));
  if (exact) return exact;
  if (!code) return byId || null;
  let candidates = state.models.filter(m => norm(m.name).startsWith(code) && !isGenericName(m.name));
  // Confirmed legacy mapping: generic 400A MO records belong to 400A Red Frame.
  if (code === '400a') candidates = candidates.filter(m => /red\s*frame/i.test(m.name));
  if (candidates.length === 1) return candidates[0];
  return byId || null;
}
function getMoDisplayModelName(entry) {
  return resolveModelForMo(entry)?.name || entry?.modelName || 'Model';
}

function getEffectiveLogProduction(l) {
  return Math.max(
    0,
    l && l.manualOverride !== null && l.manualOverride !== undefined
      ? Number(l.manualOverride)
      : Number(l?.production || 0)
  );
}

// Compute ordered MO queues per model with per-MO target, produced, remaining, finished goods stock, material stocks, and active reject blocker

function getMoReceiptKey(modelId, moNumber) {
  return `${String(modelId || "")}__${String(moNumber || "").trim()}`;
}

function getMoReceiptInfo(modelId, moNumber) {
  const key = getMoReceiptKey(modelId, moNumber);
  const map = state.moReceiptStatus || {};
  const info = map[key] || { received: false, receivedAt: null, partialNotes: {} };
  return {
    key,
    received: !!info.received,
    receivedAt: info.receivedAt || null,
    partialNotes: info.partialNotes && typeof info.partialNotes === "object" ? info.partialNotes : {}
  };
}

async function saveMoReceiptInfo(key, info) {
  if (!state.moReceiptStatus || typeof state.moReceiptStatus !== "object") {
    state.moReceiptStatus = {};
  }
  state.moReceiptStatus[key] = info;
  saveLocalState();
  if (db && currentUser && !isDemoMode) {
    db.collection("piptrack_mo_receipts")
      .doc(key.replace(/[^a-zA-Z0-9_-]/g, "_"))
      .set({ key, ...info, userId: getActiveUserId() }, { merge: true })
      .catch(() => {});
  }
}

function getMoMaterialDiscrepancies(mo) {
  const recInfo = getMoReceiptInfo(mo.modelId, mo.moNumber);
  const issues = [];
  let minProducibleFromReceived = Infinity;
  let limitingMaterial = null;

  (mo.materials || []).forEach((mat) => {
    const ratio = Math.max(1, Number(mat.usagePerUnit || 1));
    const expectedQty = Math.max(0, Number(mo.targetUnits || 0) * ratio);
    const matKey = String(mat.bomId || mat.code || mat.name);
    const pNote = recInfo.partialNotes[matKey];
    const actualReceived =
      pNote && pNote.receivedQty !== undefined && pNote.receivedQty !== ""
        ? Number(pNote.receivedQty)
        : Number(mat.receivedQty || 0);
    const maxUnitsForMat = Math.floor(actualReceived / ratio);
    if (maxUnitsForMat < minProducibleFromReceived) {
      minProducibleFromReceived = maxUnitsForMat;
      limitingMaterial = {
        code: mat.code,
        name: mat.name,
        actualReceived,
        expectedQty,
        ratio,
        maxUnits: maxUnitsForMat
      };
    }
    if (actualReceived < expectedQty || (pNote && pNote.note)) {
      issues.push({
        matKey,
        code: mat.code,
        name: mat.name,
        ratio,
        expectedQty,
        actualReceived,
        maxUnitsForMat,
        shortage: Math.max(0, expectedQty - actualReceived),
        note: (pNote && pNote.note) || ""
      });
    }
  });

  if (!Number.isFinite(minProducibleFromReceived)) {
    minProducibleFromReceived = Number(mo.targetUnits || 0);
  }

  return {
    issues,
    maxUnitsByReceivedMaterial: Math.max(0, minProducibleFromReceived),
    limitingMaterial
  };
}

function compareMoCode(a, b) {
  const codeA = String(a?.moNumber || "").trim();
  const codeB = String(b?.moNumber || "").trim();
  return codeA.localeCompare(codeB, undefined, { numeric: true, sensitivity: "base" });
}

function computePerMoLedger() {
  const moBuckets = new Map();

  // Preserve chronological order of MO creation (oldest MO first so production deducts MO #1, then overflows to MO #2)
  const orderedMoEntries = [...state.moList].reverse();
  orderedMoEntries.forEach((entry, idx) => {
    const moNum = String(entry.moNumber || entry.id || `MO-${idx + 1}`).trim();
    const mKey = String(entry.modelId || entry.modelName || "");
    const bucketKey = `${mKey}__${moNum}`;
    const targetUnits = getMoProductTargetUnits(entry);

    if (!moBuckets.has(bucketKey)) {
      moBuckets.set(bucketKey, {
        bucketKey,
        moNumber: moNum,
        date: entry.date || "",
        modelId: entry.modelId,
        modelName: entry.modelName,
        note: entry.note || "",
        targetUnits: targetUnits,
        producedUnits: 0,
        remainingUnits: targetUnits,
        completed: false,
        materials: [],
        activeRejects: []
      });
    } else {
      const b = moBuckets.get(bucketKey);
      if (targetUnits > b.targetUnits) {
        b.targetUnits = targetUnits;
        b.remainingUnits = targetUnits;
      }
      if (!b.note && entry.note) b.note = entry.note;
    }

    const bucket = moBuckets.get(bucketKey);
    // Only attach incoming MO material to a currently registered BOM item for this exact model.
    // Orphaned historical MO rows remain stored but are not presented as valid BOM materials.
    const matchingBom = (state.bomMaterials || []).find(b =>
      String(b.modelId) === String(entry.modelId) &&
      ((entry.bomId && String(b.id) === String(entry.bomId)) || String(b.code || "").trim().toLowerCase() === String(entry.materialCode || "").trim().toLowerCase())
    );
    if (!matchingBom) return;
    const ratio = Math.max(1, Number(matchingBom.usagePerUnit || entry.usagePerUnit || 1));
    const receivedQty = Number(entry.qty || 0);
    const existingMat = bucket.materials.find(
      (mat) => (entry.bomId && mat.bomId === entry.bomId) || mat.code === entry.materialCode
    );
    if (existingMat) {
      existingMat.receivedQty += receivedQty;
      existingMat.remainingQty += receivedQty;
    } else {
      bucket.materials.push({
        bomId: entry.bomId,
        code: entry.materialCode,
        name: entry.materialName,
        usagePerUnit: ratio,
        receivedQty,
        usedQty: 0,
        remainingQty: receivedQty
      });
    }
  });

  // Group MO buckets by modelId/modelName
  const byModel = new Map();
  moBuckets.forEach((b) => {
    const mObj = b.modelId
      ? state.models.find((m) => String(m.id) === String(b.modelId))
      : state.models.find((m) => m.name === b.modelName);
    const mKey = mObj ? mObj.id : (b.modelId || b.modelName);
    if (!byModel.has(mKey)) byModel.set(mKey, []);
    byModel.get(mKey).push(b);
  });

  // Allocate production logs chronologically across each model's MO queue (overflowing to next MO automatically)
  const orderedLogs = [...state.logs].reverse();
  const logsByModel = new Map();
  orderedLogs.forEach((l) => {
    const mObj = l.modelId
      ? state.models.find((m) => String(m.id) === String(l.modelId))
      : state.models.find((m) => m.name === l.modelName);
    const mKey = mObj ? mObj.id : (l.modelId || l.modelName);
    if (!logsByModel.has(mKey)) logsByModel.set(mKey, []);
    logsByModel.get(mKey).push(l);
  });

  // Attach unexchanged (active) material rejects to their respective MO first
  (state.rejects || []).forEach((r) => {
    if (r.exchanged) return;
    const mObj = r.modelId
      ? state.models.find((m) => String(m.id) === String(r.modelId))
      : state.models.find((m) => m.name === r.modelName);
    const mKey = mObj ? mObj.id : (r.modelId || r.modelName);
    const queue = byModel.get(mKey) || [];
    const targetMo = queue.find((mo) => mo.moNumber === r.moNumber);
    if (targetMo) {
      targetMo.activeRejects.push(r);
    }
  });

  byModel.forEach((queue, mKey) => {
    queue.sort(compareMoCode);
    const mLogs = logsByModel.get(mKey) || [];
    let totalProdPool = mLogs.reduce((acc, l) => acc + getEffectiveLogProduction(l), 0);

    queue.forEach((mo, idx) => {
      const recInfo = getMoReceiptInfo(mo.modelId, mo.moNumber);
      const discResult = getMoMaterialDiscrepancies(mo);
      mo.materialReceived = recInfo.received;
      mo.receivedAt = recInfo.receivedAt;
      mo.discrepancies = discResult.issues;
      mo.limitingMaterial = discResult.limitingMaterial;
      mo.hasPartialOrShortage = discResult.issues.some((d) => d.shortage > 0 || d.note);

      const rejectUnits = (mo.activeRejects || []).reduce((s, r) => s + Math.max(0, Number(r.qty || 0)), 0);
      const maxByMaterial = mo.materials.length
        ? Math.min(Number(mo.targetUnits || 0), discResult.maxUnitsByReceivedMaterial)
        : Number(mo.targetUnits || 0);
      const effectiveCap = Math.max(0, maxByMaterial - rejectUnits);

      mo.rejectUnits = rejectUnits;
      mo.maxUnitsByMaterial = maxByMaterial;
      mo.effectiveCapacity = effectiveCap;

      const canConsume =
        idx === queue.length - 1
          ? totalProdPool
          : Math.min(totalProdPool, effectiveCap);
      const allocated = Math.min(canConsume, effectiveCap);
      mo.producedUnits = allocated;
      mo.remainingUnits = Math.max(0, effectiveCap - allocated);
      mo.fullRemainingUnits = Math.max(0, Number(mo.targetUnits || 0) - rejectUnits - allocated);
      mo.completed = effectiveCap > 0 && mo.producedUnits >= effectiveCap && !mo.hasPartialOrShortage;
      mo.partialCapReached = mo.hasPartialOrShortage && effectiveCap > 0 && mo.producedUnits >= effectiveCap;
      totalProdPool = Math.max(0, totalProdPool - allocated);

      // Deduct per-MO material stock according to allocated units on this MO
      mo.materials.forEach((mat) => {
        const used = allocated * Math.max(1, Number(mat.usagePerUnit || 1));
        mat.usedQty = used;
        mat.remainingQty = Math.max(0, mat.receivedQty - used);
      });
    });
  });

  return byModel;
}

// Simulate how a candidate production quantity would allocate across active MOs for a model (sorted by MO code)
function simulateMoAllocationForModel(modelId, candidateUnits = 0) {
  const ledger = computePerMoLedger();
  const queue = [...(ledger.get(modelId) || [])].sort(compareMoCode);
  const activeQueue = queue.filter((mo) => !mo.completed);

  let pool = Math.max(0, Number(candidateUnits || 0));
  const allocations = [];
  let firstUnreceivedMo = null;
  let totalAvailableCap = 0;

  for (let i = 0; i < activeQueue.length; i++) {
    const mo = activeQueue[i];
    const rem = Number(mo.remainingUnits || 0);

    if (!mo.materialReceived) {
      if (!firstUnreceivedMo) firstUnreceivedMo = mo;
      continue;
    }

    totalAvailableCap += rem;
    const isLastReceivedMo = !activeQueue.slice(i + 1).some((nextMo) => nextMo.materialReceived);
    const take = isLastReceivedMo && !firstUnreceivedMo ? pool : Math.min(pool, rem);
    const hasNextMo = i < activeQueue.length - 1;
    const overflow = hasNextMo && pool > rem;

    if (take > 0 || allocations.length === 0) {
      allocations.push({
        moNumber: mo.moNumber,
        targetUnits: mo.targetUnits,
        rejectUnits: mo.rejectUnits || 0,
        effectiveCapacity: mo.effectiveCapacity ?? mo.targetUnits,
        hasPartialOrShortage: !!mo.hasPartialOrShortage,
        limitingMaterial: mo.limitingMaterial || null,
        alreadyProduced: mo.producedUnits,
        remainingBefore: rem,
        allocatedNow: take,
        willComplete: rem > 0 && take >= rem && !mo.hasPartialOrShortage,
        willHitPartialCap: rem > 0 && take >= rem && !!mo.hasPartialOrShortage,
        overflowToNext: overflow,
        activeRejects: mo.activeRejects || []
      });
    }
    pool = Math.max(0, pool - take);
  }

  const partialCapMo =
    activeQueue.find(
      (mo) =>
        mo.materialReceived &&
        mo.hasPartialOrShortage &&
        Number(candidateUnits || 0) > totalAvailableCap
    ) || null;

  return {
    queue,
    activeQueue,
    unreceivedMo: allocations.length === 0 ? firstUnreceivedMo : null,
    overflowUnreceivedMo: allocations.length > 0 && pool > 0 ? firstUnreceivedMo : null,
    unallocatedOverflow: pool,
    partialCapMo,
    totalAvailableCap,
    allocations
  };
}

function updateFormulaAndBomPreview() {
  const modelId = document.getElementById("log-model-select").value;
  const prev = Number(document.getElementById("log-prev-stock").value || 0);
  const today = Number(document.getElementById("log-today-stock").value || 0);
  const shipped = Number(document.getElementById("log-shipped").value || 0);
  const damaged = Number(document.getElementById("log-damaged").value || 0);
  const prod = calculateProduction(today, shipped, damaged, prev);
  document.getElementById("calc-production").textContent = prod;

  // Update Per-MO Allocation & Receipt / Partial Material Cap Blocker Box
  const moBox = document.getElementById("prod-mo-allocation-box");
  const moPreviewEl = document.getElementById("prod-mo-allocation-preview");
  const submitBtn = document.getElementById("submit-daily-log-btn");
  const sim = simulateMoAllocationForModel(modelId, Math.max(0, prod));

  if (moPreviewEl && moBox) {
    if (!sim.queue.length) {
      moBox.className = "p-3.5 rounded-xl bg-slate-950/90 border border-slate-800 space-y-2";
      moPreviewEl.innerHTML = `<p class="text-slate-400">Belum ada MO aktif untuk model ini. Input MO di menu <strong>Manajemen MO</strong>.</p>`;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.classList.remove("opacity-45", "cursor-not-allowed");
      }
    } else if (sim.unreceivedMo) {
      moBox.className = "p-3.5 rounded-xl bg-rose-950/50 border border-rose-500/60 space-y-2";
      moPreviewEl.innerHTML = `
        <div class="flex items-start gap-2 text-rose-200">
          <span class="font-extrabold text-rose-400">⛔ MATERIAL BELUM DITERIMA:</span>
          <span>MO <strong class="font-mono text-white">${escapeHtml(sim.unreceivedMo.moNumber)}</strong> belum ditandai <strong>Material Sudah Diterima</strong>. Klik tombol terima material pada MO di Dashboard terlebih dahulu sebelum produksi.</span>
        </div>
      `;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.classList.add("opacity-45", "cursor-not-allowed");
      }
    } else if (sim.partialCapMo) {
      const lim = sim.partialCapMo.limitingMaterial;
      const limDesc = lim
        ? `Material <strong class="font-mono text-white">[${escapeHtml(lim.code)}] ${escapeHtml(lim.name)}</strong> baru diterima <strong>${lim.actualReceived}/${lim.expectedQty} pcs</strong> (maks <strong>${lim.maxUnits} unit</strong> produksi).`
        : `Material diterima sebagian (maks <strong>${sim.totalAvailableCap} unit</strong>).`;
      moBox.className = "p-3.5 rounded-xl bg-rose-950/50 border border-rose-500/60 space-y-2";
      moPreviewEl.innerHTML = `
        <div class="flex items-start gap-2 text-rose-200">
          <span class="font-extrabold text-rose-400">⛔ MELEBIHI MATERIAL DITERIMA:</span>
          <span>Input produksi <strong>${Math.max(0, prod)} unit</strong> melebihi batas material MO <strong class="font-mono text-white">${escapeHtml(sim.partialCapMo.moNumber)}</strong>. ${limDesc} Kurangi jumlah produksi hingga maksimal <strong>${sim.totalAvailableCap} unit</strong>, atau update penerimaan material menjadi penuh di Dashboard.</span>
        </div>
      `;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.classList.add("opacity-45", "cursor-not-allowed");
      }
    } else {
      const hasAnyWarn = sim.allocations.some((a) => a.rejectUnits > 0 || a.hasPartialOrShortage);
      moBox.className = hasAnyWarn
        ? "p-3.5 rounded-xl bg-amber-950/35 border border-amber-500/45 space-y-2"
        : "p-3.5 rounded-xl bg-slate-950/90 border border-sky-500/35 space-y-2";
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.classList.remove("opacity-45", "cursor-not-allowed");
      }
      if (!sim.allocations.length) {
        moPreviewEl.innerHTML = `<p class="text-emerald-300 font-semibold">✓ Semua target MO untuk model ini sudah selesai 100%!</p>`;
      } else {
        const rowsHtml = sim.allocations
          .map((al, i) => {
            const partialNote = al.hasPartialOrShortage
              ? ` <span class="text-amber-300 font-semibold">(Material Sebagian → maks ${al.effectiveCapacity}/${al.targetUnits} unit)</span>`
              : "";
            const rejNote =
              al.rejectUnits > 0
                ? ` <span class="text-rose-300 font-semibold">(Reject -${al.rejectUnits} → maks ${al.effectiveCapacity})</span>`
                : "";
            const nextNote =
              al.overflowToNext && sim.allocations[i + 1]
                ? ` <span class="text-amber-300 font-semibold">→ Kelebihan otomatis masuk ke MO ${escapeHtml(sim.allocations[i + 1].moNumber)}</span>`
                : al.overflowToNext && sim.overflowUnreceivedMo
                ? ` <span class="text-amber-300 font-semibold">→ Sisa ${sim.unallocatedOverflow} unit menunggu penerimaan MO ${escapeHtml(sim.overflowUnreceivedMo.moNumber)}</span>`
                : "";
            const doneBadge = al.willComplete
              ? `<span class="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-bold">✓ Selesai</span>`
              : al.willHitPartialCap
              ? `<span class="ml-1.5 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] font-bold">⚠ Batas Material Sebagian</span>`
              : "";
            return `<div class="flex flex-wrap items-center justify-between gap-1.5 py-1 border-b border-slate-800/70 last:border-b-0">
              <span>MO <strong class="font-mono text-sky-300">${escapeHtml(al.moNumber)}</strong> (Sisa: ${al.remainingBefore}/${al.effectiveCapacity} unit)${partialNote}${rejNote}${doneBadge}${nextNote}</span>
              <span class="font-mono text-xs text-emerald-300 font-bold">Terpotong: ${al.allocatedNow} unit</span>
            </div>`;
          })
          .join("");
        const overflowNotice = sim.overflowUnreceivedMo
          ? `<p class="text-[11px] text-amber-300/95 pt-1">⚠ Kelebihan <strong>${sim.unallocatedOverflow} unit</strong> akan otomatis terpotong ke MO <strong class="font-mono">${escapeHtml(sim.overflowUnreceivedMo.moNumber)}</strong> setelah material MO tersebut ditandai <strong>Diterima</strong> di Dashboard.</p>`
          : "";
        moPreviewEl.innerHTML = rowsHtml + overflowNotice;
      }
    }
  }

  const previewEl = document.getElementById("bom-deduction-preview");
  const modelBoms = state.bomMaterials.filter((b) => b.modelId === modelId);

  if (!modelBoms.length) {
    previewEl.innerHTML = `<p class="text-amber-300/90">Model ini belum memiliki daftar material BOM. Tambahkan di menu <strong>BOM Material</strong>.</p>`;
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

function getAutoPrevStockForModel(model, selectedDate = document.getElementById("log-date")?.value || todayISO()) {
  if (!model) return 0;
  const cycle = Number(model.cycle || 1);
  const modelLogs = (state.logs || [])
    .filter((log) => String(log.modelId) === String(model.id)
      && Number(log.cycle || 1) === cycle
      && String(log.date || "") < String(selectedDate || todayISO()))
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || ""))
      || String(b.createdAt || b.id || "").localeCompare(String(a.createdAt || a.id || "")));
  if (modelLogs.length) return Number(modelLogs[0].todayStock ?? model.currentStock ?? 0);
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
  const activeModels = getActiveModels();
  const activeIds = new Set(activeModels.map((m) => m.id));
  const totalModels = activeModels.length;
  const totalMatTypes = state.bomMaterials.filter((b) => activeIds.has(b.modelId)).length;
  const todayStr = todayISO();

  const todayLogs = (state.logs || []).filter((l) => String(l.date || "") === todayStr);
  const todayProd = todayLogs
    .filter((l) => activeIds.has(l.modelId))
    .reduce((acc, l) => acc + getEffectiveLogProduction(l), 0);

  // Show each model once when at least one daily production report is saved.
  // Include inactive models too: a saved report remains a valid historical report.
  const todayModelNames = new Map();
  todayLogs.forEach((log) => {
    const linkedModel = resolveModelForMo(log);
    const modelName = linkedModel?.name || String(log.modelName || "Model tidak dikenal").trim();
    const modelKey = linkedModel?.id || String(log.modelId || modelName);
    if (!todayModelNames.has(modelKey)) todayModelNames.set(modelKey, modelName);
  });
  const todayModelsEl = document.getElementById("kpi-today-models");
  if (todayModelsEl) {
    const names = [...todayModelNames.values()].sort((a, b) => a.localeCompare(b, "id"));
    todayModelsEl.innerHTML = names.length
      ? names.map((name) => `<div class="flex items-center gap-2 py-0.5"><span class="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0"></span><span class="truncate text-slate-100 font-medium">${escapeHtml(name)}</span><span class="ml-auto shrink-0 text-[10px] font-semibold text-emerald-300">Dilaporkan</span></div>`).join("")
      : `<p class="text-[11px] text-slate-500">Belum ada produksi hari ini</p>`;
  }

  // Finished-goods stock is taken from each model's latest saved production report.
  // Models with zero (or negative) latest stock are intentionally hidden.
  const finishedStockEl = document.getElementById("kpi-finished-stock");
  if (finishedStockEl) {
    const latestLogByModel = new Map();
    (state.logs || []).forEach((log) => {
      const linkedModel = resolveModelForMo(log);
      const modelKey = linkedModel?.id || String(log.modelId || log.modelName || "");
      if (!modelKey) return;
      const previous = latestLogByModel.get(modelKey);
      const logDate = String(log.date || "");
      const logOrder = String(log.createdAt || log.id || "");
      const previousDate = String(previous?.date || "");
      const previousOrder = String(previous?.createdAt || previous?.id || "");
      if (!previous || logDate > previousDate || (logDate === previousDate && logOrder > previousOrder)) {
        latestLogByModel.set(modelKey, log);
      }
    });
    const stockItems = [...latestLogByModel.entries()].map(([modelKey, log]) => {
      const model = state.models.find((item) => String(item.id) === String(modelKey));
      return { name: model?.name || String(log.modelName || "Model tidak dikenal"), stock: Number(log.todayStock ?? 0), active: model ? isModelActive(model) : false };
    }).filter((item) => item.active && Number.isFinite(item.stock) && item.stock > 0)
      .sort((a, b) => a.name.localeCompare(b.name, "id"));
    finishedStockEl.innerHTML = stockItems.length
      ? stockItems.map((item) => `<div class="flex items-center justify-between gap-2 py-0.5 border-b border-slate-800/70 last:border-b-0"><span class="truncate text-slate-100 font-medium">${escapeHtml(item.name)}</span><strong class="ml-2 shrink-0 font-mono tabular-nums text-cyan-300">${item.stock.toLocaleString("id-ID")} unit</strong></div>`).join("")
      : `<p class="text-[11px] text-slate-500">Belum ada stok barang jadi tersedia</p>`;
  }

  const ledger = computePerMoLedger();
  let totalMoTargetUnits = 0;

  const unproducedListEl = document.getElementById("kpi-unproduced-per-model");
  if (unproducedListEl) {
    if (!activeModels.length) {
      unproducedListEl.innerHTML = `<p class="text-slate-500 text-[11px]">Tidak ada model aktif</p>`;
    } else {
      const pendingItems = [];
      let activeMoCount = 0;
      activeModels.forEach((m) => {
        const queue = ledger.get(m.id) || [];
        const modelTarget = queue.reduce((sum, mo) => sum + Number(mo.targetUnits || 0), 0);
        const remaining = queue.reduce((sum, mo) => sum + Math.max(0, Number(mo.remainingUnits || 0)), 0);
        activeMoCount += queue.length;
        totalMoTargetUnits += modelTarget;

        // Dashboard only lists models that still have an outstanding MO target.
        // Completed MO records remain stored and accessible in MO/history pages.
        if (remaining > 0) pendingItems.push({ name: m.name, remaining });
      });

      if (pendingItems.length) {
        unproducedListEl.innerHTML = pendingItems.map((item) => `
          <div class="flex items-center justify-between gap-2 py-0.5 border-b border-slate-800/70 last:border-b-0">
            <span class="truncate text-slate-200 font-medium">${escapeHtml(item.name)}</span>
            <strong class="font-mono tabular-nums shrink-0 text-amber-300">${item.remaining.toLocaleString("id-ID")} unit</strong>
          </div>`).join("");
      } else if (activeMoCount > 0) {
        unproducedListEl.innerHTML = `<p class="text-emerald-300 text-[11px] font-semibold">✓ Semua target MO telah tercapai</p>`;
      } else {
        unproducedListEl.innerHTML = `<p class="text-slate-500 text-[11px]">Belum ada data MO</p>`;
      }
    }
  }

  document.getElementById("kpi-models").textContent = totalModels;
  document.getElementById("kpi-mat-types").textContent = totalMatTypes;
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
  moModelFilter.innerHTML = `<option value="ALL">Semua Model Aktif</option>`;
  grid.innerHTML = "";
  regTbody.innerHTML = "";

  const activeModels = getActiveModels();
  const ledger = computePerMoLedger();

  // Populate dropdowns ONLY with active models for Production Log, BOM, and MO entry
  activeModels.forEach((m) => {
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
  });

  if (!activeModels.length) {
    grid.innerHTML = `<div class="col-span-full p-6 text-center rounded-2xl bg-slate-950/80 border border-slate-800 text-xs text-slate-400">
      Tidak ada model aktif yang ditampilkan. Aktifkan model di menu <strong>Tambah Model</strong>.
    </div>`;
  }

  // Render Dashboard Per-MO Stock & Progress Cards (Active Models Only)
  activeModels.forEach((m) => {
    const modelBoms = state.bomMaterials.filter((b) => b.modelId === m.id);
    const moQueue = ledger.get(m.id) || [];

    const activeMoQueue = moQueue.filter(mo => !mo.completed);
    const completedMoQueue = moQueue.filter(mo => mo.completed);
    const activeMoHtml = activeMoQueue.length
      ? activeMoQueue
          .map((mo) => {
            const hasReject = mo.activeRejects && mo.activeRejects.length > 0;
            const isReceived = !!mo.materialReceived;
            const hasIssue = !!(mo.discrepancies && mo.discrepancies.length > 0);
            const recBadge = isReceived
              ? hasIssue
                ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] font-bold">⚠ Diterima Sebagian</span>`
                : `<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-bold">✓ Material Diterima (Sesuai)</span>`
              : `<span class="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[10px] font-bold">⛔ Belum Diterima</span>`;

            const checkIcon = mo.completed
              ? `<span title="MO Selesai" class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-emerald-500/20 border border-emerald-400/60 text-emerald-300 shrink-0 shadow-sm shadow-emerald-500/20">
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>
                </span>`
              : !isReceived
              ? `<span class="inline-flex items-center justify-center px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-300 text-[10px] font-bold shrink-0">
                  Terkunci
                </span>`
              : hasReject
              ? `<span title="Tertahan Material Reject" class="inline-flex items-center justify-center px-2 py-0.5 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[10px] font-bold shrink-0">
                  ⛔ Reject
                </span>`
              : `<span class="inline-flex items-center justify-center px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/35 text-sky-300 text-[10px] font-bold shrink-0">
                  Sisa: ${mo.remainingUnits}
                </span>`;

            const recInfo = getMoReceiptInfo(mo.modelId, mo.moNumber);
            const matRowsHtml = mo.materials.length
              ? mo.materials
                  .map((mat) => {
                    const ratio = Math.max(1, Number(mat.usagePerUnit || 1));
                    const expectedQty = Math.max(0, Number(mo.targetUnits || 0) * ratio);
                    const matKey = String(mat.bomId || mat.code || mat.name);
                    const pNote = recInfo.partialNotes[matKey] || {};
                    const actualRec =
                      pNote.receivedQty !== undefined && pNote.receivedQty !== ""
                        ? Number(pNote.receivedQty)
                        : Number(mat.receivedQty || 0);
                    const isShort = actualRec < expectedQty;
                    return `<div class="p-1.5 rounded-lg bg-slate-950/80 border ${isShort ? "border-amber-500/40" : "border-slate-800/70"} space-y-1">
                      <div class="flex items-center justify-between text-[11px] text-slate-300">
                        <span class="truncate pr-2"><span class="font-mono text-indigo-300">${escapeHtml(mat.code)}</span> · ${escapeHtml(mat.name)}</span>
                        <strong class="font-mono ${isShort ? "text-amber-300" : "text-cyan-300"} shrink-0">Terima ${actualRec}/${expectedQty}</strong>
                      </div>
                      <div class="flex items-center gap-1.5">
                        <input type="number" min="0" value="${actualRec}"
                          data-mo-rec-key="${escapeHtml(recInfo.key)}"
                          data-mo-mat-key="${escapeHtml(matKey)}"
                          data-mo-mat-expected="${expectedQty}"
                          class="mo-rec-qty-input w-20 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] font-mono text-white"
                          title="Jumlah diterima aktual" />
                        <input type="text" value="${escapeHtml(pNote.note || "")}"
                          placeholder="Catatan kurang/sebagian..."
                          data-mo-note-key="${escapeHtml(recInfo.key)}"
                          data-mo-mat-key="${escapeHtml(matKey)}"
                          class="mo-rec-note-input flex-1 min-w-0 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] text-slate-200" />
                      </div>
                    </div>`;
                  })
                  .join("")
              : `<p class="text-[10px] text-slate-500 italic">Tidak ada rincian material pada MO ini</p>`;

            const discHtml = hasIssue
              ? `<div class="p-2 rounded-lg bg-amber-950/40 border border-amber-500/40 text-[10px] text-amber-200 space-y-1">
                  <div class="flex items-center justify-between gap-1.5 flex-wrap">
                    <p class="font-bold text-amber-300">Material Diterima Sebagian (Maks Produksi: ${mo.effectiveCapacity}/${mo.targetUnits} unit):</p>
                    <button type="button"
                      data-complete-mo-receipt="${escapeHtml(recInfo.key)}"
                      data-mo-model-id="${escapeHtml(mo.modelId)}"
                      data-mo-number="${escapeHtml(mo.moNumber)}"
                      class="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[10px] transition">
                      ✓ Terima Penuh Semua
                    </button>
                  </div>
                  ${mo.discrepancies
                    .map(
                      (d) => `<p>• <span class="font-mono">${escapeHtml(d.code)}</span>: diterima ${d.actualReceived}/${d.expectedQty} pcs (maks ${d.maxUnitsForMat} unit)${d.shortage > 0 ? ` · kurang ${d.shortage} pcs` : ""}${d.note ? ` — "${escapeHtml(d.note)}"` : ""}</p>`
                    )
                    .join("")}
                </div>`
              : "";

            const rejText =
              mo.rejectUnits > 0
                ? `<span class="text-[10px] text-rose-300 font-mono">Reject -${mo.rejectUnits} (maks ${mo.effectiveCapacity})</span>`
                : "";

            return `<div class="p-2.5 rounded-xl bg-slate-900/95 border ${!isReceived ? "border-rose-500/45" : mo.completed ? "border-emerald-500/40" : hasIssue || hasReject ? "border-amber-500/45" : "border-slate-800"} space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-mono text-xs font-extrabold text-sky-300">${escapeHtml(mo.moNumber)}</span>
                    <span class="text-[10px] text-slate-400 font-mono">(${mo.date || "-"})</span>
                  </div>
                  <div class="flex items-center gap-1.5 flex-wrap mt-0.5">
                    ${recBadge}
                  </div>
                  <p class="text-[11px] text-slate-300 font-mono mt-0.5">
                    MO: <strong class="text-white">${mo.producedUnits}</strong> / ${mo.effectiveCapacity ?? mo.targetUnits} unit${hasIssue ? ` <span class="text-amber-300">(Target penuh: ${mo.targetUnits})</span>` : ""}
                  </p>
                  ${rejText}
                </div>
                <div class="flex flex-col items-end gap-1 shrink-0">
                  ${checkIcon}
                  <button type="button"
                    data-toggle-mo-receipt="${escapeHtml(recInfo.key)}"
                    class="px-2 py-1 rounded-lg text-[10px] font-bold border transition ${
                      isReceived
                        ? "bg-emerald-500/15 hover:bg-slate-800 text-emerald-300 border-emerald-500/40"
                        : "bg-sky-600 hover:bg-sky-500 text-white border-sky-400/40"
                    }">
                    ${isReceived ? "✓ Diterima" : "Terima Material"}
                  </button>
                </div>
              </div>
              ${discHtml}
              <details class="pt-1 border-t border-slate-800/70">
                <summary class="text-[10px] font-semibold text-cyan-300/90 cursor-pointer select-none hover:text-cyan-200">
                  Lihat & Cek Material (${mo.materials.length} jenis)
                </summary>
                <div class="mt-1.5 space-y-1 max-h-48 overflow-y-auto pr-1">
                  ${matRowsHtml}
                </div>
              </details>
            </div>`;
          })
          .join("")
      : `<div class="px-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800/80 text-[11px] text-slate-400">
          Belum ada MO aktif untuk model ini. Tambahkan MO melalui Manajemen MO.
        </div>`;
    const completedMoHtml = completedMoQueue.length ? `<details class="rounded-xl border border-emerald-500/25 bg-emerald-950/10 p-2"><summary class="cursor-pointer text-[11px] font-bold text-emerald-300">Arsip MO Selesai (${completedMoQueue.length})</summary><div class="mt-2 space-y-1">${completedMoQueue.map(mo => `<div class="flex items-center justify-between gap-2 rounded-lg bg-slate-900/80 px-2.5 py-2 text-[11px]"><span class="font-mono text-emerald-300">${escapeHtml(mo.moNumber)}</span><span class="text-slate-400">${escapeHtml(mo.date || "-")}</span><span class="text-emerald-300">✓ ${Number(mo.producedUnits || 0)} / ${Number(mo.targetUnits || 0)}</span></div>`).join("")}</div></details>` : "";
    const moListHtml = activeMoHtml + completedMoHtml;

    const tile = document.createElement("div");
    tile.className = "bg-slate-950/90 border border-slate-800/90 hover:border-cyan-500/35 rounded-2xl p-4 flex flex-col justify-between gap-3 transition";
    tile.innerHTML = `
      <div class="space-y-2.5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="font-bold text-white text-sm">${escapeHtml(m.name)}</p>
            <p class="text-[11px] text-slate-400">${escapeHtml(m.line || "Line Umum")} · Siklus #${m.cycle || 1} · ${modelBoms.length} BOM</p>
          </div>
          <span class="text-[11px] px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold shrink-0">
            Jadi: ${Number(m.currentStock || 0)}
          </span>
        </div>

        <div class="space-y-2">
          <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Stok & Progres per MO (${activeMoQueue.length} aktif)</p>
          ${moListHtml}
        </div>
      </div>

      <div class="flex items-center gap-1.5 flex-wrap pt-1">
        <button type="button" data-reset-id="${m.id}"
          class="flex-1 py-2 px-2.5 rounded-xl bg-slate-900 hover:bg-cyan-500/15 text-slate-300 hover:text-cyan-300 border border-slate-800 hover:border-cyan-500/35 text-xs font-semibold transition">
          ▷ Siklus
        </button>
        <button type="button" data-toggle-model="${m.id}"
          class="py-2 px-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 text-xs font-semibold transition">
          Nonaktifkan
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
  });

  // Render ALL Models (Active & Deactivated) in Registered Models Table
  state.models.forEach((m) => {
    const modelBoms = state.bomMaterials.filter((b) => b.modelId === m.id);
    const active = isModelActive(m);
    const statusBadge = active
      ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 text-[11px] font-bold">● Aktif</span>`
      : `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700 text-[11px] font-bold">○ Nonaktif</span>`;

    const toggleBtnLabel = active ? "Nonaktifkan" : "Aktifkan";
    const toggleBtnClass = active
      ? "bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700"
      : "bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border-emerald-500/35";

    const row = document.createElement("tr");
    row.className = active ? "hover:bg-slate-800/40 transition" : "bg-slate-950/60 opacity-75 hover:opacity-100 transition";
    row.innerHTML = `
      <td class="py-2.5 px-3 font-semibold text-white">${escapeHtml(m.name)}</td>
      <td class="py-2.5 px-3 whitespace-nowrap">${statusBadge}</td>
      <td class="py-2.5 px-3 text-slate-300">${escapeHtml(m.line || "Line Umum")}</td>
      <td class="py-2.5 px-3 text-cyan-300 font-semibold">#${m.cycle || 1}</td>
      <td class="py-2.5 px-3 text-indigo-300 font-semibold">${modelBoms.length} jenis material</td>
      <td class="py-2.5 px-3 font-mono tabular-nums">${Number(m.currentStock || 0)} unit</td>
      <td class="py-2.5 px-3 whitespace-nowrap space-x-1.5">
        <button type="button" data-toggle-model="${m.id}" class="text-xs px-2.5 py-1 rounded-lg border font-semibold transition ${toggleBtnClass}">
          ${toggleBtnLabel}
        </button>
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

  if (prevSelectedLog && activeModels.some((m) => m.id === prevSelectedLog)) logSelect.value = prevSelectedLog;
  if (prevSelectedBom && activeModels.some((m) => m.id === prevSelectedBom)) bomSelect.value = prevSelectedBom;
  if (prevSelectedMoFilter && (prevSelectedMoFilter === "ALL" || activeModels.some((m) => m.id === prevSelectedMoFilter))) {
    moModelFilter.value = prevSelectedMoFilter;
  }

  grid.querySelectorAll("[data-toggle-mo-receipt]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const recKey = btn.getAttribute("data-toggle-mo-receipt");
      const current = state.moReceiptStatus?.[recKey] || { received: false, receivedAt: null, partialNotes: {} };
      const nextReceived = !current.received;
      await saveMoReceiptInfo(recKey, {
        received: nextReceived,
        receivedAt: nextReceived ? formatCompactReportTimestamp(todayISO()) : null,
        partialNotes: current.partialNotes || {}
      });
      renderAll();
      showActionToast(
        nextReceived
          ? "Material MO ditandai SUDAH DITERIMA. Produksi MO kini terbuka."
          : "Status penerimaan MO dikembalikan ke BELUM DITERIMA (produksi terkunci).",
        nextReceived ? "success" : "warning"
      );
    });
  });

  grid.querySelectorAll(".mo-rec-qty-input").forEach((inp) => {
    inp.addEventListener("change", async () => {
      const recKey = inp.getAttribute("data-mo-rec-key");
      const matKey = inp.getAttribute("data-mo-mat-key");
      const expectedQty = Number(inp.getAttribute("data-mo-mat-expected") || 0);
      const val = Math.max(0, Number(inp.value || 0));
      const current = state.moReceiptStatus?.[recKey] || { received: false, receivedAt: null, partialNotes: {} };
      const pNotes = { ...(current.partialNotes || {}) };
      const existing = pNotes[matKey] || { receivedQty: expectedQty, note: "" };
      pNotes[matKey] = {
        receivedQty: val,
        note: existing.note || (val < expectedQty ? `Kurang ${expectedQty - val} pcs dari target MO` : "")
      };
      await saveMoReceiptInfo(recKey, { ...current, partialNotes: pNotes });
      renderAll();
    });
  });

  grid.querySelectorAll(".mo-rec-note-input").forEach((inp) => {
    inp.addEventListener("change", async () => {
      const recKey = inp.getAttribute("data-mo-rec-key");
      const matKey = inp.getAttribute("data-mo-mat-key");
      const current = state.moReceiptStatus?.[recKey] || { received: false, receivedAt: null, partialNotes: {} };
      const pNotes = { ...(current.partialNotes || {}) };
      const existing = pNotes[matKey] || { receivedQty: 0, note: "" };
      pNotes[matKey] = {
        receivedQty: existing.receivedQty,
        note: inp.value.trim()
      };
      await saveMoReceiptInfo(recKey, { ...current, partialNotes: pNotes });
      renderAll();
    });
  });

  grid.querySelectorAll("[data-complete-mo-receipt]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const recKey = btn.getAttribute("data-complete-mo-receipt");
      const moNumber = btn.getAttribute("data-mo-number");
      await saveMoReceiptInfo(recKey, {
        received: true,
        receivedAt: formatCompactReportTimestamp(todayISO()),
        partialNotes: {}
      });
      renderAll();
      showActionToast(`Material MO ${moNumber} diperbarui menjadi SUDAH DITERIMA PENUH (100%).`, "success");
    });
  });

  grid.querySelectorAll("[data-reset-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-reset-id");
      const target = state.models.find((item) => item.id === id);
      if (!target) return;
      target.cycle = Number(target.cycle || 1) + 1;
      target.cycleStartedAt = todayISO();
      target.currentStock = 0;
      await persistDoc("piptrack_models", target);
      renderAll();
    });
  });

  document.querySelectorAll("[data-toggle-model]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-toggle-model");
      const target = state.models.find((item) => item.id === id);
      if (!target) return;
      const nextActive = !isModelActive(target);
      target.active = nextActive;
      await persistDoc("piptrack_models", target);
      renderAll();
      showActionToast(
        nextActive
          ? `Model "${target.name}" diaktifkan kembali`
          : `Model "${target.name}" dinonaktifkan (disembunyikan dari Dashboard & Laporan)`,
        "info"
      );
    });
  });

  document.querySelectorAll("[data-del-model]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-model");
      const target = state.models.find((item) => item.id === id);
      if (!target) return;
      const ok = await openThemedConfirm({
        badge: "Konfirmasi Hapus Model",
        title: `Hapus Model "${target.name}"?`,
        message: `Model "${target.name}" akan diarsipkan dan disembunyikan dari pilihan input. Riwayat produksi, MO, dan BOM tetap disimpan agar tidak hilang.`
      });
      if (!ok) return;

      target.active = false;
      target.archivedAt = new Date().toISOString();
      await persistDoc("piptrack_models", target);
      renderAll();
      showActionToast(`Model "${target.name}" diarsipkan. Riwayat, MO, dan BOM tetap aman.`, "info");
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
  renderRejectSelectors();
  syncPrevStockFromSelectedModel();
}

function buildMoPrefixFromDate(dateStr) {
  const clean = String(dateStr || todayISO()).trim();
  const parts = clean.split("-");
  if (parts.length === 3 && parts[0].length >= 4) {
    const yy = parts[0].slice(-2);
    const mm = parts[1].padStart(2, "0");
    const dd = parts[2].padStart(2, "0");
    return `SCDDYN${yy}${mm}${dd}`;
  }
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `SCDDYN${yy}${mm}${dd}`;
}

function syncMoNumberPreview() {
  const dateVal = document.getElementById("mo-date")?.value || todayISO();
  const prefix = buildMoPrefixFromDate(dateVal);
  const prefixEl = document.getElementById("mo-prefix-display");
  const suffixEl = document.getElementById("mo-suffix");
  const hiddenEl = document.getElementById("mo-number");
  if (prefixEl) prefixEl.textContent = prefix;
  let suffix = String(suffixEl?.value || "").replace(/\D/g, "").slice(0, 4);
  if (suffixEl && suffixEl.value !== suffix) {
    const caret = Math.min(suffixEl.selectionStart ?? suffix.length, suffix.length);
    suffixEl.value = suffix;
    try { suffixEl.setSelectionRange(caret, caret); } catch (_) {}
  }
  if (hiddenEl) hiddenEl.value = suffix.length === 4 ? `${prefix}${suffix}` : "";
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

function openThemedConfirm({
  badge = "Konfirmasi Hapus Data",
  title = "Konfirmasi",
  message = "",
  confirmText = "Ya, Hapus",
  confirmTone = "rose"
}) {
  return new Promise((resolve) => {
    const modal = document.getElementById("app-confirm-modal");
    const badgeEl = document.getElementById("app-confirm-badge");
    const iconEl = document.getElementById("app-confirm-icon");
    const titleEl = document.getElementById("app-confirm-title");
    const msgEl = document.getElementById("app-confirm-message");
    const okBtn = document.getElementById("app-confirm-ok");
    const cancelBtn = document.getElementById("app-confirm-cancel");

    if (!modal || !titleEl || !msgEl || !okBtn || !cancelBtn) {
      resolve(window.confirm(message));
      return;
    }

    if (badgeEl) {
      badgeEl.textContent = badge;
      badgeEl.className = confirmTone === "cyan"
        ? "text-[10px] font-bold uppercase tracking-widest text-cyan-400 block"
        : "text-[10px] font-bold uppercase tracking-widest text-rose-400 block";
    }
    if (iconEl) {
      iconEl.className = confirmTone === "cyan"
        ? "w-10 h-10 rounded-2xl bg-cyan-500/15 border border-cyan-400/40 flex items-center justify-center text-cyan-300 shrink-0 font-extrabold text-base"
        : "w-10 h-10 rounded-2xl bg-rose-500/15 border border-rose-500/35 flex items-center justify-center text-rose-300 shrink-0 font-extrabold text-base";
      iconEl.textContent = confirmTone === "cyan" ? "↓" : "!";
    }
    okBtn.textContent = confirmText;
    okBtn.className = confirmTone === "cyan"
      ? "px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 via-cyan-500 to-emerald-500 hover:brightness-110 text-white text-xs font-bold shadow-lg shadow-cyan-600/25 transition"
      : "px-4 py-2 rounded-xl bg-gradient-to-r from-rose-600 to-rose-500 hover:brightness-110 text-white text-xs font-bold shadow-lg shadow-rose-600/20 transition";

    titleEl.textContent = title;
    msgEl.textContent = message;
    modal.style.display = "flex";
    modal.style.pointerEvents = "auto";
    modal.setAttribute("aria-hidden", "false");
    modal.classList.remove("hidden");

    const cleanup = (result) => {
      modal.classList.add("hidden");
      modal.style.display = "none";
      modal.style.pointerEvents = "none";
      modal.setAttribute("aria-hidden", "true");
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
    const prevVal = filterSel.value;
    filterSel.innerHTML = `<option value="">Pilih model</option>`;
    state.models.filter(m => m && m.active !== false).forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.name;
      filterSel.appendChild(opt);
    });
    const selected = state.models.some(m => String(m.id) === String(prevVal)) ? prevVal : (state.models.find(m => m && m.active !== false)?.id || "");
    filterSel.value = selected;
  }

  const activeFilterId = filterSel ? filterSel.value : modelFilterVal;
  const selectedModel = state.models.find(m => String(m.id) === String(activeFilterId));
  const selectedLabel = document.getElementById("bom-selected-model-label");
  if (selectedLabel) selectedLabel.textContent = selectedModel ? `Model dipilih: ${selectedModel.name}` : "Pilih model untuk melihat materialnya.";

  const filtered = state.bomMaterials.filter((b) => {
    if (!activeFilterId || String(b.modelId) !== String(activeFilterId)) return false;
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
    if (!activeFilterId || String(m.id) !== String(activeFilterId)) return;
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

  filtered.filter(b => !activeFilterId || String(b.modelId) === String(activeFilterId)).forEach((b) => {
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

  if (!activeFilterId) {
    container.innerHTML = `<div class="p-6 text-center rounded-2xl bg-slate-950/70 border border-slate-800 text-xs text-slate-400">Tambahkan atau aktifkan model terlebih dahulu untuk melihat BOM.</div>`;
    return;
  }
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


function renderRejectSelectors() {
  const modelSel = document.getElementById("reject-model-select");
  const moSel = document.getElementById("reject-mo-select");
  const matSel = document.getElementById("reject-material-select");
  if (!modelSel || !moSel || !matSel) return;

  const prevModel = modelSel.value;
  modelSel.innerHTML = "";

  const modelsToUse = getActiveModels().length ? getActiveModels() : state.models;
  modelsToUse.forEach((m) => {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = `${m.name} (${m.line || "Umum"})`;
    modelSel.appendChild(opt);
  });

  if (prevModel && modelsToUse.some((m) => m.id === prevModel)) {
    modelSel.value = prevModel;
  }

  updateRejectDependentDropdowns();
}

function updateRejectDependentDropdowns() {
  const modelId = document.getElementById("reject-model-select")?.value;
  const moSel = document.getElementById("reject-mo-select");
  const matSel = document.getElementById("reject-material-select");
  if (!moSel || !matSel) return;

  const prevMo = moSel.value;
  const prevMat = matSel.value;

  moSel.innerHTML = "";
  const seenMos = new Map();
  state.moList
    .filter((m) => m.modelId === modelId)
    .forEach((m) => {
      if (!seenMos.has(m.moNumber)) {
        seenMos.set(m.moNumber, m.date || "");
      }
    });

  if (!seenMos.size) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Belum ada MO pada model ini";
    moSel.appendChild(opt);
  } else {
    seenMos.forEach((dt, moNum) => {
      const opt = document.createElement("option");
      opt.value = moNum;
      opt.textContent = `${moNum} (${dt})`;
      moSel.appendChild(opt);
    });
    if (prevMo && seenMos.has(prevMo)) moSel.value = prevMo;
  }

  matSel.innerHTML = "";
  const modelBoms = state.bomMaterials.filter((b) => b.modelId === modelId);
  if (!modelBoms.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Belum ada material BOM pada model ini";
    matSel.appendChild(opt);
  } else {
    modelBoms.forEach((b) => {
      const opt = document.createElement("option");
      opt.value = b.id;
      opt.textContent = `[${b.code}] ${b.name}`;
      matSel.appendChild(opt);
    });
    if (prevMat && modelBoms.some((b) => b.id === prevMat)) matSel.value = prevMat;
  }
}

function renderRejectList() {
  const container = document.getElementById("reject-cards-list");
  if (!container) return;
  const statusFilter = document.getElementById("reject-status-filter")?.value || "ALL";
  container.innerHTML = "";

  const filtered = (state.rejects || []).filter((r) => {
    if (statusFilter === "PENDING") return !r.exchanged;
    if (statusFilter === "EXCHANGED") return !!r.exchanged;
    return true;
  });

  if (!filtered.length) {
    container.innerHTML = `<div class="col-span-full p-6 text-center rounded-2xl bg-slate-950/80 border border-slate-800 text-xs text-slate-400">
      Belum ada data material reject pada filter ini.
    </div>`;
    return;
  }

  filtered.forEach((r) => {
    const isExchanged = !!r.exchanged;
    const card = document.createElement("div");
    card.className = isExchanged
      ? "rounded-2xl bg-slate-950/90 border border-emerald-500/35 p-4 flex flex-col justify-between gap-3 transition"
      : "rounded-2xl bg-rose-950/20 border border-rose-500/45 p-4 flex flex-col justify-between gap-3 transition";

    const statusBadge = isExchanged
      ? `<span class="px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[11px] font-bold">✓ Sudah Ditukarkan</span>`
      : `<span class="px-2.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[11px] font-bold">⛔ Belum Ditukarkan (Produksi MO Terkunci)</span>`;

    card.innerHTML = `
      <div class="space-y-2">
        <div class="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <span class="font-mono text-xs text-slate-400">${escapeHtml(r.date)}</span>
            <h4 class="text-sm font-extrabold text-white mt-0.5">
              Model ${escapeHtml(r.modelName)} · <span class="font-mono text-sky-300">${escapeHtml(r.moNumber)}</span>
            </h4>
          </div>
          ${statusBadge}
        </div>

        <div class="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1 text-xs">
          <p class="text-slate-200 font-semibold">
            <span class="font-mono text-indigo-300">[${escapeHtml(r.materialCode)}]</span> ${escapeHtml(r.materialName)}
            <span class="ml-1.5 font-mono text-amber-300 font-bold">(${Number(r.qty || 1)} pcs)</span>
          </p>
          <p class="text-slate-400">Catatan: <span class="text-slate-200">${escapeHtml(r.note || "-")}</span></p>
          ${isExchanged && r.exchangedAt ? `<p class="text-[11px] text-emerald-300 font-mono">Ditukarkan pada: ${escapeHtml(r.exchangedAt)}</p>` : ""}
        </div>
      </div>

      <div class="flex items-center justify-end gap-2 pt-1">
        <button type="button" data-exchange-reject="${escapeHtml(r.id)}"
          class="flex-1 py-2 px-3 rounded-xl text-xs font-bold border transition ${
            isExchanged
              ? "bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-700"
              : "bg-gradient-to-r from-emerald-600 to-cyan-600 hover:brightness-110 text-white border-emerald-400/30 shadow-md shadow-emerald-600/20"
          }">
          ${isExchanged ? "Batalkan Status Tukar" : "✓ Material Sudah Ditukarkan"}
        </button>
        <button type="button" data-del-reject="${escapeHtml(r.id)}"
          class="py-2 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/35 text-xs font-bold transition">
          Hapus
        </button>
      </div>
    `;
    container.appendChild(card);
  });

  container.querySelectorAll("[data-exchange-reject]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-exchange-reject");
      const target = state.rejects.find((item) => item.id === id);
      if (!target) return;
      target.exchanged = !target.exchanged;
      target.exchangedAt = target.exchanged ? formatCompactReportTimestamp(todayISO()) : null;
      await persistDoc("piptrack_rejects", target);
      renderAll();
      showActionToast(
        target.exchanged
          ? `Material [${target.materialCode}] ditandai SUDAH DITUKARKAN. Produksi MO ${target.moNumber} dibuka kembali!`
          : `Status penukaran dibatalkan. Produksi MO ${target.moNumber} kembali terkunci.`,
        target.exchanged ? "success" : "warning"
      );
    });
  });

  container.querySelectorAll("[data-del-reject]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-reject");
      const target = state.rejects.find((item) => item.id === id);
      if (!target) return;
      const ok = await openThemedConfirm({
        badge: "Konfirmasi Hapus Reject",
        title: `Hapus Data Reject [${target.materialCode}]?`,
        message: `Data material reject pada Model ${target.modelName} (${target.moNumber}) akan dihapus permanen.`
      });
      if (!ok) return;
      state.rejects = state.rejects.filter((item) => item.id !== id);
      await deleteDocCloud("piptrack_rejects", id);
      renderAll();
      showActionToast("Data material reject berhasil dihapus", "info");
    });
  });
}

let activeMoModalGroupKey = null;
let moArchiveViewActive = false;
let moInactiveViewActive = false;

function getMoEntryCycle(entry) {
  if (Number(entry?.cycle) > 0) return Number(entry.cycle);
  const model = resolveModelForMo(entry);
  const activeCycle = Number(model?.cycle || 1);
  if (activeCycle <= 1) return 1;
  let cycleStart = String(model?.cycleStartedAt || "");
  if (!cycleStart) {
    const cycleLogs = (state.logs || []).filter((log) => String(log.modelId) === String(model.id) && Number(log.cycle || 1) === activeCycle && log.date);
    cycleStart = cycleLogs.map((log) => String(log.date)).sort()[0] || todayISO();
  }
  return String(entry?.date || "") >= cycleStart ? activeCycle : Math.max(1, activeCycle - 1);
}

function getActiveCycleMoRows() {
  return (state.moList || []).filter((entry) => {
    const model = resolveModelForMo(entry);
    return !!model && isModelActive(model) && getMoEntryCycle({ ...entry, modelId: model.id }) === Number(model.cycle || 1);
  });
}

function buildMoGroups(rows) {
  const groupMap = new Map();
  rows.forEach((m) => {
    const moNum = String(m.moNumber || "").trim();
    const linkedModel = resolveModelForMo(m);
    const canonicalModelId = linkedModel?.id || m.modelId;
    const canonicalModelName = linkedModel?.name || m.modelName || "Model";
    const mKey = String(canonicalModelId || canonicalModelName || "");
    const cycle = getMoEntryCycle({ ...m, modelId: canonicalModelId });
    const gKey = `${m.date || ""}__${moNum}__${mKey}__C${cycle}`;
    const targetUnits = getMoProductTargetUnits(m);

    if (!groupMap.has(gKey)) {
      groupMap.set(gKey, {
        groupKey: gKey,
        date: m.date || "-",
        moNumber: moNum,
        modelId: canonicalModelId,
        modelName: canonicalModelName,
        cycle,
        targetUnits,
        note: m.note || "",
        items: []
      });
    }
    const grp = groupMap.get(gKey);
    if (targetUnits > grp.targetUnits) grp.targetUnits = targetUnits;
    if (!grp.note && m.note) grp.note = m.note;
    grp.items.push(m);
  });
  return Array.from(groupMap.values());
}

function openMoMaterialsModal(groupKey) {
  const modal = document.getElementById("mo-materials-modal");
  const titleEl = document.getElementById("mo-modal-title");
  const subEl = document.getElementById("mo-modal-subtitle");
  const listEl = document.getElementById("mo-modal-materials-list");
  if (!modal || !titleEl || !subEl || !listEl) return;

  const filterDate = document.getElementById("mo-filter-date")?.value || "";
  const inactiveModelRows = (state.moList || []).filter(entry => {
    const model = resolveModelForMo(entry);
    return model && !isModelActive(model);
  });
  const activeModelRows = (state.moList || []).filter(entry => {
    const model = resolveModelForMo(entry);
    return model && isModelActive(model);
  });
  const baseRows = moInactiveViewActive
    ? inactiveModelRows
    : moArchiveViewActive ? activeModelRows.filter(entry => !getActiveCycleMoRows().includes(entry)) : getActiveCycleMoRows();
  const rows = filterDate ? baseRows.filter((m) => m.date === filterDate) : baseRows;
  const groups = buildMoGroups(rows);
  const grp = groups.find((g) => g.groupKey === groupKey) || buildMoGroups(state.moList).find((g) => g.groupKey === groupKey);

  if (!grp) {
    closeMoMaterialsModal();
    return;
  }

  activeMoModalGroupKey = groupKey;
  titleEl.textContent = `${grp.moNumber} · Model ${grp.modelName}`;
  subEl.textContent = `Tanggal: ${grp.date} · Target: ${grp.targetUnits.toLocaleString("id-ID")} unit · ${grp.items.length} jenis material${grp.note ? ` · "${grp.note}"` : ""}`;

  listEl.innerHTML = grp.items
    .map((m) => {
      const ratio = Math.max(1, Number(m.usagePerUnit || 1));
      const addedQty = Number(m.qty || 0);
      const moInputQty = m.moInputQty !== undefined && m.moInputQty !== null ? Number(m.moInputQty) : addedQty;
      const ratioNote = ratio > 1 ? ` (${moInputQty}×${ratio})` : "";
      return `
        <div class="p-3 rounded-2xl bg-slate-950/95 border border-slate-800 flex items-center justify-between gap-2.5">
          <div class="min-w-0 space-y-0.5">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="font-mono text-xs font-extrabold text-indigo-300 bg-indigo-500/10 border border-indigo-500/30 px-2 py-0.5 rounded-md break-all">${escapeHtml(m.materialCode)}</span>
              <span class="font-mono text-xs font-bold text-emerald-400">+${addedQty} pcs${ratioNote}</span>
            </div>
            <p class="text-xs font-semibold text-slate-200 break-words">${escapeHtml(m.materialName)}</p>
          </div>
          <button type="button" data-del-mo-item="${escapeHtml(m.id)}"
            class="shrink-0 text-xs px-2.5 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/35 font-semibold transition">
            Hapus
          </button>
        </div>
      `;
    })
    .join("");

  listEl.querySelectorAll("[data-del-mo-item]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-mo-item");
      const target = state.moList.find((item) => item.id === id);
      if (!target) return;
      const addedQty = Number(target.qty || 0);
      const ok = await openThemedConfirm({
        title: `Hapus Material ${target.materialCode}?`,
        message: `Material [${target.materialCode}] ${target.materialName} (+${addedQty} pcs) pada ${target.moNumber} akan dihapus dan stok dikurangi ${addedQty} pcs.`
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
      const remainingInGroup = state.moList.some((item) =>
        item.moNumber === target.moNumber && item.modelId === target.modelId && item.date === target.date
      );
      if (remainingInGroup) openMoMaterialsModal(groupKey);
      else closeMoMaterialsModal();
      showActionToast(`Material ${target.materialCode} dihapus & stok dikembalikan -${addedQty} pcs`, "info");
    });
  });

  const delAllBtn = document.getElementById("mo-modal-delete-all-btn");
  if (delAllBtn) {
    delAllBtn.onclick = async () => {
      const ok = await openThemedConfirm({
        title: `Hapus Seluruh MO ${grp.moNumber} (${grp.modelName})?`,
        message: `Seluruh ${grp.items.length} jenis material pada MO ${grp.moNumber} Model ${grp.modelName} akan dihapus dan stok masing-masing material dikembalikan seperti semula.`
      });
      if (!ok) return;

      for (const target of grp.items) {
        const addedQty = Number(target.qty || 0);
        const linkedBom = state.bomMaterials.find(
          (b) => (target.bomId && b.id === target.bomId) || (b.modelId === target.modelId && b.code === target.materialCode)
        );
        if (linkedBom) {
          linkedBom.stock = Math.max(0, Number(linkedBom.stock || 0) - addedQty);
          await persistDoc("piptrack_bom_materials", linkedBom);
        }
        await deleteDocCloud("piptrack_mo_list", target.id);
      }

      const idsToRemove = new Set(grp.items.map((x) => x.id));
      state.moList = state.moList.filter((item) => !idsToRemove.has(item.id));
      closeMoMaterialsModal();
      renderAll();
      showActionToast(`MO ${grp.moNumber} (${grp.modelName}) berhasil dihapus`, "info");
    };
  }

  modal.classList.remove("hidden");
}

function closeMoMaterialsModal() {
  activeMoModalGroupKey = null;
  document.getElementById("mo-materials-modal")?.classList.add("hidden");
}


let moManagerReturnTab = "dashboard";
function openMoManagementModal(view = "add") {
  const panel = document.getElementById("tab-mo-list");
  const addCard = document.getElementById("mo-add-card");
  const listCard = document.getElementById("mo-list-card");
  if (!panel || !addCard || !listCard) return;
  const visibleTab = [...document.querySelectorAll(".tab-panel")].find(el => !el.classList.contains("hidden") && el.id !== "tab-mo-list");
  if (visibleTab) moManagerReturnTab = visibleTab.id.replace("tab-", "");
  else if (!moManagerReturnTab || moManagerReturnTab === "mo-list") moManagerReturnTab = "dashboard";
  panel.classList.remove("hidden");
  panel.classList.add("fixed", "inset-2", "sm:inset-6", "z-[80]", "overflow-y-auto", "rounded-2xl", "bg-[#060a12]", "border", "border-sky-500/40", "shadow-2xl", "p-2", "sm:p-4");
  panel.setAttribute("role", "dialog"); panel.setAttribute("aria-modal", "true");
  addCard.classList.toggle("hidden", view !== "add");
  listCard.classList.toggle("hidden", view !== "list");
  const closeId = "mo-manager-modal-close";
  let close = document.getElementById(closeId);
  if (!close) {
    close = document.createElement("button"); close.id = closeId; close.type = "button";
    close.addEventListener("click", closeMoManagementModal);
    panel.prepend(close);
  }
  close.textContent = "✕ Tutup";
  close.className = "sticky top-0 ml-auto z-10 block mb-2 px-4 py-2 rounded-xl bg-slate-800 border border-slate-600 text-white text-xs font-bold";
  document.body.classList.add("drawer-open");
}
function closeMoManagementModal() {
  const panel = document.getElementById("tab-mo-list");
  if (!panel) return;
  panel.classList.add("hidden");
  panel.classList.remove("fixed", "inset-2", "sm:inset-6", "z-[80]", "overflow-y-auto", "rounded-2xl", "bg-[#060a12]", "border", "border-sky-500/40", "shadow-2xl", "p-2", "sm:p-4");
  panel.removeAttribute("role"); panel.removeAttribute("aria-modal");
  document.getElementById("mo-manager-modal-close")?.remove();
  document.getElementById("mo-add-card")?.classList.remove("hidden");
  document.getElementById("mo-list-card")?.classList.add("hidden");
  document.body.classList.remove("drawer-open");
  switchTab("mo-list");
}

function renderMoList() {
  const container = document.getElementById("mo-grouped-list");
  if (!container) return;
  const filterDate = document.getElementById("mo-filter-date")?.value || "";
  const clearBtn = document.getElementById("mo-clear-date-btn");
  if (clearBtn) {
    if (filterDate) clearBtn.classList.remove("hidden");
    else clearBtn.classList.add("hidden");
  }

  container.innerHTML = "";
  const activeModelRows = (state.moList || []).filter(entry => {
    const model = resolveModelForMo(entry);
    return model && isModelActive(model);
  });
  const allActiveRows = getActiveCycleMoRows();
  const archivedRows = activeModelRows.filter((entry) => !allActiveRows.includes(entry));
  const inactiveRows = (state.moList || []).filter(entry => {
    const model = resolveModelForMo(entry);
    return model && !isModelActive(model);
  });
  const label = document.getElementById("mo-cycle-view-label");
  const tools = document.getElementById("mo-archive-tools");
  const toggle = document.getElementById("mo-archive-toggle");
  const inactiveToggle = document.getElementById("mo-inactive-toggle");
  if (label) label.textContent = moInactiveViewActive ? "MO model nonaktif" : moArchiveViewActive ? "Arsip siklus sebelumnya" : "Siklus aktif";
  if (tools) tools.classList.toggle("hidden", !(moArchiveViewActive || moInactiveViewActive));
  if (toggle) toggle.textContent = moArchiveViewActive ? "← Kembali ke MO Aktif" : `▣ Arsip MO (${archivedRows.length})`;
  if (inactiveToggle) {
    inactiveToggle.textContent = moInactiveViewActive ? `← Kembali ke MO Aktif` : `◉ MO Nonaktif (${inactiveRows.length})`;
    inactiveToggle.classList.toggle("bg-rose-500/15", moInactiveViewActive);
    inactiveToggle.classList.toggle("text-rose-200", moInactiveViewActive);
  }
  const cycleSelect = document.getElementById("mo-archive-cycle-filter");
  if (cycleSelect) {
    const current = cycleSelect.value || "all";
    const cycles = [...new Set(archivedRows.map(getMoEntryCycle))].sort((a,b) => b-a);
    cycleSelect.innerHTML = `<option value="all">Semua siklus lama</option>` + cycles.map(c => `<option value="${c}">Siklus #${c}</option>`).join("");
    cycleSelect.value = cycles.includes(Number(current)) ? current : "all";
  }
  const search = (document.getElementById("mo-archive-search")?.value || "").trim().toLowerCase();
  const cycleFilter = cycleSelect?.value || "all";
  let baseRows = moInactiveViewActive ? inactiveRows : moArchiveViewActive ? archivedRows : allActiveRows;
  if (moArchiveViewActive && cycleFilter !== "all") baseRows = baseRows.filter(entry => getMoEntryCycle(entry) === Number(cycleFilter));
  if ((moArchiveViewActive || moInactiveViewActive) && search) baseRows = baseRows.filter(entry => [entry.moNumber, entry.modelName, entry.date, entry.materialCode, entry.materialName].some(value => String(value || "").toLowerCase().includes(search)));
  const rows = filterDate ? baseRows.filter((m) => m.date === filterDate) : baseRows;
  const groups = buildMoGroups(rows);

  if (!groups.length) {
    container.innerHTML = `<div class="p-6 text-center rounded-2xl bg-slate-950/75 border border-slate-800 text-xs text-slate-400">
      Belum ada data MO terdaftar${filterDate ? ` pada tanggal ${escapeHtml(filterDate)}` : ""}.
    </div>`;
    return;
  }

  // Group compact MO cards by Model so user sees MO per Model cleanly without a long material table
  const byModel = new Map();
  groups.forEach((grp) => {
    const mKey = grp.modelName || grp.modelId || "Umum";
    if (!byModel.has(mKey)) byModel.set(mKey, []);
    byModel.get(mKey).push(grp);
  });

  byModel.forEach((modelGroups, modelName) => {
    const modelSection = document.createElement("div");
    modelSection.className = "rounded-2xl bg-slate-950/90 border border-slate-800/90 overflow-hidden shadow-md";

    const moRowsHtml = modelGroups
      .map(
        (grp) => `
        <div class="p-3.5 sm:px-4 flex items-center justify-between gap-3 border-t border-slate-800/80 first:border-t-0 hover:bg-slate-900/60 transition">
          <div class="min-w-0 space-y-1">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="font-mono text-xs sm:text-sm font-extrabold text-sky-300">${escapeHtml(grp.moNumber)}</span>
              <span class="text-[11px] font-mono text-slate-400">${escapeHtml(grp.date)}</span>
              <span class="px-1.5 py-0.5 rounded-md bg-slate-800 text-slate-300 text-[10px]">Siklus #${grp.cycle}</span>
              <span class="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono font-bold text-[11px]">
                Target: ${grp.targetUnits.toLocaleString("id-ID")} unit
              </span>
            </div>
            ${grp.note ? `<p class="text-[11px] text-slate-400 truncate">${escapeHtml(grp.note)}</p>` : ""}
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button type="button" data-open-mo-group="${escapeHtml(grp.groupKey)}"
              class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 border border-sky-500/35 text-xs font-bold transition">
              <span>Buka</span>
              <span class="px-1.5 py-0.2 rounded-md bg-sky-500/20 text-[10px] font-mono text-cyan-200">${grp.items.length}</span>
            </button>
          </div>
        </div>
      `
      )
      .join("");

    modelSection.innerHTML = `
      <div class="px-4 py-2.5 bg-gradient-to-r from-slate-900 via-slate-900 to-sky-950/40 border-b border-slate-800 flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="w-2 h-2 rounded-full bg-sky-400 shrink-0"></span>
          <h4 class="text-xs sm:text-sm font-extrabold text-white tracking-tight">Model ${escapeHtml(modelName)}</h4>
        </div>
        <span class="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30">
          ${modelGroups.length} MO
        </span>
      </div>
      <div>${moRowsHtml}</div>
    `;
    container.appendChild(modelSection);
  });

  container.querySelectorAll("[data-open-mo-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const gKey = btn.getAttribute("data-open-mo-group");
      openMoMaterialsModal(gKey);
    });
  });
}

let historyVisibleCount = 10;
let historyShowAll = false;
let historyShowInactive = false;
function renderHistory() {
  const host = document.getElementById("history-tbody");
  if (!host) return;
  const searchInput = document.getElementById("history-search");
  const query = (searchInput?.value || "").toLowerCase().trim();
  const allLogs = [...(state.logs || [])].filter(l => {
    if (!l || !l.date) return false;
    const model = resolveModelForMo(l);
    return historyShowInactive ? !!model && !isModelActive(model) : !model || isModelActive(model);
  });
  const sortLogs = (items) => items.sort((a,b) => String(b.date || "").localeCompare(String(a.date || "")) || String(b.createdAt || b.id || "").localeCompare(String(a.createdAt || a.id || "")));
  const matchesQuery = (l) => {
    const materials = (l.deductions || []).map(d => `${d.code} ${d.name}`).join(" ").toLowerCase();
    const displayDate = piptrackFormatDateDisplay(l.date || "").toLowerCase();
    return !query || String(l.modelName || "").toLowerCase().includes(query) || String(l.date || "").toLowerCase().includes(query) || displayDate.includes(query) || materials.includes(query) || String(l.cycle || "").includes(query);
  };
  const today = todayISO();
  let displayGroups = [];
  let filtered = [];
  const showingAll = historyShowAll || !!query;

  if (showingAll) {
    filtered = sortLogs(allLogs.filter(matchesQuery));
    const visible = filtered.slice(0, historyVisibleCount);
    displayGroups = [{ title: query ? "Hasil Pencarian Riwayat" : "Semua Riwayat Transaksi", subtitle: `${filtered.length} transaksi tersimpan`, items: visible }];
  } else {
    // Ringkasan dihitung per model: seluruh transaksi hari ini ditambah
    // seluruh transaksi pada tanggal produksi terakhir sebelum hari ini.
    const byModel = new Map();
    allLogs.forEach(log => {
      const key = String(log.modelId || log.modelName || "unknown");
      if (!byModel.has(key)) byModel.set(key, []);
      byModel.get(key).push(log);
    });
    for (const [key, modelLogs] of byModel.entries()) {
      const todayLogs = sortLogs(modelLogs.filter(l => l.date === today));
      const earlierDates = modelLogs.map(l => String(l.date)).filter(d => d < today).sort((a,b) => b.localeCompare(a));
      const previousDate = earlierDates[0] || null;
      const previousLogs = previousDate ? sortLogs(modelLogs.filter(l => String(l.date) === previousDate)) : [];
      const selected = [...todayLogs, ...previousLogs];
      if (selected.length) {
        const modelName = getMoDisplayModelName(selected[0]) || selected[0].modelName || modelLogs[0].modelName || "Model";
        displayGroups.push({ key, modelName, todayLogs, previousDate, previousLogs });
      }
    }
    displayGroups.sort((a,b) => String(a.modelName || "").localeCompare(String(b.modelName || ""), "id"));
    filtered = displayGroups.flatMap(g => [...(g.todayLogs || []), ...(g.previousLogs || [])]);
  }

  const renderLogCard = (l) => {
    const production = l.manualOverride !== null && l.manualOverride !== undefined ? Number(l.manualOverride) : Number(l.production || 0);
    const materialHtml = (l.deductions || []).length ? l.deductions.map(d => `<span class="inline-flex mr-1 mb-1 px-2 py-1 rounded-lg bg-slate-800 text-[10px] font-mono text-amber-300">${escapeHtml(d.code)}: -${Number(d.usedQty || 0)}</span>`).join("") : `<span class="text-xs text-slate-500">Tidak ada pemakaian material</span>`;
    const linkedModel = state.models.find(model => (l.modelId && String(model.id) === String(l.modelId)) || (!l.modelId && String(model.name) === String(l.modelName)));
    const inactiveBadge = linkedModel && !isModelActive(linkedModel) ? `<span class="ml-1 inline-flex px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/25 text-[9px] font-bold">MODEL NONAKTIF</span>` : "";
    return `<article class="rounded-xl border border-slate-800 bg-slate-950/60 p-3"><div class="flex items-center justify-between gap-3"><div class="min-w-0"><h3 class="text-sm font-bold text-white truncate">${escapeHtml(getMoDisplayModelName(l))}${inactiveBadge}</h3><p class="text-[11px] text-slate-400 mt-0.5">${escapeHtml(piptrackFormatDateDisplay(l.date || "") || l.date || "-")} · Siklus #${Number(l.cycle || 1)}</p></div><div class="flex items-center gap-2 shrink-0"><span class="font-mono text-sm font-bold text-emerald-300">+${production}</span><button type="button" data-del-log="${escapeHtml(l.id)}" class="text-xs px-2.5 py-1.5 rounded-lg bg-rose-500/15 text-rose-300 border border-rose-500/35 font-bold">Hapus</button></div></div><div class="grid grid-cols-3 gap-2 mt-2"><div class="rounded-lg bg-slate-900 p-2"><p class="text-[10px] text-slate-500">Stok awal</p><p class="font-mono text-xs text-white">${Number(l.prevStock || 0)}</p></div><div class="rounded-lg bg-slate-900 p-2"><p class="text-[10px] text-slate-500">Stok akhir</p><p class="font-mono text-xs text-white">${Number(l.todayStock || 0)}</p></div><div class="rounded-lg bg-slate-900 p-2"><p class="text-[10px] text-slate-500">Shipped / Damaged</p><p class="font-mono text-xs text-white">${Number(l.shipped || 0)} / ${Number(l.damaged || 0)}</p></div></div><details class="mt-2 group"><summary class="cursor-pointer text-[11px] font-semibold text-cyan-300 select-none">Lihat rincian material <span class="text-slate-500 group-open:hidden">＋</span><span class="text-slate-500 hidden group-open:inline">−</span></summary><div class="pt-2">${materialHtml}</div></details></article>`;
  };

  if (!filtered.length) {
    host.innerHTML = `<div class="py-8 px-4 text-center text-xs text-slate-500">Belum ada riwayat transaksi produksi.</div>`;
  } else if (showingAll) {
    host.innerHTML = `<section class="space-y-2"><div class="flex items-center justify-between gap-2 px-1"><h3 class="text-xs font-bold text-cyan-300">${query ? "Hasil Pencarian Riwayat" : "Semua Riwayat Transaksi"}</h3><span class="text-[10px] text-slate-500">${filtered.length} transaksi</span></div>${displayGroups[0].items.map(renderLogCard).join("")}</section>`;
  } else {
    host.innerHTML = displayGroups.map(group => {
      const todayHtml = group.todayLogs.length ? `<div class="space-y-2"><div class="flex items-center gap-2 px-1"><span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span><h4 class="text-[11px] font-bold text-emerald-300">Produksi Hari Ini · ${escapeHtml(piptrackFormatDateDisplay(today) || today)}</h4></div>${group.todayLogs.map(renderLogCard).join("")}</div>` : "";
      const previousHtml = group.previousLogs.length ? `<div class="space-y-2"><div class="flex items-center gap-2 px-1"><span class="w-1.5 h-1.5 rounded-full bg-sky-400"></span><h4 class="text-[11px] font-bold text-sky-300">Produksi Terakhir Sebelumnya · ${escapeHtml(piptrackFormatDateDisplay(group.previousDate) || group.previousDate)}</h4></div>${group.previousLogs.map(renderLogCard).join("")}</div>` : "";
      return `<section class="rounded-2xl border border-slate-800 bg-slate-900/40 p-3 space-y-3"><div class="flex items-center justify-between gap-2"><h3 class="text-xs font-extrabold text-white">${escapeHtml(group.modelName)}</h3><span class="text-[10px] text-slate-500">${group.todayLogs.length + group.previousLogs.length} transaksi</span></div>${todayHtml}${previousHtml}</section>`;
    }).join("");
  }

  const more = document.getElementById("history-load-more");
  if (more) {
    more.classList.toggle("hidden", !showingAll || filtered.length <= historyVisibleCount);
    more.textContent = `Muat lainnya (${Math.max(0, filtered.length-historyVisibleCount)})`;
  }
  const toggleInactive = document.getElementById("history-show-inactive");
  if (toggleInactive) {
    toggleInactive.textContent = historyShowInactive ? "← Kembali ke Riwayat Aktif" : "Riwayat Model Nonaktif";
    toggleInactive.classList.toggle("bg-rose-500/15", historyShowInactive);
  }
  const toggleAll = document.getElementById("history-show-all");
  if (toggleAll) {
    toggleAll.textContent = historyShowAll ? "Tampilkan Ringkasan" : "Lihat Semua Riwayat";
    toggleAll.classList.toggle("bg-cyan-500/15", historyShowAll);
    toggleAll.classList.toggle("text-cyan-200", historyShowAll);
  }

  host.querySelectorAll("[data-del-log]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const logId = btn.getAttribute("data-del-log");
      const target = state.logs.find(item => item.id === logId);
      if (!target) return;
      const effectiveProd = target.manualOverride !== null && target.manualOverride !== undefined ? Number(target.manualOverride) : Number(target.production || 0);
      const dedInfo = (target.deductions || []).length ? target.deductions.map(d => `${d.code} (+${Number(d.usedQty || 0)} pcs)`).join(", ") : "tidak ada pemotongan BOM";
      const ok = await openThemedConfirm({ badge:"Konfirmasi Hapus Transaksi", title:`Hapus Transaksi ${target.modelName} (${target.date})?`, message:`Hasil produksi (+${effectiveProd} unit) akan dihapus. Stok barang jadi model akan dikembalikan ke ${Number(target.prevStock || 0)} unit dan stok material BOM (${dedInfo}) akan dikembalikan seperti semula.` });
      if (!ok) return;
      if (Array.isArray(target.deductions)) for (const d of target.deductions) {
        const bomItem = state.bomMaterials.find(b => (d.bomId && b.id === d.bomId) || (b.modelId === target.modelId && b.code === d.code));
        if (bomItem) { bomItem.stock = Number(bomItem.stock || 0) + Number(d.usedQty || 0); await persistDoc("piptrack_bom_materials", bomItem); }
      }
      state.logs = state.logs.filter(item => item.id !== logId);
      await deleteDocCloud("piptrack_logs", logId);
      const model = state.models.find(m => m.id === target.modelId || m.name === target.modelName);
      if (model) {
        const remainingModelLogs = state.logs.filter(l => l.modelId === model.id && Number(l.cycle || 1) === Number(model.cycle || 1));
        model.currentStock = remainingModelLogs.length > 0
          ? Number(remainingModelLogs[0].todayStock ?? target.prevStock ?? 0)
          : Number(target.prevStock || 0);
        await persistDoc("piptrack_models", model);
      }
      renderAll(); showActionToast(`Transaksi ${target.modelName} dihapus & seluruh stok dikembalikan seperti semula!`);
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

  const activeModels = getActiveModels();
  const inactiveModelIds = new Set(state.models.filter((m) => !isModelActive(m)).map((m) => m.id));
  const inactiveModelNames = new Set(state.models.filter((m) => !isModelActive(m)).map((m) => m.name));

  const modelOrder = [];
  const seenModelKeys = new Set();
  activeModels.forEach((m) => {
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
        });
        inp.addEventListener("blur", () => renderReport());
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

const REPORT_COLOR_THEMES = {
  original: { banner: ["#f59e0b", "#ea580c", "#0284c7"], accent: ["#2563eb", "#06b6d4", "#10b981"], border: "rgba(56,189,248,0.35)", glow: "rgba(6,182,212,0.16)" },
  emerald: { banner: ["#059669", "#0d9488", "#0e7490"], accent: ["#047857", "#10b981", "#2dd4bf"], border: "rgba(52,211,153,0.38)", glow: "rgba(16,185,129,0.17)" },
  purple: { banner: ["#7c3aed", "#9333ea", "#4f46e5"], accent: ["#6d28d9", "#a855f7", "#6366f1"], border: "rgba(167,139,250,0.4)", glow: "rgba(139,92,246,0.17)" },
  crimson: { banner: ["#dc2626", "#e11d48", "#f97316"], accent: ["#b91c1c", "#f43f5e", "#fb923c"], border: "rgba(251,113,133,0.4)", glow: "rgba(244,63,94,0.16)" },
  ocean: { banner: ["#1d4ed8", "#0284c7", "#0891b2"], accent: ["#1e40af", "#0ea5e9", "#22d3ee"], border: "rgba(56,189,248,0.4)", glow: "rgba(14,165,233,0.17)" },
  gold: { banner: ["#ca8a04", "#d97706", "#b45309"], accent: ["#a16207", "#eab308", "#f59e0b"], border: "rgba(250,204,21,0.38)", glow: "rgba(234,179,8,0.15)" }
};

function getReportColorTheme() {
  const selector = document.getElementById("report-color-theme");
  const key = selector ? selector.value : "original";
  return REPORT_COLOR_THEMES[key] || REPORT_COLOR_THEMES.original;
}

function buildReportCanvas(data) {
  const blocks = (data && data.blocks && data.blocks.length)
    ? data.blocks
    : [{ modelName: "BELUM ADA MODEL", prodToday: 0, produkJadi: 0, belumJadi: 0, produkRusak: 0, produkDikirim: 0 }];
  const timestampStr = (data && data.timestampStr) || formatCompactReportTimestamp(todayISO());
  const titleId = (data && data.titleId) || "LAPORAN PRODUKSI HARIAN";
  const titleZh = data && data.titleZh !== undefined ? data.titleZh : "每日生产报告";
  const theme = getReportColorTheme();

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
  glow1.addColorStop(0, theme.glow);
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
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const accentGrad = ctx.createLinearGradient(padX + 24, 0, width - padX - 24, 0);
  accentGrad.addColorStop(0, theme.accent[0]);
  accentGrad.addColorStop(0.5, theme.accent[1]);
  accentGrad.addColorStop(1, theme.accent[2]);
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
    bannerGrad.addColorStop(0, theme.banner[0]);
    bannerGrad.addColorStop(0.55, theme.banner[1]);
    bannerGrad.addColorStop(1, theme.banner[2]);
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

function triggerBlobDownload(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}

let currentGalleryModalBlobUrl = null;
let currentGalleryModalBlob = null;
let currentGalleryModalFileName = "Laporan_Produksi.jpg";
let currentGalleryModalExt = "JPG";
let currentGalleryModalSizeKb = "0";

function closeThemedGalleryModal() {
  const modal = document.getElementById("report-gallery-modal");
  if (modal) modal.classList.add("hidden");
  if (currentGalleryModalBlobUrl) {
    URL.revokeObjectURL(currentGalleryModalBlobUrl);
    currentGalleryModalBlobUrl = null;
  }
}

function openThemedGalleryModal(blob, fileName, extUpper, sizeKb) {
  const modal = document.getElementById("report-gallery-modal");
  const imgEl = document.getElementById("report-gallery-modal-img");
  const metaEl = document.getElementById("report-gallery-modal-meta");
  if (!modal || !imgEl) {
    triggerBlobDownload(blob, fileName);
    showActionToast(`Unduhan ${fileName} dimulai. Periksa folder Downloads perangkat Anda.`);
    return;
  }

  if (currentGalleryModalBlobUrl) {
    URL.revokeObjectURL(currentGalleryModalBlobUrl);
  }
  currentGalleryModalBlob = blob;
  currentGalleryModalFileName = fileName;
  currentGalleryModalExt = extUpper;
  currentGalleryModalSizeKb = sizeKb;
  currentGalleryModalBlobUrl = URL.createObjectURL(blob);

  imgEl.src = currentGalleryModalBlobUrl;
  if (metaEl) {
    metaEl.textContent = `${fileName} · ${sizeKb} KB (${extUpper})`;
  }
  modal.classList.remove("hidden");
}

async function downloadReportAsImage(format = "jpg", skipConfirm = false) {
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

  const now = new Date();
  const timeStamp = `${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
  const fileName = `${slugTitle}_${data.dateVal || todayISO()}_${timeStamp}.${ext}`;

  await new Promise((resolve) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          resolve();
          return;
        }

        const sizeKb = (blob.size / 1024).toFixed(1);
        const lastBaseKey = `piptrack_last_img_dl_${slugTitle}_${data.dateVal || todayISO()}_${ext}`;
        const alreadySavedToday = localStorage.getItem(lastBaseKey) === "1";

        if (alreadySavedToday && !skipConfirm) {
          const ok = await openThemedConfirm({
            badge: "Simpan Gambar Laporan",
            title: "Simpan Gambar Laporan Lagi?",
            message: `Anda sudah menyimpan gambar laporan ${ext.toUpperCase()} untuk tanggal ${data.dateVal || todayISO()}. Siapkan gambar baru (${fileName} · ${sizeKb} KB)?`,
            confirmText: "Ya, Lanjutkan",
            confirmTone: "cyan"
          });
          if (!ok) {
            resolve();
            return;
          }
        }

        localStorage.setItem(lastBaseKey, "1");

        // Save/download directly on Android and desktop. Web Share only opens a
        // chooser and does not guarantee that the image is saved, so it is not
        // used for the primary Save action.
        const downloadUrl = URL.createObjectURL(blob);
        const downloadLink = document.createElement("a");
        downloadLink.href = downloadUrl;
        downloadLink.download = fileName;
        downloadLink.setAttribute("aria-hidden", "true");
        downloadLink.style.position = "fixed";
        downloadLink.style.left = "-10000px";
        document.body.appendChild(downloadLink);
        downloadLink.click();
        downloadLink.remove();
        setTimeout(() => URL.revokeObjectURL(downloadUrl), 60000);

        const isAndroid = /Android/i.test(navigator.userAgent);
        showActionToast(
          isAndroid
            ? `Unduhan ${fileName} dimulai. Buka notifikasi unduhan Chrome atau folder Downloads untuk melihat dan menyimpan file.`
            : `Unduhan ${fileName} dimulai. Periksa daftar unduhan browser atau folder Downloads.`
        );
        resolve();
      },
      mime,
      0.96
    );
  });
}

async function shareOrSaveReportImage() {
  const data = window.__latestReportImageData;
  if (!data) return;
  const canvas = buildReportCanvas(data);
  canvas.toBlob(async (blob) => {
    if (!blob) {
      showActionToast("Gagal menyiapkan gambar laporan. Silakan coba lagi.", "error");
      return;
    }
    const fileName = `Laporan_Produksi_${data.dateVal || todayISO()}.jpg`;
    const file = new File([blob], fileName, { type: "image/jpeg" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: data.titleId || "Laporan Produksi" });
        showActionToast("Menu berbagi selesai. Untuk menyimpan, pilih aplikasi Files atau opsi Simpan pada perangkat.", "info");
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    showActionToast("Fitur berbagi file tidak tersedia. Gunakan tombol Unduh PNG/JPG untuk menyimpan ke Downloads.", "info");
  }, "image/jpeg", 0.96);
}

function renderAll() {
  enforceImmutableOwnerRole();
  renderKpi();
  renderDashboardProductionChart();
  renderDailyProgress();
  renderModels();
  renderBomMaterials();
  renderMoList();
  renderRejectList();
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

let releaseNotesModalShown = false;

function checkBackgroundReleaseOnce() {
  if (releaseNotesModalShown) return;

  // Check whether this exact app version has already been acknowledged.
  // If browser storage is unavailable, still allow the notice to appear.
  try {
    if (localStorage.getItem(RELEASE_NOTES_ID) === "1") return;
  } catch (err) {
    console.warn("Status pemberitahuan versi tidak dapat dibaca:", err);
  }

  const modal = document.getElementById("changelog-modal");
  const titleEl = document.getElementById("changelog-title");
  const listEl = document.getElementById("changelog-list");
  if (!modal || !titleEl || !listEl) return;

  titleEl.textContent = `PipTrack Berhasil Diperbarui ke v${APP_VERSION}`;
  listEl.innerHTML = `
    <ul class="list-disc pl-4 space-y-1.5 text-slate-200">
      <li>Kartu Sisa Target MO kini hanya menampilkan model dengan sisa target di atas 0 unit. MO yang sudah mencapai target disembunyikan dari ringkasan tanpa menghapus data.</li>
      <li>Grafik batang dan garis menggabungkan semua model aktif dalam satu grafik dengan warna dan legenda per model.</li>
      <li>Stok sebelumnya mengikuti catatan terakhir model sebelum tanggal laporan.</li>
      <li>Riwayat transaksi diringkas per model: produksi hari ini dan tanggal produksi terakhir sebelumnya, meskipun ada hari tanpa produksi.</li>
      <li>Tombol Lihat Semua Riwayat dan pencarian tetap membuka seluruh transaksi lama tanpa menghapus data.</li>
      <li>Tambah MO dan Daftar MO ditampilkan terpisah agar tidak bertumpuk; konfirmasi hapus berada di lapisan paling depan.</li>
      <li>Model diarsipkan tanpa menghapus riwayat, MO, atau BOM.</li>
    </ul>
  `;

  releaseNotesModalShown = true;
  modal.classList.remove("hidden");
}

function markReleaseNotesAsSeen() {
  releaseNotesModalShown = true;
  try {
    localStorage.setItem(RELEASE_NOTES_ID, "1");
  } catch (err) {
    console.warn("Status pemberitahuan versi tidak dapat disimpan:", err);
  }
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
  if (actionToastTimer) {
    clearTimeout(actionToastTimer);
    actionToastTimer = null;
  }
  // Remove the full-screen backdrop immediately so it can never leave the app blurred.
  toast.classList.add("hidden");
  toast.style.display = "none";
  toast.style.backdropFilter = "none";
  toast.style.pointerEvents = "none";
  toast.setAttribute("aria-hidden", "true");
  if (card) card.classList.remove("animate-pop-out", "animate-pop-in");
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
  toast.style.display = "flex";
  toast.style.backdropFilter = "blur(12px)";
  toast.style.pointerEvents = "auto";
  toast.setAttribute("aria-hidden", "false");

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
  document.body.classList.add("drawer-open");
}

function closeDrawer() {
  const drawer = document.getElementById("left-drawer");
  const backdrop = document.getElementById("sidebar-backdrop");
  if (!drawer || !backdrop) return;
  drawer.classList.remove("translate-x-0");
  drawer.classList.add("-translate-x-full");
  backdrop.classList.add("hidden");
  document.body.classList.remove("drawer-open");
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
  document.querySelectorAll(".nav-drawer-btn[data-tab=\"mo-list\"]").forEach(b => b.classList.add("hidden"));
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
  document.addEventListener("keydown", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "number" || input.disabled || input.readOnly) return;
    if (input.value === "0" && /^[0-9]$/.test(event.key) && input.selectionStart === input.selectionEnd) {
      input.value = "";
    }
  }, true);
  enforceImmutableOwnerRole();
  const today = todayISO();
  document.getElementById("log-date").value = today;
  document.getElementById("mo-date").value = today;
  syncMoNumberPreview();
  document.getElementById("mo-date")?.addEventListener("change", syncMoNumberPreview);
  document.getElementById("mo-date")?.addEventListener("input", syncMoNumberPreview);
  document.getElementById("mo-suffix")?.addEventListener("input", syncMoNumberPreview);
  document.getElementById("mo-suffix")?.addEventListener("blur", () => {
    const suffixEl = document.getElementById("mo-suffix");
    const digits = String(suffixEl?.value || "").replace(/\D/g, "").slice(0, 4);
    if (suffixEl && digits.length > 0 && digits.length < 4) suffixEl.value = digits.padStart(4, "0");
    syncMoNumberPreview();
  });
  if (document.getElementById("reject-date")) document.getElementById("reject-date").value = today;
  document.getElementById("report-date").value = today;
  loadLocalState();
  document.getElementById("updating-exit-modal")?.classList.add("hidden");

  // Smoothly dismiss custom PipTrack splash screen after brief brand reveal
  setTimeout(hideBrandSplash, 650);

  // Ignore any legacy local-demo session during production startup.
  clearSavedSession();
  isDemoMode = false;
  currentUser = null;
  resetWorkspaceState();
  showLoginScreen();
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
  document.getElementById("quick-mo-btn")?.addEventListener("click", () => openMoManagementModal("add"));
  document.getElementById("quick-report-btn")?.addEventListener("click", () => switchTab("production-log"));
  document.getElementById("dash-to-bom-btn")?.addEventListener("click", () => switchTab("materials"));
  document.getElementById("dash-to-report-btn")?.addEventListener("click", () => switchTab("report"));
  document.getElementById("jump-mo-btn")?.addEventListener("click", () => openMoManagementModal("add"));
  document.getElementById("dash-to-prod-log-btn")?.addEventListener("click", () => switchTab("production-log"));
  document.getElementById("jump-add-model-btn")?.addEventListener("click", () => switchTab("add-model"));
  document.getElementById("mo-to-report-btn")?.addEventListener("click", () => switchTab("report"));
  document.getElementById("report-to-mo-btn")?.addEventListener("click", () => openMoManagementModal("add"));
  document.getElementById("open-mo-list-view-btn")?.addEventListener("click", () => openMoManagementModal("list"));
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
    markReleaseNotesAsSeen();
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

  const bomCodeInput = document.getElementById("bom-mat-code");
  const bomNameInput = document.getElementById("bom-mat-name");
  const bomSpecInput = document.getElementById("bom-mat-spec");
  const ensureBomDatalist = (id, input) => {
    if (!input) return null;
    let list = document.getElementById(id);
    if (!list) { list = document.createElement("datalist"); list.id = id; document.body.appendChild(list); input.setAttribute("list", id); }
    return list;
  };
  const codeList = ensureBomDatalist("piptrack-bom-code-suggestions", bomCodeInput);
  const nameList = ensureBomDatalist("piptrack-bom-name-suggestions", bomNameInput);
  const refreshBomSuggestions = () => {
    const unique = new Map();
    (state.bomMaterials || []).forEach(b => { const key = String(b.code || "").trim().toUpperCase(); if (key && !unique.has(key)) unique.set(key,b); });
    if (codeList) codeList.innerHTML = [...unique.values()].map(b => `<option value="${escapeHtml(b.code)}">${escapeHtml(b.name || "")} · ${escapeHtml(b.spec || "")}</option>`).join("");
    const names = new Map();
    (state.bomMaterials || []).forEach(b => { const key = String(b.name || "").trim(); if (key && !names.has(key.toLowerCase())) names.set(key.toLowerCase(),b); });
    if (nameList) nameList.innerHTML = [...names.values()].map(b => `<option value="${escapeHtml(b.name)}">${escapeHtml(b.code || "")} · ${escapeHtml(b.spec || "")}</option>`).join("");
  };
  const fillBomMasterFields = (field) => {
    const value = String(field === "code" ? bomCodeInput?.value : bomNameInput?.value || "").trim().toLowerCase();
    const found = (state.bomMaterials || []).find(b => field === "code" ? String(b.code || "").trim().toLowerCase() === value : String(b.name || "").trim().toLowerCase() === value);
    if (found) { if (bomCodeInput) bomCodeInput.value = found.code || ""; if (bomNameInput) bomNameInput.value = found.name || ""; if (bomSpecInput) bomSpecInput.value = found.spec || ""; }
  };
  bomCodeInput?.addEventListener("focus", refreshBomSuggestions);
  bomNameInput?.addEventListener("focus", refreshBomSuggestions);
  bomCodeInput?.addEventListener("input", () => fillBomMasterFields("code"));
  bomCodeInput?.addEventListener("change", () => fillBomMasterFields("code"));
  bomNameInput?.addEventListener("input", refreshBomSuggestions);
  // Nama hanya menampilkan saran; tidak mengubah kode/spesifikasi sebelum dipilih secara eksplisit.
  refreshBomSuggestions();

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

    for (const b of state.bomMaterials.filter((item) => String(item.modelId) === String(id))) {
      b.modelName = newName;
      await persistDoc("piptrack_bom_materials", b);
    }
    for (const mo of state.moList.filter((item) => String(item.modelId) === String(id))) {
      mo.modelName = newName;
      await persistDoc("piptrack_mo_list", mo);
    }
    for (const log of state.logs.filter((item) => String(item.modelId) === String(id))) {
      log.modelName = newName;
      await persistDoc("piptrack_logs", log);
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

  // Account security: email/username login, verified registration and password reset.
  function showLoginMessage(message, isError = true) {
    const errEl = document.getElementById("login-error");
    if (!errEl) return;
    errEl.textContent = message;
    errEl.classList.remove("hidden");
    errEl.classList.toggle("text-rose-300", !!isError);
    errEl.classList.toggle("text-emerald-300", !isError);
    errEl.classList.toggle("bg-rose-950/60", !!isError);
    errEl.classList.toggle("bg-emerald-950/30", !isError);
  }

  let usernameCheckTimer = null;
  let usernameCheckValue = "";
  let usernameAvailable = false;
  let usernameCheckSequence = 0;
  function showRegisterView() {
    document.getElementById("login-form")?.classList.add("hidden");
    document.getElementById("forgot-password-btn")?.classList.add("hidden");
    document.getElementById("register-btn")?.classList.add("hidden");
    document.getElementById("demo-mode-btn")?.classList.add("hidden");
    document.getElementById("register-panel")?.classList.remove("hidden");
    document.getElementById("register-error")?.classList.add("hidden");
    document.getElementById("login-error")?.classList.add("hidden");
  }
  function closeRegisterPanel() {
    document.getElementById("register-panel")?.classList.add("hidden");
    document.getElementById("login-form")?.classList.remove("hidden");
    document.getElementById("forgot-password-btn")?.classList.remove("hidden");
    document.getElementById("register-btn")?.classList.remove("hidden");
    document.getElementById("demo-mode-btn")?.classList.add("hidden");
    document.getElementById("login-error")?.classList.add("hidden");
    const status = document.getElementById("username-availability");
    if (status) { status.textContent = ""; status.className = "hidden mt-1.5 text-xs"; }
    usernameAvailable = false; usernameCheckValue = "";
  }
  async function checkUsernameAvailability(raw) {
    const input = document.getElementById("register-username");
    const status = document.getElementById("username-availability");
    const username = String(raw || "").trim().toLowerCase();
    const sequence = ++usernameCheckSequence;
    usernameAvailable = false; usernameCheckValue = "";
    if (!status) return;
    if (!username) { status.textContent = ""; status.className = "hidden mt-1.5 text-xs"; return; }
    if (!/^[a-z0-9][a-z0-9._-]{2,23}$/.test(username)) {
      status.textContent = "✕ Username tidak valid";
      status.className = "mt-1.5 text-xs text-rose-400";
      return;
    }
    status.textContent = "Memeriksa username…";
    status.className = "mt-1.5 text-xs text-slate-400";
    try {
      const result = await callUsernameWorker("/check-username", { username });
      if (sequence !== usernameCheckSequence || input.value.trim().toLowerCase() !== username) return;
      usernameAvailable = result.available === true;
      usernameCheckValue = username;
      status.textContent = usernameAvailable ? "✓ Username tersedia" : "✕ Username tidak tersedia";
      status.className = usernameAvailable ? "mt-1.5 text-xs text-emerald-400" : "mt-1.5 text-xs text-rose-400";
    } catch (_) {
      if (sequence !== usernameCheckSequence) return;
      status.textContent = "Tidak dapat memeriksa. Coba lagi.";
      status.className = "mt-1.5 text-xs text-amber-400";
    }
  }
  document.getElementById("register-username")?.addEventListener("input", () => {
    clearTimeout(usernameCheckTimer);
    usernameAvailable = false; usernameCheckValue = "";
    const value = document.getElementById("register-username").value;
    usernameCheckTimer = setTimeout(() => checkUsernameAvailability(value), 450);
  });

  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("login-error");
    const submitBtn = document.getElementById("login-submit-btn");
    if (errEl) errEl.classList.add("hidden");
    const identifier = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;
    if (!identifier || !password) { showLoginMessage("Masukkan email atau username dan kata sandi."); return; }
    if (!auth) { showLoginMessage("Layanan akun belum tersedia. Periksa koneksi internet."); return; }
    const original = submitBtn ? submitBtn.textContent : "Masuk";
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Memproses masuk..."; }
    authFlowBusy = true;
    try {
      let email = identifier.toLowerCase();
      if (!identifier.includes("@")) {
        const resolved = await callUsernameWorker("/resolve-login", { username: identifier, password });
        email = String(resolved.email || "").trim().toLowerCase();
        if (!email || !email.includes("@")) throw new Error("Username atau kata sandi tidak valid.");
      }
      const cred = await auth.signInWithEmailAndPassword(email, password);
      await cred.user.reload();
      const signedInUser = auth.currentUser || cred.user;
      if (signedInUser.uid !== OWNER_UID && signedInUser.emailVerified !== true) {
        try { await signedInUser.sendEmailVerification(); } catch (_) {}
        await auth.signOut();
        currentUser = null;
        clearSavedSession();
        showLoginMessage("Email Anda belum diverifikasi. Kami telah mengirim ulang tautan verifikasi. Periksa kotak masuk atau folder spam, lalu masuk kembali setelah verifikasi.");
        return;
      }
      if (signedInUser.uid !== OWNER_UID) {
        const sessionToken = await signedInUser.getIdToken(true);
        // Activate the verified pending username before validating its active status.
        await callUsernameWorker("/activate", {}, sessionToken);
        await callUsernameWorker("/validate-session", {}, sessionToken);
      }
      currentUser = signedInUser;
      isDemoMode = false;
      saveActiveSession(signedInUser.email, signedInUser.uid, false);
      await loadCloudData();
      showMainApp();
      startCloudRealtimeSync();
    } catch (err) {
      let message = err && err.message ? err.message : "Tidak dapat masuk. Periksa email/username dan kata sandi.";
      if (err && err.code === "auth/user-not-found") message = "Akun belum terdaftar. Silakan daftar akun baru.";
      else if (err && err.code === "auth/wrong-password" || err && err.code === "auth/invalid-credential") message = "Email/username atau kata sandi tidak sesuai.";
      else if (err && err.code === "auth/invalid-email") message = "Format email tidak valid.";
      else if (err && err.code === "auth/too-many-requests") message = "Terlalu banyak percobaan. Coba lagi beberapa saat.";
      showLoginMessage(message);
      if (auth && auth.currentUser && auth.currentUser.uid !== OWNER_UID && auth.currentUser.emailVerified !== true) {
        try { await auth.signOut(); } catch (_) {}
      }
    } finally {
      authFlowBusy = false;
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = original; }
    }
  });

  document.getElementById("register-btn")?.addEventListener("click", showRegisterView);
  document.getElementById("register-cancel-btn")?.addEventListener("click", closeRegisterPanel);

  document.getElementById("register-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("register-submit-btn");
    const username = document.getElementById("register-username").value.trim().toLowerCase();
    const email = document.getElementById("register-email").value.trim().toLowerCase();
    const password = document.getElementById("register-password").value;
    const confirmPassword = document.getElementById("register-confirm-password").value;
    if (!AUTH_WORKER_URL) { showLoginMessage("Pendaftaran belum dapat digunakan karena backend username belum dipasang."); return; }
    if (!/^[a-z0-9][a-z0-9._-]{2,23}$/.test(username)) { showLoginMessage("Username harus 3–24 karakter, diawali huruf atau angka, dan hanya memakai huruf kecil, angka, titik, garis bawah, atau strip."); return; }
    if (!usernameAvailable || usernameCheckValue !== username) { showLoginMessage("Pastikan username tersedia sebelum membuat akun."); return; }
    if (!email.includes("@")) { showLoginMessage("Masukkan alamat email yang valid."); return; }
    if (password.length < 6) { showLoginMessage("Kata sandi minimal 6 karakter."); return; }
    if (password !== confirmPassword) { showLoginMessage("Konfirmasi kata sandi tidak sama."); return; }
    if (!auth) { showLoginMessage("Layanan akun belum tersedia."); return; }
    if (btn) { btn.disabled = true; btn.textContent = "Mendaftarkan..."; }
    authFlowBusy = true;
    let newlyCreatedUser = null;
    try {
      const cred = await auth.createUserWithEmailAndPassword(email, password);
      newlyCreatedUser = cred.user;
      await cred.user.sendEmailVerification();
      const token = await cred.user.getIdToken(true);
      await callUsernameWorker("/register", { username }, token);
      await auth.signOut();
      currentUser = null;
      clearSavedSession();
      document.getElementById("register-form").reset();
      closeRegisterPanel();
      showLoginMessage("Pendaftaran berhasil. Buka email Anda dan tekan tautan verifikasi. Setelah itu, masuk menggunakan username atau email.", false);
    } catch (err) {
      if (newlyCreatedUser && auth && auth.currentUser && auth.currentUser.uid === newlyCreatedUser.uid) {
        try {
          const token = await newlyCreatedUser.getIdToken(true);
          await callUsernameWorker("/cancel-registration", {}, token);
        } catch (_) {}
        try { await newlyCreatedUser.delete(); } catch (_) {}
      }
      if (auth && auth.currentUser) { try { await auth.signOut(); } catch (_) {} }
      let message = err && err.message ? err.message : "Pendaftaran gagal. Silakan coba lagi.";
      if (err && err.code === "auth/email-already-in-use") message = "Email ini sudah terdaftar. Silakan masuk.";
      else if (err && err.code === "auth/weak-password") message = "Kata sandi minimal 6 karakter.";
      else if (err && err.code === "auth/invalid-email") message = "Format email tidak valid.";
      showLoginMessage(message);
    } finally {
      authFlowBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = "Buat Akun"; }
    }
  });

  document.getElementById("forgot-password-btn")?.addEventListener("click", async () => {
    const identifier = document.getElementById("login-email").value.trim();
    if (!identifier || !identifier.includes("@")) { showLoginMessage("Masukkan alamat email terlebih dahulu untuk menerima tautan reset kata sandi."); return; }
    if (!auth) { showLoginMessage("Layanan akun belum tersedia."); return; }
    try {
      await auth.sendPasswordResetEmail(identifier.toLowerCase());
      showLoginMessage("Jika email terdaftar, tautan reset kata sandi telah dikirim. Periksa kotak masuk dan folder spam.", false);
    } catch (err) {
      let message = "Tidak dapat mengirim tautan reset. Periksa alamat email dan coba lagi.";
      if (err && err.code === "auth/invalid-email") message = "Format email tidak valid.";
      if (err && err.code === "auth/too-many-requests") message = "Terlalu banyak permintaan. Coba lagi nanti.";
      showLoginMessage(message);
    }
  });

  // Production builds do not expose the local demo entry point.
  document.getElementById("demo-mode-btn")?.classList.add("hidden");
  document.getElementById("demo-mode-btn")?.setAttribute("disabled", "disabled");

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
    const duplicate = state.models.find((m) => String(m.name || '').trim().toLowerCase() === name.toLowerCase());
    if (duplicate) {
      showActionToast(`Model "${duplicate.name}" sudah terdaftar. Gunakan tombol Edit pada model tersebut agar ID dan MO lama tetap terhubung.`, "info");
      return;
    }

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

  document.getElementById("bom-open-list-btn")?.addEventListener("click", () => {
    document.getElementById("bom-list-card")?.classList.remove("hidden");
    document.body.classList.add("drawer-open");
    renderBomMaterials();
  });
  document.getElementById("bom-close-list-btn")?.addEventListener("click", () => {
    document.getElementById("bom-list-card")?.classList.add("hidden");
    document.body.classList.remove("drawer-open");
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
    syncMoNumberPreview();
    const date = document.getElementById("mo-date").value || todayISO();
    const suffix = (document.getElementById("mo-suffix")?.value || "").trim().toUpperCase();
    if (!/^\d{4}$/.test(suffix)) {
      showActionToast("Masukkan 4 digit terakhir Nomor MO terlebih dahulu (contoh: 0010).", "warning");
      document.getElementById("mo-suffix")?.focus();
      return;
    }
    const moNumber = `${buildMoPrefixFromDate(date)}${suffix}`;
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
          cycle: Number(state.models.find((model) => model.id === bomItem.modelId)?.cycle || 1),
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

      if (document.getElementById("mo-suffix")) document.getElementById("mo-suffix").value = "";
      syncMoNumberPreview();
      document.getElementById("mo-qty").value = "";
      document.getElementById("mo-note").value = "";
      document.getElementById("report-date").value = date;
      renderAll();
      renderMoTargetPreview();
      showActionToast(`MO ${moNumber} tersimpan (+${moInputQty.toLocaleString("id-ID")} unit produk jadi · ${targets.length} jenis material terisi)`);
    } finally {
      isSubmittingMo = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.classList.remove("opacity-60", "cursor-not-allowed");
      }
    }
  });

  document.getElementById("mo-filter-date").addEventListener("change", renderMoList);
  document.getElementById("mo-archive-toggle")?.addEventListener("click", () => {
    moArchiveViewActive = !moArchiveViewActive;
    moInactiveViewActive = false;
    const dateFilter = document.getElementById("mo-filter-date");
    if (dateFilter) dateFilter.value = "";
    const searchInput = document.getElementById("mo-archive-search");
    if (searchInput) searchInput.value = "";
    renderMoList();
  });
  document.getElementById("mo-inactive-toggle")?.addEventListener("click", () => {
    moInactiveViewActive = !moInactiveViewActive;
    moArchiveViewActive = false;
    const dateFilter = document.getElementById("mo-filter-date");
    if (dateFilter) dateFilter.value = "";
    const searchInput = document.getElementById("mo-archive-search");
    if (searchInput) searchInput.value = "";
    renderMoList();
  });
  document.getElementById("mo-archive-search")?.addEventListener("input", renderMoList);
  document.getElementById("mo-archive-cycle-filter")?.addEventListener("change", renderMoList);
  document.getElementById("mo-clear-date-btn")?.addEventListener("click", () => {
    document.getElementById("mo-filter-date").value = "";
    renderMoList();
  });
  document.getElementById("close-mo-modal-btn")?.addEventListener("click", closeMoMaterialsModal);
  document.getElementById("mo-modal-done-btn")?.addEventListener("click", closeMoMaterialsModal);
  document.getElementById("mo-materials-modal")?.addEventListener("click", (e) => {
    if (e.target && e.target.id === "mo-materials-modal") closeMoMaterialsModal();
  });

  document.getElementById("prod-to-reject-btn")?.addEventListener("click", () => switchTab("rejects"));
  document.getElementById("reject-model-select")?.addEventListener("change", updateRejectDependentDropdowns);
  document.getElementById("reject-status-filter")?.addEventListener("change", renderRejectList);

  document.getElementById("reject-material-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const date = document.getElementById("reject-date").value || todayISO();
    const modelId = document.getElementById("reject-model-select").value;
    const moNumber = document.getElementById("reject-mo-select").value;
    const bomId = document.getElementById("reject-material-select").value;
    const qty = Math.max(1, Number(document.getElementById("reject-qty").value || 1));
    const note = document.getElementById("reject-note").value.trim();

    const model = state.models.find((m) => m.id === modelId);
    const bom = state.bomMaterials.find((b) => b.id === bomId);
    if (!model || !moNumber || !bom) {
      showActionToast("Pastikan Model, Nomor MO, dan Material BOM sudah dipilih.", "warning");
      return;
    }

    const rejectEntry = {
      id: "rej-" + Date.now(),
      date,
      modelId: model.id,
      modelName: model.name,
      moNumber,
      bomId: bom.id,
      materialCode: bom.code,
      materialName: bom.name,
      qty,
      note,
      exchanged: false,
      exchangedAt: null,
      userId: getActiveUserId()
    };

    state.rejects.unshift(rejectEntry);
    await persistDoc("piptrack_rejects", rejectEntry);

    document.getElementById("reject-qty").value = "1";
    document.getElementById("reject-note").value = "";
    renderAll();
    showActionToast(
      `Material reject [${bom.code}] pada ${moNumber} dicatat. Produksi ${moNumber} dikunci hingga ditukarkan.`,
      "warning"
    );
  });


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
  document.getElementById("log-date")?.addEventListener("change", () => {
    const prev = document.getElementById("log-prev-stock");
    if (prev && prev.dataset.manualEdited !== "1") syncPrevStockFromSelectedModel(true);
  });

  document.getElementById("daily-log-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const modelId = document.getElementById("log-model-select").value;
    const model = state.models.find((m) => m.id === modelId);
    if (!model || !isModelActive(model)) return;

    const date = document.getElementById("log-date").value || todayISO();
    const prevStock = Number(document.getElementById("log-prev-stock").value || 0);
    const todayStock = Number(document.getElementById("log-today-stock").value || 0);
    const shipped = Number(document.getElementById("log-shipped").value || 0);
    const damaged = Number(document.getElementById("log-damaged").value || 0);
    const production = calculateProduction(todayStock, shipped, damaged, prevStock);
    const effectiveUnits = Math.max(0, production);

    const sim = simulateMoAllocationForModel(model.id, effectiveUnits);
    if (sim.unreceivedMo) {
      showActionToast(
        `Produksi ditahan! Material untuk MO ${sim.unreceivedMo.moNumber} belum ditandai sudah diterima.`,
        "warning"
      );
      return;
    }
    if (sim.partialCapMo) {
      showActionToast(
        `Produksi ditahan! Jumlah (${effectiveUnits} unit) melebihi material yang diterima pada MO ${sim.partialCapMo.moNumber} (maks ${sim.totalAvailableCap} unit).`,
        "warning"
      );
      return;
    }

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
    const moSummary = sim.allocations
      .filter((a) => a.allocatedNow > 0)
      .map((a) => `${a.moNumber} (${a.allocatedNow} unit${a.willComplete ? " ✓" : ""})`)
      .join(" → ");
    showActionToast(
      moSummary
        ? `Produksi ${model.name} (+${production} unit) terpotong otomatis ke: ${moSummary}`
        : `Log produksi ${model.name} (+${production} unit) tersimpan & stok BOM terpotong`
    );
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

  document.getElementById("report-color-theme")?.addEventListener("change", renderReportImagePreview);
  document.getElementById("download-report-png-btn")?.addEventListener("click", () => downloadReportAsImage("png"));
  document.getElementById("download-report-jpg-btn")?.addEventListener("click", () => downloadReportAsImage("jpg"));
  document.getElementById("share-report-img-btn")?.addEventListener("click", shareOrSaveReportImage);

  document.getElementById("close-gallery-modal-btn")?.addEventListener("click", closeThemedGalleryModal);
  document.getElementById("report-gallery-modal")?.addEventListener("click", (e) => {
    if (e.target && e.target.id === "report-gallery-modal") closeThemedGalleryModal();
  });
  document.getElementById("gallery-modal-share-btn")?.addEventListener("click", async () => {
    if (!currentGalleryModalBlob) return;
    const file = new File([currentGalleryModalBlob], currentGalleryModalFileName, {
      type: currentGalleryModalBlob.type || "image/jpeg"
    });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "Laporan Produksi PipTrack" });
        closeThemedGalleryModal();
        showActionToast(`Gambar laporan (${currentGalleryModalExt}) berhasil dibagikan / disimpan!`);
        return;
      } catch (_) {}
    }
    showActionToast("Tekan & tahan gambar di atas lalu pilih 'Simpan Gambar' untuk menyimpan ke Galeri.", "info");
  });
  document.getElementById("gallery-modal-direct-dl-btn")?.addEventListener("click", () => {
    if (!currentGalleryModalBlob) return;
    triggerBlobDownload(currentGalleryModalBlob, currentGalleryModalFileName);
    closeThemedGalleryModal();
    showActionToast(`Unduhan ${currentGalleryModalFileName} dimulai. Periksa folder Downloads perangkat Anda.`);
  });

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

  document.getElementById("history-search").addEventListener("input", () => { historyVisibleCount = 10; renderHistory(); });
  document.getElementById("history-show-inactive")?.addEventListener("click", () => {
    historyShowInactive = !historyShowInactive;
    historyShowAll = true;
    historyVisibleCount = 10;
    renderHistory();
  });
  document.getElementById("history-show-all")?.addEventListener("click", () => {
    const search = document.getElementById("history-search");
    if (search?.value.trim()) search.value = "";
    historyShowAll = !historyShowAll;
    historyVisibleCount = 10;
    renderHistory();
  });
  document.getElementById("history-load-more")?.addEventListener("click", () => { historyVisibleCount += 10; renderHistory(); });
  document.getElementById("export-csv-btn").addEventListener("click", () => {
    exportCsv();
    closeDrawer();
  });
});


/* ===== PIPTRACK DAILY PRODUCTION TARGETS ===== */
function getDailyActual(date, modelId) {
  return (state.logs || []).reduce((sum, log) => {
    if (String(log.date || "") !== String(date || "")) return sum;
    // Model ID is the stable key. Do not merge different models just because
    // their display names happen to be identical.
    if (String(log.modelId || "") !== String(modelId || "")) return sum;
    const qty = getEffectiveLogProduction(log);
    return sum + (Number.isFinite(qty) ? qty : 0);
  }, 0);
}

function renderDashboardProductionChart() {
  const barHost = document.getElementById("dashboard-production-bar-chart");
  const lineHost = document.getElementById("dashboard-production-line-chart");
  if (!barHost || !lineHost) return;
  const models = (state.models || []).filter(isModelActive);
  const targets = Array.isArray(state.dailyTargets) ? state.dailyTargets : [];
  const logs = Array.isArray(state.logs) ? state.logs : [];
  const days = [];
  const today = new Date();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const date = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
    days.push({ date, label: d.toLocaleDateString("id-ID", { day:"2-digit", month:"short" }) });
  }
  const palette = ["#22d3ee", "#a78bfa", "#34d399", "#fbbf24", "#fb7185", "#60a5fa", "#f472b6", "#a3e635", "#2dd4bf", "#c084fc"];
  const series = models.map((model, index) => ({
    model, color: palette[index % palette.length],
    values: days.map(day => ({
      ...day,
      target: targets.filter(t => String(t.date || "") === day.date && String(t.modelId) === String(model.id)).reduce((sum,t) => sum + Math.max(0, Number(t.target) || 0), 0),
      actual: logs.filter(l => String(l.date || "") === day.date && String(l.modelId) === String(model.id)).reduce((sum,l) => sum + Math.max(0, getEffectiveLogProduction(l)), 0)
    }))
  })).filter(s => s.values.some(v => v.target || v.actual));
  if (!series.length) {
    const empty = '<p class="text-xs text-slate-500">Belum ada data harian per model aktif. Atur target dan catat hasil produksi.</p>';
    barHost.innerHTML = empty; lineHost.innerHTML = empty; return;
  }
  const W=900,H=270,L=48,R=14,T=16,B=48,plotH=H-T-B,plotW=W-L-R;
  const max = Math.max(1, ...series.flatMap(s => s.values.flatMap(v => [v.target,v.actual]))) * 1.12;
  const y = v => T + plotH - (v/max)*plotH;
  const grid = [0,.25,.5,.75,1].map(f => { const yy=T+plotH-plotH*f; return `<line x1="${L}" y1="${yy}" x2="${W-R}" y2="${yy}" stroke="#334155" stroke-dasharray="3 4"/><text x="${L-8}" y="${yy+4}" text-anchor="end" fill="#94a3b8" font-size="10">${Math.round(max*f).toLocaleString("id-ID")}</text>`; }).join("");
  const groupW=plotW/days.length;
  const barW=Math.max(2,Math.min(10,groupW/(series.length*2.4)));
  let bars='';
  days.forEach((day,di)=>{
    const center=L+groupW*(di+.5);
    const clusterW=series.length*barW*2;
    series.forEach((s,si)=>{
      const v=s.values[di], x=center-clusterW/2+si*barW*2;
      const ty=y(v.target), ay=y(v.actual), base=T+plotH;
      bars += `<rect x="${x}" y="${ty}" width="${barW-1}" height="${Math.max(0,base-ty)}" rx="2" fill="${s.color}" opacity=".35"><title>${escapeHtml(s.model.name)} · ${day.label}: Target ${v.target}</title></rect><rect x="${x+barW}" y="${ay}" width="${barW-1}" height="${Math.max(0,base-ay)}" rx="2" fill="${s.color}"><title>${escapeHtml(s.model.name)} · ${day.label}: Aktual ${v.actual}</title></rect>`;
    });
  });
  const xLabels=days.map((d,i)=>`<text x="${L+groupW*(i+.5)}" y="${H-20}" text-anchor="middle" fill="#cbd5e1" font-size="10">${d.label}</text>`).join("");
  barHost.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Grafik gabungan target dan aktual seluruh model selama tujuh hari" class="w-full h-auto">${grid}${bars}${xLabels}</svg><div class="flex flex-wrap gap-x-3 gap-y-1 mt-2">${series.map(s=>`<span class="inline-flex items-center gap-1.5 text-[10px] text-slate-300"><i class="w-2 h-2 rounded-sm" style="background:${s.color}"></i>${escapeHtml(s.model.name)}</span>`).join('')}</div><p class="text-[10px] text-slate-500 mt-1">Warna menunjukkan model; batang transparan = target, batang penuh = aktual.</p>`;
  const lines = series.map(s => {
    const pts=s.values.map((v,i)=>({x:L+groupW*(i+.5), target:y(v.target), actual:y(v.actual), tv:v.target, av:v.actual}));
    const poly=key=>pts.map(p=>`${p.x},${p[key]}`).join(' ');
    const dots=key=>pts.map((p,i)=>`<circle cx="${p.x}" cy="${p[key]}" r="3.5" fill="${s.color}" stroke="#0f172a" stroke-width="1.5"><title>${escapeHtml(s.model.name)} · ${days[i].label}: ${key==='target'?'Target':'Aktual'} ${p[key==='target'?'tv':'av']}</title></circle>`).join('');
    return `<polyline points="${poly('target')}" fill="none" stroke="${s.color}" stroke-width="2" stroke-dasharray="5 4" opacity=".55"/><polyline points="${poly('actual')}" fill="none" stroke="${s.color}" stroke-width="2.8" stroke-linecap="round"/>${dots('target')}${dots('actual')}`;
  }).join('');
  lineHost.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Grafik garis gabungan tren target dan aktual seluruh model" class="w-full h-auto">${grid}${lines}${xLabels}</svg><div class="flex flex-wrap gap-x-3 gap-y-1 mt-2">${series.map(s=>`<span class="inline-flex items-center gap-1.5 text-[10px] text-slate-300"><i class="w-2 h-2 rounded-full" style="background:${s.color}"></i>${escapeHtml(s.model.name)}</span>`).join('')}</div><p class="text-[10px] text-slate-500 mt-1">Garis putus-putus = target; garis penuh = aktual.</p>`;
}

function renderDailyProgress() {
  const dateInput = document.getElementById("daily-progress-date");
  const modelSelect = document.getElementById("daily-target-model");
  const listHost = document.getElementById("daily-progress-chart");
  const totalEl = document.getElementById("daily-progress-total");
  if (!dateInput || !modelSelect || !listHost || !totalEl) return;
  if (!dateInput.value) dateInput.value = todayISO();
  const date = dateInput.value;
  const models = (state.models || []).filter(m => m && m.active !== false);
  const selectedModel = modelSelect.value;
  modelSelect.innerHTML = '<option value="">Pilih model</option>' + models.map(m => `<option value="${escapeHtml(String(m.id))}">${escapeHtml(String(m.name || "Model"))}</option>`).join("");
  if (selectedModel && models.some(m => String(m.id) === selectedModel)) modelSelect.value = selectedModel;
  const rows = (state.dailyTargets || []).filter(t => String(t.date) === date).map(t => {
    const model = models.find(m => String(m.id) === String(t.modelId));
    const modelName = t.modelName || (model && model.name) || "Model dihapus";
    const target = Math.max(0, Number(t.target) || 0);
    const actual = getDailyActual(date, t.modelId);
    const pct = target > 0 ? Math.round(actual / target * 100) : 0;
    return { id:t.id, modelId:t.modelId, modelName, target, actual, pct, difference:actual-target };
  }).sort((a,b) => a.modelName.localeCompare(b.modelName));
  const totalTarget=rows.reduce((s,r)=>s+r.target,0), totalActual=rows.reduce((s,r)=>s+r.actual,0);
  totalEl.textContent=`${totalActual.toLocaleString("id-ID")} / ${totalTarget.toLocaleString("id-ID")} unit · ${totalTarget ? Math.round(totalActual/totalTarget*100) : 0}%`;
  if (!rows.length) { listHost.innerHTML='<p class="text-xs text-slate-500">Belum ada target untuk tanggal ini. Tambahkan target melalui formulir di atas.</p>'; return; }
  listHost.innerHTML=rows.map(r=>`<article class="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
    <div class="flex items-start justify-between gap-2"><div class="min-w-0"><h4 class="text-sm font-bold text-white break-words">${escapeHtml(r.modelName)}</h4><p class="text-[11px] text-slate-400 mt-1">Target ${r.target.toLocaleString("id-ID")} unit · Hasil ${r.actual.toLocaleString("id-ID")} unit</p></div><span class="text-xs font-bold ${r.difference>=0?'text-emerald-300':'text-rose-300'}">${r.pct}%</span></div>
    <div class="h-2 rounded-full bg-slate-800 overflow-hidden"><div class="h-full rounded-full ${r.difference>=0?'bg-emerald-400':'bg-rose-400'}" style="width:${Math.min(100,r.pct)}%"></div></div>
    <div class="flex gap-2 justify-end"><button type="button" data-target-edit="${escapeHtml(String(r.id))}" class="px-3 py-1.5 rounded-lg border border-cyan-500/30 text-cyan-300 text-xs font-semibold">Edit</button><button type="button" data-target-delete="${escapeHtml(String(r.id))}" class="px-3 py-1.5 rounded-lg border border-rose-500/30 text-rose-300 text-xs font-semibold">Hapus</button></div>
  </article>`).join("");
}

async function saveDailyTarget(event) {
  event.preventDefault();
  const date=document.getElementById("daily-progress-date")?.value||todayISO();
  const modelId=document.getElementById("daily-target-model")?.value||"";
  const target=Number(document.getElementById("daily-target-qty")?.value||0);
  const model=(state.models||[]).find(m=>String(m.id)===modelId);
  const status=document.getElementById("daily-target-status");
  const editingId=document.getElementById("daily-target-editing-id")?.value||"";
  if(!model||!Number.isInteger(target)||target<1){if(status)status.textContent="Pilih model dan isi target minimal 1 unit.";return;}
  const id=editingId||`target_${date}_${modelId}`.replace(/[^a-zA-Z0-9_-]/g,"_");
  const existing=(state.dailyTargets||[]).find(t=>t.id===id);
  const duplicate=(state.dailyTargets||[]).find(t=>t.id!==id&&String(t.date)===date&&String(t.modelId)===modelId);
  if(duplicate){if(status)status.textContent="Target untuk model dan tanggal tersebut sudah ada. Edit target yang sudah terdaftar.";return;}
  const item={...(existing||{}),id,date,modelId,modelName:model.name,target,updatedAt:new Date().toISOString(),userId:getActiveUserId()};
  if(!existing)item.createdAt=item.updatedAt;
  const idx=(state.dailyTargets||[]).findIndex(t=>t.id===id);
  if(idx>=0)state.dailyTargets[idx]=item;else state.dailyTargets.push(item);
  saveLocalState();
  if(db&&currentUser&&!isDemoMode){
    try{await db.collection("piptrack_daily_targets").doc(id).set(item,{merge:true});if(status)status.textContent=`Target ${model.name} berhasil ${existing?'diperbarui':'disimpan'} dan tersinkron ke cloud.`;}
    catch(err){console.error("Gagal menyimpan target harian:",err);if(status)status.textContent="Target tersimpan di perangkat, tetapi cloud gagal. Periksa koneksi dan izin Firebase.";}
  }else if(status)status.textContent="Target tersimpan di perangkat ini (Mode Demo/Lokal).";
  document.getElementById("daily-target-qty").value="";
  const editing=document.getElementById("daily-target-editing-id");if(editing)editing.value="";
  const submit=document.getElementById("daily-target-submit");if(submit)submit.textContent="Simpan Target";
  document.getElementById("daily-target-cancel-edit")?.classList.add("hidden");
  renderAll();
}

function beginEditDailyTarget(id){
  const item=(state.dailyTargets||[]).find(t=>String(t.id)===String(id));if(!item)return;
  const date=document.getElementById("daily-progress-date"), model=document.getElementById("daily-target-model"), qty=document.getElementById("daily-target-qty");
  if(date)date.value=item.date||todayISO();renderDailyProgress();
  if(model)model.value=String(item.modelId);if(qty)qty.value=String(item.target);
  let hidden=document.getElementById("daily-target-editing-id");if(!hidden){hidden=document.createElement("input");hidden.type="hidden";hidden.id="daily-target-editing-id";document.getElementById("daily-target-form")?.appendChild(hidden);}hidden.value=String(item.id);
  const submit=document.getElementById("daily-target-submit");if(submit)submit.textContent="Simpan Perubahan";
  document.getElementById("daily-target-cancel-edit")?.classList.remove("hidden");
  const status=document.getElementById("daily-target-status");if(status)status.textContent=`Sedang mengedit target ${item.modelName||"model"}.`;
  document.getElementById("daily-target-form")?.scrollIntoView({behavior:"smooth",block:"center"});
}

async function deleteDailyTarget(id){
  const item=(state.dailyTargets||[]).find(t=>String(t.id)===String(id));if(!item)return;
  if(!confirm(`Hapus target ${item.modelName||"model"} pada ${item.date}? Catatan hasil produksi tidak akan dihapus.`))return;
  state.dailyTargets=state.dailyTargets.filter(t=>String(t.id)!==String(id));saveLocalState();
  const status=document.getElementById("daily-target-status");
  if(db&&currentUser&&!isDemoMode){try{await db.collection("piptrack_daily_targets").doc(String(id)).delete();if(status)status.textContent="Target berhasil dihapus dari cloud. Data hasil produksi tetap aman.";}
  catch(err){console.error("Gagal menghapus target:",err);if(status)status.textContent="Target dihapus dari perangkat, tetapi penghapusan cloud gagal. Coba sinkronkan kembali.";}}
  else if(status)status.textContent="Target dihapus dari perangkat ini. Data hasil produksi tetap aman.";
  renderAll();
}

document.addEventListener("DOMContentLoaded",()=>{
  const dateInput=document.getElementById("daily-progress-date"),form=document.getElementById("daily-target-form");
  if(dateInput)dateInput.value=todayISO();
  if(dateInput)dateInput.addEventListener("change",()=>{const editing=document.getElementById("daily-target-editing-id");if(editing)editing.value="";document.getElementById("daily-target-qty").value="";const submit=document.getElementById("daily-target-submit");if(submit)submit.textContent="Simpan Target";document.getElementById("daily-target-cancel-edit")?.classList.add("hidden");renderDailyProgress();});
  if(form)form.addEventListener("submit",saveDailyTarget);
  document.getElementById("daily-progress-chart")?.addEventListener("click",e=>{const edit=e.target.closest("[data-target-edit]");const del=e.target.closest("[data-target-delete]");if(edit)beginEditDailyTarget(edit.dataset.targetEdit);if(del)deleteDailyTarget(del.dataset.targetDelete);});
  document.getElementById("daily-target-cancel-edit")?.addEventListener("click",()=>{const editing=document.getElementById("daily-target-editing-id");if(editing)editing.value="";form?.reset();const submit=document.getElementById("daily-target-submit");if(submit)submit.textContent="Simpan Target";document.getElementById("daily-target-cancel-edit")?.classList.add("hidden");if(dateInput)dateInput.value=todayISO();renderDailyProgress();});
});

/* ===== END PIPTRACK DAILY PRODUCTION TARGETS ===== */

/* ===== PIPTRACK FULL BACKUP ===== */
(function addFullBackupButton() {
  const csvBtn = document.getElementById("export-csv-btn");

  if (!csvBtn || document.getElementById("export-full-backup-btn")) {
    return;
  }

  const btn = document.createElement("button");
  btn.id = "export-full-backup-btn";
  btn.type = "button";
  btn.textContent = "Backup Seluruh Data (JSON)";
  btn.className = csvBtn.className;

  btn.addEventListener("click", function () {
    const backup = {
      app: "PipTrack",
      backupVersion: 1,
      createdAt: new Date().toISOString(),
      localStorage: {}
    };

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      backup.localStorage[key] = localStorage.getItem(key);
    }

    const blob = new Blob(
      [JSON.stringify(backup, null, 2)],
      { type: "application/json" }
    );

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = "PipTrack-Full-Backup.json";

    document.body.appendChild(link);
    link.click();
    link.remove();

    URL.revokeObjectURL(url);
  });

  csvBtn.insertAdjacentElement("afterend", btn);
})();
/* ===== END PIPTRACK FULL BACKUP ===== */


/* ===== PIPTRACK RESTORE BACKUP ===== */
(function addFullRestoreButton() {
  const backupBtn = document.getElementById("export-full-backup-btn");

  if (!backupBtn || document.getElementById("restore-full-backup-btn")) {
    return;
  }

  const btn = document.createElement("button");
  btn.id = "restore-full-backup-btn";
  btn.type = "button";
  btn.textContent = "Pulihkan Backup (JSON)";
  btn.className = backupBtn.className;

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".json,application/json";
  fileInput.style.display = "none";
  document.body.appendChild(fileInput);

  btn.addEventListener("click", () => {
    fileInput.click();
  });

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;

    btn.disabled = true;
    btn.textContent = "Memeriksa backup...";

    try {
      if (!db || !auth || !auth.currentUser || isDemoMode) {
        throw new Error(
          "Akun Firebase belum terautentikasi. Silakan login ulang dengan internet aktif."
        );
      }

      const uid = auth.currentUser.uid;

      if (!currentUser || currentUser.uid !== uid) {
        throw new Error("Identitas akun Firebase tidak cocok. Login ulang dahulu.");
      }

      const backup = JSON.parse(await file.text());

      if (
        backup.app !== "PipTrack" ||
        !backup.localStorage ||
        typeof backup.localStorage !== "object"
      ) {
        throw new Error("File bukan backup lengkap PipTrack yang valid.");
      }

      const rawState = backup.localStorage[LOCAL_STORAGE_KEY];

      if (!rawState) {
        throw new Error("Data utama PipTrack tidak ditemukan dalam backup.");
      }

      const imported = JSON.parse(rawState);

      const collections = [
        {
          name: "piptrack_models",
          label: "Model",
          items: imported.models
        },
        {
          name: "piptrack_bom_materials",
          label: "BOM / Material",
          items: imported.bomMaterials
        },
        {
          name: "piptrack_mo_list",
          label: "MO List",
          items: imported.moList
        },
        {
          name: "piptrack_logs",
          label: "Catatan Produksi",
          items: imported.logs
        },
        {
          name: "piptrack_rejects",
          label: "Reject",
          items: imported.rejects
        },
        {
          name: "piptrack_daily_targets",
          label: "Target Produksi Harian",
          items: imported.dailyTargets || []
        }
      ];

      for (const group of collections) {
        if (!Array.isArray(group.items)) {
          throw new Error("Struktur data " + group.label + " tidak valid.");
        }

        for (const item of group.items) {
          if (
            !item ||
            typeof item !== "object" ||
            !item.id ||
            String(item.id).includes("/")
          ) {
            throw new Error(
              "Ada data " + group.label + " yang tidak memiliki ID valid."
            );
          }
        }
      }

      const receipts = imported.moReceiptStatus || {};

      if (typeof receipts !== "object" || Array.isArray(receipts)) {
        throw new Error("Data status penerimaan MO tidak valid.");
      }

      const receiptEntries = Object.entries(receipts);

      const summary = collections
        .map(group => group.label + ": " + group.items.length)
        .join("\n");

      const confirmed = confirm(
        "BACKUP PIPTRACK DITEMUKAN\n\n" +
        summary +
        "\nStatus penerimaan MO: " + receiptEntries.length +
        "\n\nData akan ditambahkan ke Firebase.\n" +
        "Data yang sudah ada tidak akan ditimpa.\n\n" +
        "Lanjutkan pemulihan?"
      );

      if (!confirmed) return;

      let importedCount = 0;
      let skippedCount = 0;

      async function restoreDocuments(collectionName, items) {
        let batch = db.batch();
        let batchCount = 0;

        for (const item of items) {
          const id = String(item.id);
          const ref = db.collection(collectionName).doc(id);
          const snapshot = await ref.get();

          if (snapshot.exists) {
            const existing = snapshot.data() || {};

            if (existing.userId !== uid) {
              throw new Error(
                "Konflik kepemilikan data pada ID " + id +
                ". Pemulihan dihentikan demi keamanan."
              );
            }

            skippedCount++;
            continue;
          }

          batch.set(ref, {
            ...item,
            id: id,
            userId: uid
          });

          batchCount++;
          importedCount++;

          if (batchCount >= 400) {
            await batch.commit();
            batch = db.batch();
            batchCount = 0;
          }
        }

        if (batchCount > 0) {
          await batch.commit();
        }
      }

      for (const group of collections) {
        btn.textContent = "Memulihkan " + group.label + "...";

        await restoreDocuments(
          group.name,
          group.items
        );
      }

      btn.textContent = "Memulihkan status MO...";

      for (const [key, info] of receiptEntries) {
        const id = key.replace(/[^a-zA-Z0-9_-]/g, "_");
        const ref = db.collection("piptrack_mo_receipts").doc(id);
        const snapshot = await ref.get();

        if (snapshot.exists) {
          const existing = snapshot.data() || {};

          if (existing.userId !== uid) {
            throw new Error(
              "Konflik kepemilikan status MO. Pemulihan dihentikan."
            );
          }

          skippedCount++;
          continue;
        }

        await ref.set({
          key,
          ...info,
          userId: uid
        });

        importedCount++;
      }

      state.models = imported.models;
      state.bomMaterials = imported.bomMaterials;
      state.moList = imported.moList;
      state.logs = imported.logs;
      state.rejects = imported.rejects;
      state.moReceiptStatus = receipts;

      saveLocalState();

      await loadCloudData();
      renderAll();

      alert(
        "PEMULIHAN SELESAI\n\n" +
        "Data baru ditambahkan: " + importedCount +
        "\nData lama yang dipertahankan: " + skippedCount +
        "\n\nSilakan periksa dashboard PipTrack."
      );

    } catch (error) {
      console.error("PipTrack restore error:", error);

      alert(
        "PEMULIHAN BELUM SELESAI\n\n" +
        (error.message || "Terjadi kesalahan.") +
        "\n\nData yang sudah berhasil dikirim tidak otomatis dihapus."
      );

    } finally {
      btn.disabled = false;
      btn.textContent = "Pulihkan Backup (JSON)";
      fileInput.value = "";
    }
  });

  backupBtn.insertAdjacentElement("afterend", btn);
})();
/* ===== END PIPTRACK RESTORE BACKUP ===== */

/* ===== PIPTRACK REALTIME SYNC ===== */

var cloudRealtimeUnsubscribers = [];
var cloudRealtimeUid = null;

function stopCloudRealtimeSync() {
  cloudRealtimeUnsubscribers.forEach(function (unsubscribe) {
    try {
      unsubscribe();
    } catch (err) {
      console.warn("Gagal menghentikan realtime sync:", err);
    }
  });

  cloudRealtimeUnsubscribers = [];
  cloudRealtimeUid = null;
}

function startCloudRealtimeSync() {
  if (!db || !currentUser || isDemoMode) return;

  var uid = currentUser.uid;

  if (cloudRealtimeUid === uid && cloudRealtimeUnsubscribers.length > 0) {
    return;
  }

  stopCloudRealtimeSync();
  cloudRealtimeUid = uid;

  function listenCollection(collectionName, stateName, transform) {
    var unsubscribe = db.collection(collectionName)
      .where("userId", "==", uid)
      .onSnapshot(function (snapshot) {
        state[stateName] = snapshot.docs.map(function (doc) {
          var data = doc.data();
          var item = { id: doc.id, ...data };
          return transform ? transform(item) : item;
        });

        saveLocalState();
        renderAll();
      }, function (err) {
        console.warn("Realtime sync gagal:", collectionName, err);
      });

    cloudRealtimeUnsubscribers.push(unsubscribe);
  }

  listenCollection("piptrack_models", "models", function (item) {
    item.active = item.active === false ? false : true;
    return item;
  });

  listenCollection("piptrack_bom_materials", "bomMaterials");
  listenCollection("piptrack_mo_list", "moList");
  listenCollection("piptrack_logs", "logs");
  listenCollection("piptrack_rejects", "rejects");
  listenCollection("piptrack_daily_targets", "dailyTargets");

  var receiptUnsubscribe = db.collection("piptrack_mo_receipts")
    .where("userId", "==", uid)
    .onSnapshot(function (snapshot) {
      var receiptMap = {};

      snapshot.docs.forEach(function (doc) {
        var data = doc.data();

        if (data && data.key) {
          receiptMap[data.key] = {
            received: !!data.received,
            receivedAt: data.receivedAt || null,
            partialNotes: data.partialNotes || {}
          };
        }
      });

      state.moReceiptStatus = receiptMap;
      saveLocalState();
      renderAll();
    }, function (err) {
      console.warn("Realtime status MO gagal:", err);
    });

  cloudRealtimeUnsubscribers.push(receiptUnsubscribe);
}

/* ===== END PIPTRACK REALTIME SYNC ===== */



/* ===== PIPTRACK DATE DISPLAY: DD/MM/YYYY =====
   Keep the native ISO date input as the data source for existing forms/Firestore.
   A visible text control provides a consistent Indonesian date format on every browser.
*/
function piptrackFormatDateDisplay(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}
function piptrackParseDateDisplay(value) {
  const m = String(value || '').trim().match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (!m) return null;
  const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return `${String(y).padStart(4,'0')}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}
function piptrackEnhanceDateInputs() {
  document.querySelectorAll('input[type="date"]').forEach((nativeInput) => {
    if (nativeInput.dataset.piptrackDateEnhanced === '1') return;
    nativeInput.dataset.piptrackDateEnhanced = '1';
    const wrap = document.createElement('div');
    wrap.className = 'piptrack-date-wrap';
    wrap.style.cssText = 'position:relative;display:flex;align-items:center;width:100%;min-width:0;';
    nativeInput.parentNode.insertBefore(wrap, nativeInput);
    wrap.appendChild(nativeInput);
    nativeInput.style.cssText += ';position:absolute!important;right:48px!important;top:50%!important;transform:translateY(-50%)!important;width:2px!important;height:2px!important;opacity:0!important;padding:0!important;border:0!important;pointer-events:none!important;';
    nativeInput.setAttribute('aria-hidden','true');
    const display = document.createElement('input');
    display.type = 'text';
    display.className = (nativeInput.className || '') + ' piptrack-date-display';
    display.placeholder = 'DD/MM/YYYY';
    display.inputMode = 'numeric';
    display.autocomplete = 'off';
    display.setAttribute('aria-label', nativeInput.getAttribute('aria-label') || nativeInput.id || 'Tanggal (DD/MM/YYYY)');
    display.style.cssText = 'width:100%;min-width:0;padding-right:3rem;';
    display.value = piptrackFormatDateDisplay(nativeInput.value);
    const picker = document.createElement('button');
    picker.type = 'button';
    picker.className = 'piptrack-date-picker';
    picker.title = 'Pilih tanggal';
    picker.setAttribute('aria-label','Buka kalender');
    picker.innerHTML = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"></rect><path d="M16 3v4M8 3v4M3 10h18"></path></svg>';
    picker.style.cssText = 'position:absolute;right:8px;top:50%;transform:translateY(-50%);width:34px;height:34px;display:grid;place-items:center;border:1px solid rgba(34,211,238,.28);border-radius:9px;background:rgba(8,15,30,.9);color:#67e8f9;cursor:pointer;z-index:2;';
    wrap.append(display, picker);
    const syncDisplay = () => { display.value = piptrackFormatDateDisplay(nativeInput.value); };
    nativeInput.addEventListener('change', syncDisplay);
    nativeInput.addEventListener('input', syncDisplay);
    display.addEventListener('change', () => {
      const iso = piptrackParseDateDisplay(display.value);
      if (!iso) { display.setCustomValidity('Gunakan format DD/MM/YYYY, contoh 17/12/2026.'); display.reportValidity(); return; }
      display.setCustomValidity('');
      nativeInput.value = iso;
      nativeInput.dispatchEvent(new Event('input', {bubbles:true}));
      nativeInput.dispatchEvent(new Event('change', {bubbles:true}));
      syncDisplay();
    });
    display.addEventListener('blur', () => {
      if (!display.value.trim()) { nativeInput.value = ''; display.setCustomValidity(''); return; }
      const iso = piptrackParseDateDisplay(display.value);
      if (iso) { nativeInput.value = iso; display.setCustomValidity(''); syncDisplay(); }
    });
    picker.addEventListener('click', () => {
      try {
        if (typeof nativeInput.showPicker === 'function') nativeInput.showPicker();
        else { nativeInput.focus(); nativeInput.click(); }
      } catch (_) { nativeInput.focus(); nativeInput.click(); }
    });
  });
}
document.addEventListener('DOMContentLoaded', piptrackEnhanceDateInputs);

/* ===== END PIPTRACK DATE DISPLAY ===== */

/* ===== AKTIFKAN PIPTRACK REALTIME ===== */

(function connectRealtimeAfterLogin() {
  function attachRealtimeListener() {
    if (!auth) {
      console.warn("Firebase Auth belum siap untuk realtime sync.");
      return;
    }

    auth.onAuthStateChanged(function (user) {
      if (user) {
        currentUser = user;
        isDemoMode = false;
        startCloudRealtimeSync();
      } else {
        stopCloudRealtimeSync();
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", attachRealtimeListener);
  } else {
    attachRealtimeListener();
  }
})();

/* ===== END AKTIFKAN PIPTRACK REALTIME ===== */

