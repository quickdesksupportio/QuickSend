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

  const viewEls = document.querySelectorAll("[data-view]");
  const viewTriggers = document.querySelectorAll("[data-open-view]");
  const navViewBtns = document.querySelectorAll(".nav-btn[data-open-view]");

  // Tools dropdown state
  const toolsDropdownEl = document.getElementById("toolsDropdown");
  const toolsDropdownBtnEl = document.getElementById("toolsDropdownBtn");
  const closeDropdownLinks = document.querySelectorAll("[data-close-dropdown]");

  // Tools carousel state
  const carouselViewportEl = document.getElementById("toolsCarouselViewport");
  const carouselTrackEl = document.getElementById("toolsCarouselTrack");
  const carouselPrevBtnEl = document.getElementById("carouselPrevBtn");
  const carouselNextBtnEl = document.getElementById("carouselNextBtn");
  const carouselDotsEl = document.getElementById("carouselDots");

  let carouselIndex = 0;

  function setDropdownOpen(isOpen) {
    if (!toolsDropdownEl || !toolsDropdownBtnEl) return;
    toolsDropdownEl.classList.toggle("open", isOpen);
    toolsDropdownBtnEl.setAttribute("aria-expanded", String(isOpen));
  }

  toolsDropdownBtnEl?.addEventListener("click", (e) => {
    e.stopPropagation();
    const nextState = !toolsDropdownEl?.classList.contains("open");
    setDropdownOpen(nextState);
  });

  document.addEventListener("click", (e) => {
    if (toolsDropdownEl && !toolsDropdownEl.contains(e.target)) {
      setDropdownOpen(false);
    }
  });

  closeDropdownLinks.forEach((link) => {
    link.addEventListener("click", () => {
      setDropdownOpen(false);
      openView("hub", false);
    });
  });

  function openView(viewName, shouldScrollTop = true) {
    if (!viewName) return;
    setDropdownOpen(false);

    viewEls.forEach((el) => {
      const isMatch = el.dataset.view === viewName;
      el.classList.toggle("hidden", !isMatch);
    });

    navViewBtns.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.openView === viewName);
    });

    if (viewName === "hub") {
      requestAnimationFrame(updateCarousel);
    }

    if (shouldScrollTop) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  viewTriggers.forEach((trigger) => {
    trigger.addEventListener("click", () => {
      openView(trigger.dataset.openView, true);
    });
  });

  function getVisibleSlidesCount() {
    if (window.innerWidth <= 640) return 1;
    if (window.innerWidth <= 960) return 2;
    return 3;
  }

  function updateCarousel() {
    if (!carouselTrackEl || !carouselViewportEl) return;
    const slides = carouselTrackEl.querySelectorAll(".carousel-slide");
    const totalSlides = slides.length;
    if (!totalSlides) return;

    const visibleCount = getVisibleSlidesCount();
    const maxIndex = Math.max(0, totalSlides - visibleCount);
    if (carouselIndex > maxIndex) carouselIndex = maxIndex;
    if (carouselIndex < 0) carouselIndex = 0;

    const slideWidth = slides[0].getBoundingClientRect().width;
    const gap = 16;
    const offset = carouselIndex * (slideWidth + gap);
    carouselTrackEl.style.transform = `translateX(-${offset}px)`;

    if (carouselPrevBtnEl) carouselPrevBtnEl.disabled = carouselIndex <= 0;
    if (carouselNextBtnEl)
      carouselNextBtnEl.disabled = carouselIndex >= maxIndex;

    if (carouselDotsEl) {
      carouselDotsEl.innerHTML = "";
      for (let i = 0; i <= maxIndex; i += 1) {
        const dot = document.createElement("button");
        dot.type = "button";
        dot.className = `carousel-dot ${
          i === carouselIndex ? "active" : ""
        }`.trim();
        dot.setAttribute("aria-label", `Go to tool slide ${i + 1}`);
        dot.addEventListener("click", () => {
          carouselIndex = i;
          updateCarousel();
        });
        carouselDotsEl.appendChild(dot);
      }
    }
  }

  carouselPrevBtnEl?.addEventListener("click", () => {
    carouselIndex -= 1;
    updateCarousel();
  });

  carouselNextBtnEl?.addEventListener("click", () => {
    carouselIndex += 1;
    updateCarousel();
  });

  window.addEventListener("resize", updateCarousel);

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
      "QuickDesk — QuickSend Activity Log",
      "----------------------------------",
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
    openView,
  };

  renderCounters();
  openView("hub", false);
  updateCarousel();
  window.QuickSendTransferTool?.initHost();
})();
