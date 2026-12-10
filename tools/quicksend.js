(function () {
  const ROOM_PREFIX = "quicksend-room-";
  const MAX_DISTANCE_METERS = 15;
  const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB free tier cap
  const CHUNK_SIZE = 64 * 1024;

  // Pairing DOM elements
  const myRoomCodeEl = document.getElementById("myRoomCode");
  const remoteCodeInputEl = document.getElementById("remoteCodeInput");
  const connectBtnEl = document.getElementById("connectBtn");
  const connectionStatusEl = document.getElementById("connectionStatus");

  // Transfer DOM elements
  const fileInputEl = document.getElementById("fileInput");
  const selectedFileInfoEl = document.getElementById("selectedFileInfo");
  const sendBtnEl = document.getElementById("sendBtn");
  const receivedListEl = document.getElementById("receivedList");

  let peer = null;
  let activeConn = null;
  let cachedLocation = null;
  let locationWaiters = [];
  let incomingMeta = null;
  let incomingChunks = [];

  function setStatus(isConnected, text) {
    if (!connectionStatusEl) return;
    connectionStatusEl.textContent = `Status: ${text}`;
    connectionStatusEl.classList.toggle("connected", Boolean(isConnected));
    updateSendButtonState();
  }

  function updateSendButtonState() {
    const connected = Boolean(activeConn && activeConn.open);
    const hasFile = Boolean(fileInputEl && fileInputEl.files.length);
    if (sendBtnEl) {
      sendBtnEl.disabled = !connected || !hasFile;
    }
  }

  function updateSelectedFileInfo() {
    if (!selectedFileInfoEl || !fileInputEl) return;
    const file = fileInputEl.files[0];
    if (!file) {
      selectedFileInfoEl.textContent = "No file selected yet (up to 10 MB).";
      return;
    }
    const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
    selectedFileInfoEl.textContent = `Selected: ${file.name} (${sizeMb} MB)`;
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
    };
  }

  function rejectOutOfRange(conn, distance) {
    const distText = Number.isFinite(distance)
      ? `${distance.toFixed(1)}m`
      : "unknown distance";
    setStatus(false, `Blocked — beyond ${MAX_DISTANCE_METERS}m (${distText})`);
    window.QuickSendApp?.setFeedback(
      `Free QuickSend requires both devices within ${MAX_DISTANCE_METERS}m (measured ~${distText}). Move closer or upgrade to QuickSend Desktop Pro.`,
      "error"
    );
    window.QuickSendApp?.showUpgradeNotice(true);
    try {
      conn.close();
    } catch (_) {}
  }

  function addReceivedFileLink(fileName, blob) {
    if (!receivedListEl) return;

    const emptyEl = receivedListEl.querySelector(".empty-state");
    if (emptyEl) emptyEl.remove();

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

  function bindConnection(conn) {
    activeConn = conn;

    conn.on("open", async () => {
      setStatus(false, "Checking 15m proximity...");
      try {
        const check = await verifyWithin15Meters(conn);
        if (!check.withinRange) {
          if (activeConn === conn) activeConn = null;
          rejectOutOfRange(conn, check.distance);
          return;
        }

        window.QuickSendApp?.showUpgradeNotice(false);
        setStatus(
          true,
          `Connected (~${check.distance.toFixed(1)}m) to ${conn.peer.replace(
            ROOM_PREFIX,
            ""
          )}`
        );
        window.QuickSendApp?.setFeedback(
          `Devices are within ${MAX_DISTANCE_METERS}m (~${check.distance.toFixed(
            1
          )}m). Select a file up to 10 MB to send.`,
          "ok"
        );
      } catch (err) {
        if (activeConn === conn) activeConn = null;
        setStatus(false, "Location check failed");
        window.QuickSendApp?.setFeedback(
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
        window.QuickSendApp?.setFeedback(`Receiving "${data.name}"...`, "");
        return;
      }

      if (data && data.type === "file-end") {
        if (!incomingMeta) return;
        const blob = new Blob(incomingChunks, {
          type: incomingMeta.mimeType || "application/octet-stream",
        });
        addReceivedFileLink(incomingMeta.name, blob);
        window.QuickSendApp?.incrementTransferCounters();
        window.QuickSendApp?.setFeedback(
          `Received "${incomingMeta.name}".`,
          "ok"
        );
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
        setStatus(false, "Disconnected");
      }
    });

    conn.on("error", (err) => {
      window.QuickSendApp?.setFeedback(
        `Connection error: ${err.message || err}`,
        "error"
      );
    });
  }

  function initHost() {
    const code = generateSixDigitCode();
    if (myRoomCodeEl) myRoomCodeEl.textContent = code;
    setStatus(false, "Waiting for peer...");

    peer = new Peer(`${ROOM_PREFIX}${code}`);

    peer.on("open", () => {
      setStatus(false, "Ready — enter code on nearby device");
    });

    peer.on("connection", (conn) => {
      bindConnection(conn);
    });

    peer.on("error", (err) => {
      setStatus(false, `Peer error: ${err.type || "check network"}`);
    });
  }

  connectBtnEl?.addEventListener("click", () => {
    const targetCode = (remoteCodeInputEl?.value || "").trim();
    if (!/^\d{6}$/.test(targetCode)) {
      window.QuickSendApp?.setFeedback(
        "Please enter a valid 6-digit room code.",
        "error"
      );
      return;
    }
    if (!peer) {
      window.QuickSendApp?.setFeedback("Host peer is not ready yet.", "error");
      return;
    }

    setStatus(false, `Connecting to ${targetCode}...`);
    const conn = peer.connect(`${ROOM_PREFIX}${targetCode}`, {
      reliable: true,
    });
    bindConnection(conn);
  });

  fileInputEl?.addEventListener("change", () => {
    updateSelectedFileInfo();
    updateSendButtonState();
    window.QuickSendApp?.setFeedback("", "");
    window.QuickSendApp?.showUpgradeNotice(false);
  });

  sendBtnEl?.addEventListener("click", async () => {
    const file = fileInputEl?.files[0];
    if (!file || !activeConn || !activeConn.open) return;

    try {
      const check = await verifyWithin15Meters(activeConn);
      if (!check.withinRange) {
        const connToClose = activeConn;
        activeConn = null;
        rejectOutOfRange(connToClose, check.distance);
        updateSendButtonState();
        return;
      }
    } catch (err) {
      window.QuickSendApp?.setFeedback(
        `Location check failed: ${err.message}`,
        "error"
      );
      return;
    }

    if (!window.QuickSendApp?.canTransferToday()) {
      const maxDaily = window.QuickSendApp?.MAX_DAILY_TRANSFERS || 10;
      window.QuickSendApp?.setFeedback(
        `Daily limit reached (${maxDaily}/${maxDaily} transfers today on Free tier).`,
        "error"
      );
      window.QuickSendApp?.showUpgradeNotice(true);
      return;
    }

    if (file.size > MAX_FILE_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
      window.QuickSendApp?.setFeedback(
        `File is ${sizeMb} MB. Free web tier supports up to 10 MB per file.`,
        "error"
      );
      window.QuickSendApp?.showUpgradeNotice(true);
      return;
    }

    if (sendBtnEl) sendBtnEl.disabled = true;
    window.QuickSendApp?.setFeedback(`Sending "${file.name}"...`, "");

    try {
      activeConn.send({
        type: "file-meta",
        name: file.name,
        size: file.size,
        mimeType: file.type,
      });

      let offset = 0;
      while (offset < file.size) {
        const slice = file.slice(offset, offset + CHUNK_SIZE);
        const buffer = await slice.arrayBuffer();
        activeConn.send(buffer);
        offset += CHUNK_SIZE;
      }

      activeConn.send({ type: "file-end" });
      window.QuickSendApp?.incrementTransferCounters();
      window.QuickSendApp?.setFeedback(
        `Sent "${file.name}" successfully.`,
        "ok"
      );
      fileInputEl.value = "";
      updateSelectedFileInfo();
    } catch (err) {
      window.QuickSendApp?.setFeedback(
        `Transfer failed: ${err.message || err}`,
        "error"
      );
    } finally {
      updateSendButtonState();
    }
  });

  window.QuickSendTransferTool = {
    initHost,
  };
})();
