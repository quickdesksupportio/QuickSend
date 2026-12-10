const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB free tier cap
const MAX_DAILY_TRANSFERS = 10; // 10 transfers/day free tier cap
const MAX_DISTANCE_METERS = 15; // 15m proximity rule for Free tier
const ROOM_PREFIX = "quicksend-room-";

const STORAGE_KEYS = {
  DAILY: "quicksend_daily_v1",
  TOTAL: "quicksend_total_downloads_v1",
};

// DOM elements
const myRoomCodeEl = document.getElementById("myRoomCode");
const remoteCodeInputEl = document.getElementById("remoteCodeInput");
const connectBtnEl = document.getElementById("connectBtn");
const connectionStatusEl = document.getElementById("connectionStatus");
const fileInputEl = document.getElementById("fileInput");
const sendBtnEl = document.getElementById("sendBtn");
const transferFeedbackEl = document.getElementById("transferFeedback");
const receivedListEl = document.getElementById("receivedList");
const todayCountEl = document.getElementById("todayCount");
const totalCountEl = document.getElementById("totalCount");
const exportLogBtnEl = document.getElementById("exportLogBtn");
const resetTodayBtnEl = document.getElementById("resetTodayBtn");
const upgradeNoticeEl = document.getElementById("upgradeNotice");

let peer = null;
let activeConn = null;
let incomingMeta = null;
let incomingChunks = [];
let cachedLocation = null;
let locationWaiters = [];

function getTodayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getDailyState() {
  const today = getTodayKey();
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEYS.DAILY) || "{}");
    if (raw.date === today && typeof raw.count === "number") {
      return { date: today, count: raw.count };
    }
  } catch (_) {
    // Ignore malformed storage and reset cleanly
  }
  return { date: today, count: 0 };
}

function setDailyCount(count) {
  localStorage.setItem(
    STORAGE_KEYS.DAILY,
    JSON.stringify({ date: getTodayKey(), count })
  );
  renderCounters();
}

function getTotalCount() {
  const val = Number(localStorage.getItem(STORAGE_KEYS.TOTAL) || "0");
  return Number.isFinite(val) && val >= 0 ? val : 0;
}

function incrementTransferCounters() {
  const daily = getDailyState();
  setDailyCount(daily.count + 1);
  const nextTotal = getTotalCount() + 1;
  localStorage.setItem(STORAGE_KEYS.TOTAL, String(nextTotal));
  renderCounters();
}

function renderCounters() {
  const daily = getDailyState();
  todayCountEl.textContent = `${daily.count} / ${MAX_DAILY_TRANSFERS}`;
  totalCountEl.textContent = String(getTotalCount());
}

function setFeedback(message, type = "") {
  transferFeedbackEl.textContent = message;
  transferFeedbackEl.className = `feedback ${type}`.trim();
}

function showUpgradeNotice(show) {
  upgradeNoticeEl.classList.toggle("hidden", !show);
}

function setConnectedState(isConnected, text) {
  connectionStatusEl.textContent = `Status: ${text}`;
  connectionStatusEl.classList.toggle("connected", isConnected);
  sendBtnEl.disabled = !isConnected || !fileInputEl.files.length;
}

function generateSixDigitCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

// Haversine distance in meters between two lat/lng points
function distanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function getCurrentLocation() {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      reject(new Error("Geolocation is not supported on this browser."));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const loc = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          ts: Date.now(),
        };
        cachedLocation = loc;
        resolve(loc);
      },
      (err) => {
        reject(new Error(err.message || "Location permission denied."));
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 15000,
      }
    );
  });
}

function requestPeerLocation(conn) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      locationWaiters = locationWaiters.filter((w) => w.resolve !== resolve);
      reject(new Error("Timed out waiting for peer location."));
    }, 12000);

    locationWaiters.push({
      resolve: (loc) => {
        clearTimeout(timer);
        resolve(loc);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });

    conn.send({ type: "location-request" });
  });
}

async function verifyWithin15Meters(conn) {
  const myLoc = await getCurrentLocation();
  const peerLoc = await requestPeerLocation(conn);
  const dist = distanceMeters(myLoc.lat, myLoc.lng, peerLoc.lat, peerLoc.lng);
  return {
    withinRange: dist <= MAX_DISTANCE_METERS,
    distance: dist,
    myAccuracy: myLoc.accuracy,
    peerAccuracy: peerLoc.accuracy,
  };
}

function rejectOutOfRange(conn, distance) {
  const distText = Number.isFinite(distance)
    ? `${distance.toFixed(1)}m`
    : "unknown distance";
  setConnectedState(
    false,
    `Blocked — beyond ${MAX_DISTANCE_METERS}m (${distText})`
  );
  setFeedback(
    `Free QuickSend requires both devices within ${MAX_DISTANCE_METERS}m (measured ~${distText}). Move closer or upgrade to QuickSend Desktop Pro for remote transfers.`,
    "error"
  );
  showUpgradeNotice(true);
  try {
    conn.close();
  } catch (_) {
    // Ignore close errors
  }
}

function bindDataChannel(conn) {
  activeConn = conn;

  conn.on("open", async () => {
    setConnectedState(false, "Checking 15m proximity...");
    try {
      const check = await verifyWithin15Meters(conn);
      if (!check.withinRange) {
        if (activeConn === conn) activeConn = null;
        rejectOutOfRange(conn, check.distance);
        return;
      }

      showUpgradeNotice(false);
      setConnectedState(
        true,
        `Connected (~${check.distance.toFixed(1)}m) to ${conn.peer.replace(
          ROOM_PREFIX,
          ""
        )}`
      );
      setFeedback(
        `Devices are within ${MAX_DISTANCE_METERS}m (~${check.distance.toFixed(
          1
        )}m). Select a file up to 10 MB to send.`,
        "ok"
      );
    } catch (err) {
      if (activeConn === conn) activeConn = null;
      setConnectedState(false, "Location check failed");
      setFeedback(
        `Could not verify 15m proximity: ${err.message}. Allow location access on both devices (over HTTPS).`,
        "error"
      );
    }
  });

  conn.on("data", async (data) => {
    if (data && data.type === "location-request") {
      try {
        const loc = cachedLocation || (await getCurrentLocation());
        conn.send({
          type: "location-response",
          lat: loc.lat,
          lng: loc.lng,
          accuracy: loc.accuracy,
        });
      } catch (err) {
        conn.send({
          type: "location-error",
          message: err.message || "Unable to read location",
        });
      }
      return;
    }

    if (data && data.type === "location-response") {
      const waiter = locationWaiters.shift();
      if (waiter) waiter.resolve(data);
      return;
    }

    if (data && data.type === "location-error") {
      const waiter = locationWaiters.shift();
      if (waiter) waiter.reject(new Error(data.message));
      return;
    }

    if (data && data.type === "file-meta") {
      incomingMeta = data;
      incomingChunks = [];
      setFeedback(`Receiving "${data.name}"...`, "");
      return;
    }

    if (data && data.type === "file-end") {
      if (!incomingMeta) return;
      const blob = new Blob(incomingChunks, {
        type: incomingMeta.mimeType || "application/octet-stream",
      });
      addReceivedFileLink(incomingMeta.name, blob);
      incrementTransferCounters();
      setFeedback(`Received "${incomingMeta.name}".`, "ok");
      incomingMeta = null;
      incomingChunks = [];
      return;
    }

    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      incomingChunks.push(data);
    }
  });

  conn.on("close", () => {
    if (activeConn === conn) {
      activeConn = null;
      setConnectedState(false, "Disconnected");
    }
  });

  conn.on("error", (err) => {
    setFeedback(`Connection error: ${err.message || err}`, "error");
  });
}

function addReceivedFileLink(fileName, blob) {
  const url = URL.createObjectURL(blob);
  const item = document.createElement("div");
  item.className = "received-item";

  const label = document.createElement("span");
  label.textContent = `${fileName} (${(blob.size / 1024).toFixed(1)} KB)`;

  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.textContent = "Save File";

  item.append(label, link);
  receivedListEl.prepend(item);
}

function initHostPeer() {
  const code = generateSixDigitCode();
  myRoomCodeEl.textContent = code;
  setConnectedState(false, "Waiting for peer...");

  peer = new Peer(`${ROOM_PREFIX}${code}`);

  peer.on("open", () => {
    setConnectedState(false, "Ready — enter code on nearby device");
  });

  peer.on("connection", (conn) => {
    bindDataChannel(conn);
  });

  peer.on("error", (err) => {
    setConnectedState(false, `Peer error: ${err.type || "check network"}`);
  });
}

connectBtnEl.addEventListener("click", () => {
  const targetCode = remoteCodeInputEl.value.trim();
  if (!/^\d{6}$/.test(targetCode)) {
    setFeedback("Please enter a valid 6-digit room code.", "error");
    return;
  }
  if (!peer) {
    setFeedback("Host peer is not ready yet.", "error");
    return;
  }

  setConnectedState(false, `Connecting to ${targetCode}...`);
  const conn = peer.connect(`${ROOM_PREFIX}${targetCode}`, { reliable: true });
  bindDataChannel(conn);
});

fileInputEl.addEventListener("change", () => {
  sendBtnEl.disabled =
    !activeConn || !activeConn.open || !fileInputEl.files.length;
  setFeedback("", "");
  showUpgradeNotice(false);
});

sendBtnEl.addEventListener("click", async () => {
  const file = fileInputEl.files[0];
  if (!file || !activeConn || !activeConn.open) return;

  try {
    const check = await verifyWithin15Meters(activeConn);
    if (!check.withinRange) {
      const connToClose = activeConn;
      activeConn = null;
      rejectOutOfRange(connToClose, check.distance);
      return;
    }
  } catch (err) {
    setFeedback(`Location check failed: ${err.message}`, "error");
    return;
  }

  const daily = getDailyState();
  if (daily.count >= MAX_DAILY_TRANSFERS) {
    setFeedback(
      `Daily limit reached (${MAX_DAILY_TRANSFERS}/${MAX_DAILY_TRANSFERS} transfers today on Free tier).`,
      "error"
    );
    showUpgradeNotice(true);
    return;
  }

  if (file.size > MAX_FILE_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
    setFeedback(
      `File is ${sizeMb} MB. Free web tier supports up to 10 MB per file.`,
      "error"
    );
    showUpgradeNotice(true);
    return;
  }

  sendBtnEl.disabled = true;
  setFeedback(`Sending "${file.name}"...`, "");

  try {
    activeConn.send({
      type: "file-meta",
      name: file.name,
      size: file.size,
      mimeType: file.type,
    });

    const CHUNK_SIZE = 64 * 1024;
    let offset = 0;

    while (offset < file.size) {
      const slice = file.slice(offset, offset + CHUNK_SIZE);
      const buffer = await slice.arrayBuffer();
      activeConn.send(buffer);
      offset += CHUNK_SIZE;
    }

    activeConn.send({ type: "file-end" });
    incrementTransferCounters();
    setFeedback(`Sent "${file.name}" successfully.`, "ok");
    fileInputEl.value = "";
  } catch (err) {
    setFeedback(`Transfer failed: ${err.message || err}`, "error");
  } finally {
    sendBtnEl.disabled =
      !activeConn || !activeConn.open || !fileInputEl.files.length;
  }
});

exportLogBtnEl.addEventListener("click", () => {
  const daily = getDailyState();
  const total = getTotalCount();
  const nowStr = new Date().toLocaleString();

  const content = [
    "QuickSend Personal Activity Log",
    "------------------------------",
    `Exported At: ${nowStr}`,
    `Date (${daily.date}) Count: ${daily.count} / ${MAX_DAILY_TRANSFERS}`,
    `Total Recorded Count: ${total}`,
  ].join("\n");

  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "quicksend-log.txt";
  a.click();
  URL.revokeObjectURL(url);
});

resetTodayBtnEl.addEventListener("click", () => {
  setDailyCount(0);
  showUpgradeNotice(false);
  setFeedback("Today's transfer counter has been reset.", "ok");
});

renderCounters();
initHostPeer();
