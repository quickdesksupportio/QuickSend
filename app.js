const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB free tier cap
const MAX_DAILY_TRANSFERS = 10; // 10 transfers/day free tier cap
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

function isLocalCandidateAddress(address) {
  if (!address) return false;
  const addr = address.toLowerCase();

  if (addr.endsWith(".local")) return true;

  const ipv4Match = addr.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = ipv4Match.slice(1).map(Number);
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }

  const cleanIpv6 = addr.replace(/^\[|\]$/g, "");
  if (cleanIpv6 === "::1") return true;
  if (/^(fc|fd)[0-9a-f]{2}:/i.test(cleanIpv6)) return true;
  if (/^fe[89ab][0-9a-f]:/i.test(cleanIpv6)) return true;

  return false;
}

// async function connectionUsesLocalNetwork(conn) {
//   const pc = conn && conn.peerConnection;
//   if (!pc || typeof pc.getStats !== "function") return false;

//   try {
//     const stats = await pc.getStats();
//     const localCandidates = new Map();
//     const remoteCandidates = new Map();
//     let activePair = null;

//     stats.forEach((report) => {
//       if (report.type === "local-candidate") {
//         localCandidates.set(report.id, report);
//       } else if (report.type === "remote-candidate") {
//         remoteCandidates.set(report.id, report);
//       } else if (
//         report.type === "candidate-pair" &&
//         (report.state === "succeeded" || report.nominated || report.selected)
//       ) {
//         activePair = report;
//       }
//     });

//     if (!activePair) return false;

//     const local = localCandidates.get(activePair.localCandidateId);
//     const remote = remoteCandidates.get(activePair.remoteCandidateId);

//     const localAddr = local && (local.address || local.ip);
//     const remoteAddr = remote && (remote.address || remote.ip);

//     return (
//       isLocalCandidateAddress(localAddr) && isLocalCandidateAddress(remoteAddr)
//     );
//   } catch (_) {
//     return false;
//   }
// }

async function connectionUsesLocalNetwork(conn) {
  const pc = conn && conn.peerConnection;
  if (!pc || typeof pc.getStats !== "function") return false;

  try {
    const stats = await pc.getStats();
    const localCandidates = new Map();
    const remoteCandidates = new Map();
    const candidatePairs = [];

    stats.forEach((report) => {
      if (report.type === "local-candidate") {
        localCandidates.set(report.id, report);
      } else if (report.type === "remote-candidate") {
        remoteCandidates.set(report.id, report);
      } else if (report.type === "candidate-pair") {
        candidatePairs.push(report);
      }
    });

    // 1. Check if any succeeded/active pair uses local addresses on both sides
    for (const pair of candidatePairs) {
      if (
        pair.state === "succeeded" ||
        pair.state === "in-progress" ||
        pair.nominated ||
        pair.selected
      ) {
        const local = localCandidates.get(pair.localCandidateId);
        const remote = remoteCandidates.get(pair.remoteCandidateId);
        const localAddr = local && (local.address || local.ip);
        const remoteAddr = remote && (remote.address || remote.ip);

        if (
          isLocalCandidateAddress(localAddr) &&
          isLocalCandidateAddress(remoteAddr)
        ) {
          return true;
        }
      }
    }

    // 2. Fallback: if remote address is masked by browser privacy/mDNS,
    // verify we have a local host candidate and a succeeded/connected transport
    const hasLocalHost = Array.from(localCandidates.values()).some((c) => {
      const addr = c.address || c.ip;
      return c.candidateType === "host" && isLocalCandidateAddress(addr);
    });
    const hasSucceededPair = candidatePairs.some(
      (p) => p.state === "succeeded" || p.nominated || p.selected
    );

    return hasLocalHost && hasSucceededPair;
  } catch (_) {
    return false;
  }
}

function rejectNonLocalConnection(conn) {
  setConnectedState(false, "Blocked — same network only on Free tier");
  setFeedback(
    "Free QuickSend only allows transfers on the same local network. Connect both devices to the same Wi-Fi/hotspot or upgrade to QuickSend Desktop Pro.",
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
    const isSameNetwork = await connectionUsesLocalNetwork(conn);
    if (!isSameNetwork) {
      if (activeConn === conn) activeConn = null;
      rejectNonLocalConnection(conn);
      return;
    }

    showUpgradeNotice(false);
    setConnectedState(
      true,
      `Connected (Same Network) to ${conn.peer.replace(ROOM_PREFIX, "")}`
    );
    setFeedback(
      "Peer connected on the same network. Select a file up to 10 MB to send.",
      "ok"
    );
  });

  conn.on("data", (data) => {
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

  peer = new Peer(`${ROOM_PREFIX}${code}`, {
    config: {
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    },
  });

  peer.on("open", () => {
    setConnectedState(false, "Ready — enter code on same-network device");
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

  const stillLocal = await connectionUsesLocalNetwork(activeConn);
  if (!stillLocal) {
    const connToClose = activeConn;
    activeConn = null;
    rejectNonLocalConnection(connToClose);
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
