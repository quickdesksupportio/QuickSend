(function () {
  const MAX_DAILY_TRANSFERS = 10;

  const STORAGE_KEYS = {
    DAILY: "quicksend_daily_v1",
    TOTAL: "quicksend_total_downloads_v1",
  };

  const transferFeedbackEl = document.getElementById("transferFeedback");
  const todayCountEl = document.getElementById("todayCount");
  const totalCountEl = document.getElementById("totalCount");
  const exportLogBtnEl = document.getElementById("exportLogBtn");
  const resetTodayBtnEl = document.getElementById("resetTodayBtn");
  const upgradeNoticeEl = document.getElementById("upgradeNotice");
  const toolTabs = document.querySelectorAll(".tool-tab");
  const toolPanels = document.querySelectorAll("[data-tool-panel]");

  function switchTool(targetName) {
    toolTabs.forEach((tab) => {
      const isMatch = tab.dataset.toolTarget === targetName;
      tab.classList.toggle("active", isMatch);
      tab.setAttribute("aria-selected", String(isMatch));
    });

    toolPanels.forEach((panel) => {
      const isMatch = panel.dataset.toolPanel === targetName;
      panel.classList.toggle("hidden", !isMatch);
    });
  }

  toolTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      switchTool(tab.dataset.toolTarget);
    });
  });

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
    } catch (_) {}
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

  function canTransferToday() {
    return getDailyState().count < MAX_DAILY_TRANSFERS;
  }

  function renderCounters() {
    const daily = getDailyState();
    if (todayCountEl) {
      todayCountEl.textContent = `${daily.count} / ${MAX_DAILY_TRANSFERS}`;
    }
    if (totalCountEl) {
      totalCountEl.textContent = String(getTotalCount());
    }
  }

  function setFeedback(message, type = "") {
    if (!transferFeedbackEl) return;
    transferFeedbackEl.textContent = message;
    transferFeedbackEl.className = `feedback ${type}`.trim();
  }

  function showUpgradeNotice(show) {
    if (!upgradeNoticeEl) return;
    upgradeNoticeEl.classList.toggle("hidden", !show);
  }

  exportLogBtnEl?.addEventListener("click", () => {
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

  resetTodayBtnEl?.addEventListener("click", () => {
    setDailyCount(0);
    showUpgradeNotice(false);
    setFeedback("Today's transfer counter has been reset.", "ok");
  });

  window.QuickSendApp = {
    MAX_DAILY_TRANSFERS,
    canTransferToday,
    incrementTransferCounters,
    setFeedback,
    showUpgradeNotice,
    switchTool,
  };

  renderCounters();
  window.QuickSendTransferTool?.initHost();
})();
