/**
 * ==============================================================================
 * MyoMotion Interactive Application Controller (app.js)
 * ==============================================================================
 * Real-time WebSocket biomechanics telemetry dispatcher, calibration engine,
 * clinical session manager, and device lifecycle controller.
 * ==============================================================================
 */

// Global State
let currentUser = null;
let currentDeviceMac = "";
let currentMode = "elbow"; // "elbow" | "wrist"
let wsConnection = null;
let activeSessionId = null;
let sessionStartTime = null;
let sessionTimerInterval = null;
let lastLoadedHistory = [];
let demoActive = false;
let lastAutoArmMs = 0;

// Calibrated Elbow Curl ROM boundaries (Straight = min, Max Flex = max)
let elbowLimits = {
  min: parseFloat(localStorage.getItem("myomotion_elbow_min")) || 0.0,
  max: parseFloat(localStorage.getItem("myomotion_elbow_max")) || 120.0
};

// Calibrated Wrist Curl ROM boundaries (Bottom = lowest, Top = highest)
let wristLimits = {
  bottom: parseFloat(localStorage.getItem("myomotion_wrist_bottom")) || -40.0,
  top: parseFloat(localStorage.getItem("myomotion_wrist_top")) || 40.0
};

// Minimum %MVC required during a curl to verify active muscle engagement
const EMG_REP_THRESHOLD = 20.0;

// Session Tracking Peak Metrics
let sessionMetrics = {
  maxFlexion: 0.0,
  maxExtension: 0.0,
  peakMvc: 0.0,
  emgSum: 0.0,
  emgCount: 0,
  reps: 0,
  repState: "waiting_straight",
  peakEmgInRep: 0.0
};

// Oscilloscope buffer
const emgHistory = new Array(120).fill(0);

// Theme Helpers
function applyTheme(theme) {
  const isDark = theme === "dark";
  document.body.classList.toggle("dark", isDark);
  document.documentElement.classList.toggle("dark", isDark);
  localStorage.setItem("myomotion_theme", isDark ? "dark" : "light");

  const btnLight = document.getElementById("btn-theme-light");
  const btnDark = document.getElementById("btn-theme-dark");
  if (btnLight) btnLight.classList.toggle("active", !isDark);
  if (btnDark) btnDark.classList.toggle("active", isDark);

  window.dispatchEvent(new CustomEvent("myomotion:themechange", { detail: { isDark } }));
  drawOscilloscope();
}

function initTheme() {
  const savedTheme = localStorage.getItem("myomotion_theme") || "dark";
  applyTheme(savedTheme);
}

function toggleTheme() {
  const isDark = document.body.classList.contains("dark");
  applyTheme(isDark ? "light" : "dark");
}

function showToast(message, type = "success") {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = `apple-toast ${type === "success" ? "toast-success" : "toast-error"}`;

  const iconSvg = type === "success"
    ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--bio)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><polyline points="20 6 9 17 4 12"></polyline></svg>`
    : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--danger)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`;

  toast.innerHTML = `
    <div style="display:flex; align-items:center;">${iconSvg}</div>
    <span style="flex: 1;">${message}</span>
  `;

  container.appendChild(toast);
  setTimeout(() => {
    toast.style.transition = "all 0.3s ease";
    toast.style.opacity = "0";
    toast.style.transform = "translateY(-10px)";
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// Check session authentication on load
async function checkAuth() {
  try {
    const res = await fetch("/api/auth/me");
    if (!res.ok) {
      if (!window.location.pathname.includes("login")) {
        window.location.href = "/login";
      }
      return null;
    }
    const user = await res.json();
    currentUser = user;

    const userNameEl = document.getElementById("sidebar-user-name");
    const userRoleEl = document.getElementById("sidebar-user-role");
    const userAvatarEl = document.getElementById("sidebar-user-avatar");
    if (userNameEl) userNameEl.textContent = user.username;
    if (userRoleEl) userRoleEl.textContent = user.is_admin ? "Admin" : "Patient";
    if (userAvatarEl && user.username) userAvatarEl.textContent = user.username.charAt(0).toUpperCase();

    return user;
  } catch (err) {
    if (!window.location.pathname.includes("login")) {
      window.location.href = "/login";
    }
    return null;
  }
}

// Reusable Studio Confirmation Popup Modal (Replaces native confirm() + secures Logout/Reset/Stop)
function ensureConfirmModal() {
  let backdrop = document.getElementById("studio-confirm-modal");
  if (backdrop) return backdrop;

  backdrop = document.createElement("div");
  backdrop.id = "studio-confirm-modal";
  backdrop.className = "modal-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-labelledby", "confirm-modal-title");
  backdrop.innerHTML = `
    <div class="modal-card">
      <div class="modal-head">
        <div class="modal-title-row">
          <span id="confirm-modal-icon" class="modal-icon danger"></span>
          <h2 id="confirm-modal-title" class="modal-title">Confirm action</h2>
        </div>
        <button type="button" id="confirm-modal-close" class="icon-btn" aria-label="Close dialog">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>
      <p id="confirm-modal-message" class="modal-body"></p>
      <div class="modal-actions">
        <button type="button" id="confirm-modal-cancel" class="btn">Cancel</button>
        <button type="button" id="confirm-modal-ok" class="btn btn-danger">Confirm</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  return backdrop;
}

function showConfirmModal({ title, message, confirmText = "Confirm", variant = "danger" }) {
  return new Promise((resolve) => {
    const backdrop = ensureConfirmModal();
    const titleEl = document.getElementById("confirm-modal-title");
    const msgEl = document.getElementById("confirm-modal-message");
    const iconEl = document.getElementById("confirm-modal-icon");
    const okBtn = document.getElementById("confirm-modal-ok");
    const cancelBtn = document.getElementById("confirm-modal-cancel");
    const closeBtn = document.getElementById("confirm-modal-close");

    titleEl.textContent = title;
    msgEl.textContent = message;
    okBtn.textContent = confirmText;

    const btnClass = variant === "danger"
      ? "btn btn-danger"
      : (variant === "warn" ? "btn btn-warn" : (variant === "bio" ? "btn btn-bio" : "btn btn-primary"));
    okBtn.className = btnClass;
    iconEl.className = `modal-icon ${variant}`;

    const iconSvgs = {
      danger: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`,
      warn: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`,
      bio: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`,
      primary: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>`,
    };
    iconEl.innerHTML = iconSvgs[variant] || iconSvgs.danger;

    const cleanup = (result) => {
      backdrop.classList.remove("open");
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      closeBtn.onclick = null;
      backdrop.onclick = null;
      document.removeEventListener("keydown", onKey);
      resolve(result);
    };

    const onKey = (e) => {
      if (e.key === "Escape") cleanup(false);
    };

    okBtn.onclick = () => cleanup(true);
    cancelBtn.onclick = () => cleanup(false);
    closeBtn.onclick = () => cleanup(false);
    backdrop.onclick = (e) => {
      if (e.target === backdrop) cleanup(false);
    };
    document.addEventListener("keydown", onKey);

    backdrop.classList.add("open");
    setTimeout(() => okBtn.focus(), 30);
  });
}

async function handleLogout() {
  const confirmed = await showConfirmModal({
    title: "Sign out of MyoMotion?",
    message: "You will need to sign in again to access live ESP32 telemetry and clinical rehabilitation records.",
    confirmText: "Sign out",
    variant: "danger"
  });
  if (!confirmed) return;

  try {
    await fetch("/api/auth/logout", { method: "POST" });
  } catch (e) {}
  showToast("Session closed.", "success");
  setTimeout(() => {
    window.location.href = "/login";
  }, 500);
}

// WebSocket Live Telemetry Stream
function connectWebSocket() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${protocol}//${window.location.host}/ws/telemetry`;

  wsConnection = new WebSocket(wsUrl);

  wsConnection.onopen = () => {
    console.log("[WS] Telemetry pipe established.");
    checkCurrentDeviceStatus();
  };

  wsConnection.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === "telemetry") {
        if (!currentDeviceMac || currentDeviceMac === msg.mac) {
          // Stop demo preview automatically when real ESP32 packets arrive
          if (demoActive) toggleDemoMode(false);
          handleIncomingTelemetry(msg.mac, msg.data);
        }
      } else if (msg.type === "device_status") {
        if (!currentDeviceMac || currentDeviceMac === msg.mac) {
          updateDeviceStatusBadge(msg.is_online, msg.is_online ? "Hardware Connected" : "Sensor Offline");
        }
      }
    } catch (e) {}
  };

  wsConnection.onclose = () => {
    console.log("[WS] Pipe disconnected. Reconnecting in 3s...");
    updateDeviceStatusBadge(false, "Server Reconnecting...");
    setTimeout(connectWebSocket, 3000);
  };

  wsConnection.onerror = () => {
    updateDeviceStatusBadge(false, "Server Disconnected");
  };
}

async function checkCurrentDeviceStatus() {
  if (!currentDeviceMac) {
    updateDeviceStatusBadge(false, "No Device Selected");
    return;
  }
  try {
    const res = await fetch(`/api/devices/${currentDeviceMac}/status`);
    if (res.ok) {
      const data = await res.json();
      updateDeviceStatusBadge(data.is_online, data.is_online ? "Hardware Connected" : "Sensor Offline");
    } else {
      updateDeviceStatusBadge(false, "Sensor Offline");
    }
  } catch (e) {
    updateDeviceStatusBadge(false, "Sensor Offline");
  }
}

function updateDeviceStatusBadge(isOnline, customText = "") {
  const dot = document.getElementById("device-status-dot");
  const text = document.getElementById("device-status-text");
  if (!dot || !text) return;

  if (isOnline) {
    dot.className = "status-dot online";
    text.textContent = customText || "Hardware Connected";
  } else {
    dot.className = "status-dot offline";
    text.textContent = customText || (currentDeviceMac ? "Sensor Offline" : "No Device Selected");
  }
}

function updateElbowBoundsUI() {
  const boundsEl = document.getElementById("elbow-rom-bounds");
  if (boundsEl) {
    boundsEl.textContent = `${elbowLimits.min.toFixed(1)}° → ${elbowLimits.max.toFixed(1)}°`;
  }
  if (window.armRenderer) {
    window.armRenderer.setElbowLimits(elbowLimits.min, elbowLimits.max);
  }
}

function updateWristBoundsUI() {
  const boundsEl = document.getElementById("wrist-rom-bounds");
  if (boundsEl) {
    boundsEl.textContent = `${wristLimits.bottom.toFixed(1)}° → ${wristLimits.top >= 0 ? "+" : ""}${wristLimits.top.toFixed(1)}°`;
  }
  if (window.armRenderer) {
    window.armRenderer.setWristLimits(wristLimits.bottom, wristLimits.top);
  }
}

function toggleDemoMode(forceState) {
  demoActive = typeof forceState === "boolean" ? forceState : !demoActive;
  if (window.armRenderer) {
    window.armRenderer.setDemoMode(demoActive);
  }
  const btn = document.getElementById("demo-toggle-btn");
  const lbl = document.getElementById("demo-toggle-label");
  if (btn) {
    btn.classList.toggle("btn-primary", demoActive);
    btn.classList.toggle("primary", demoActive);
  }
  if (lbl) {
    lbl.textContent = demoActive ? "Stop Demo" : "Live Demo";
  }
  if (!demoActive) {
    checkCurrentDeviceStatus();
  }
}

function handleIncomingTelemetry(mac, data) {
  if (mac !== "DEMO") {
    if (!currentDeviceMac && mac) {
      currentDeviceMac = mac;
      localStorage.setItem("myomotion_active_mac", mac);
    }
    updateDeviceStatusBadge(data.is_online !== false, data.is_online !== false ? "Hardware Connected" : "Sensor Offline");

    // ESP32 boots into MODE_IDLE (EMG only, gyro parked) until armed via MQTT command.
    // Auto-arm into active dashboard mode (elbow or wrist) immediately so gyro starts streaming!
    if (data.mode === "idle" && currentDeviceMac) {
      const now = Date.now();
      if (now - lastAutoArmMs > 2500) {
        lastAutoArmMs = now;
        dispatchCommand(`mode:${currentMode}`, true);
      }
    }
  } else {
    updateDeviceStatusBadge(true, "Live Demo Active");
  }

  // Sync calibrated Elbow Straight/Max Flex limits from hardware telemetry if present
  if (typeof data.elbow_min === "number" && typeof data.elbow_max === "number") {
    elbowLimits.min = data.elbow_min;
    elbowLimits.max = data.elbow_max;
    localStorage.setItem("myomotion_elbow_min", String(elbowLimits.min));
    localStorage.setItem("myomotion_elbow_max", String(elbowLimits.max));
    updateElbowBoundsUI();
  }

  // Sync calibrated Wrist Bottom/Top limits from hardware telemetry if present
  if (typeof data.bottom === "number" && typeof data.top === "number") {
    wristLimits.bottom = data.bottom;
    wristLimits.top = data.top;
    localStorage.setItem("myomotion_wrist_bottom", String(wristLimits.bottom));
    localStorage.setItem("myomotion_wrist_top", String(wristLimits.top));
    updateWristBoundsUI();
  }

  // Update 3D canvas renderer if available
  if (window.armRenderer) {
    window.armRenderer.updateData(data);
  }

  // Update HUD Metrics
  const angle = data.angle || 0;
  const pitch = data.pitch || 0;
  const raw = data.raw || 0;
  const percent = data.percent !== null && data.percent !== undefined ? data.percent : 0;
  const mvc = data.mvc || 0;

  const angleValEl = document.getElementById("hud-primary-angle");
  const angleLabelEl = document.getElementById("hud-primary-angle-label");
  const subAngleValEl = document.getElementById("hud-secondary-angle");
  const romBarEl = document.getElementById("hud-rom-bar");
  const emgPercentEl = document.getElementById("hud-emg-percent");
  const emgBarEl = document.getElementById("hud-emg-bar");
  const emgRawEl = document.getElementById("hud-emg-raw");
  const mvcValEl = document.getElementById("hud-mvc-peak");
  const repStatusEl = document.getElementById("hud-rep-status");

  if (currentMode === "elbow") {
    const elbowSpan = elbowLimits.max - elbowLimits.min;
    const elbowPct = Math.abs(elbowSpan) >= 5.0
      ? Math.max(0, Math.min(100, ((angle - elbowLimits.min) / elbowSpan) * 100))
      : 0;
    if (angleValEl) angleValEl.textContent = `${angle.toFixed(1)}°`;
    if (angleLabelEl) angleLabelEl.textContent = "Elbow Curl Angle";
    if (subAngleValEl) subAngleValEl.textContent = `Curl Progress: ${Math.round(elbowPct)}% (${elbowLimits.min.toFixed(0)}° → ${elbowLimits.max.toFixed(0)}°)`;
    if (romBarEl) {
      romBarEl.style.width = `${Math.round(elbowPct)}%`;
      romBarEl.style.backgroundColor = elbowPct >= 75 ? "var(--bio)" : (elbowPct <= 25 ? "var(--warn)" : "var(--accent)");
    }
  } else {
    const romSpan = wristLimits.top - wristLimits.bottom;
    const progressPct = Math.abs(romSpan) >= 5.0
      ? Math.max(0, Math.min(100, ((pitch - wristLimits.bottom) / romSpan) * 100))
      : 50;
    if (angleValEl) angleValEl.textContent = `${pitch >= 0 ? "+" : ""}${pitch.toFixed(1)}°`;
    if (angleLabelEl) angleLabelEl.textContent = "Wrist Curl Angle (Sagittal)";
    if (subAngleValEl) subAngleValEl.textContent = `Curl Progress: ${Math.round(progressPct)}% (${wristLimits.bottom.toFixed(0)}° → ${wristLimits.top.toFixed(0)}°)`;
    if (romBarEl) {
      romBarEl.style.width = `${Math.round(progressPct)}%`;
      romBarEl.style.backgroundColor = progressPct >= 75 ? "var(--bio)" : (progressPct <= 25 ? "var(--warn)" : "var(--accent)");
    }
  }

  if (emgPercentEl) emgPercentEl.textContent = `${Math.round(percent)}%`;
  if (emgBarEl) emgBarEl.style.width = `${Math.min(100, Math.round(percent))}%`;
  if (emgRawEl) emgRawEl.textContent = `ADC: ${raw}`;
  if (mvcValEl) mvcValEl.textContent = `MVC: ${Math.round(mvc)}`;

  // Sync rising history sheet mini summary bar (if on full-screen rehab studio)
  const miniAngle = document.getElementById("mini-angle");
  const miniEmg = document.getElementById("mini-emg");
  const miniReps = document.getElementById("mini-reps");
  if (miniAngle) {
    miniAngle.textContent = currentMode === "elbow"
      ? `${angle.toFixed(1)}°`
      : `${pitch >= 0 ? "+" : ""}${pitch.toFixed(1)}°`;
  }
  if (miniEmg) miniEmg.textContent = `${Math.round(percent)}%`;
  if (miniReps) miniReps.textContent = String(sessionMetrics.reps);

  // Push to oscilloscope buffer
  emgHistory.push(percent);
  emgHistory.shift();
  drawOscilloscope();

  // If session is active, accumulate clinical metrics & run Rep State Machine
  if (activeSessionId) {
    if (currentMode === "elbow") {
      if (angle > sessionMetrics.maxFlexion) sessionMetrics.maxFlexion = angle;
      if (angle < sessionMetrics.maxExtension) sessionMetrics.maxExtension = angle;

      const span = elbowLimits.max - elbowLimits.min;
      const effectiveSpan = Math.abs(span) >= 10.0 ? span : 120.0;
      const effectiveMin = Math.abs(span) >= 10.0 ? elbowLimits.min : 0.0;
      const progress = (angle - effectiveMin) / effectiveSpan;

      if (sessionMetrics.repState === "waiting_straight" || sessionMetrics.repState === "at_max") {
        if (progress <= 0.25) {
          sessionMetrics.repState = "at_straight";
          sessionMetrics.peakEmgInRep = percent;
          if (repStatusEl) repStatusEl.textContent = `Straight ✓ — Curl UP to Max Flex + Biceps EMG ≥ ${EMG_REP_THRESHOLD}% ↑`;
        } else if (sessionMetrics.repState === "waiting_straight") {
          if (repStatusEl) repStatusEl.textContent = `Straighten arm to Min position to start →`;
        }
      } else if (sessionMetrics.repState === "at_straight") {
        if (percent > sessionMetrics.peakEmgInRep) sessionMetrics.peakEmgInRep = percent;

        if (progress >= 0.75) {
          if (sessionMetrics.peakEmgInRep >= EMG_REP_THRESHOLD) {
            sessionMetrics.reps++;
            sessionMetrics.repState = "at_max";
            const repsEl = document.getElementById("hud-reps-count");
            if (repsEl) repsEl.textContent = sessionMetrics.reps;
            if (repStatusEl) repStatusEl.textContent = `Rep #${sessionMetrics.reps} counted! Straighten arm back down →`;
          } else {
            if (repStatusEl) repStatusEl.textContent = `At Max Flex — engage Biceps ≥ ${EMG_REP_THRESHOLD}% MVC!`;
          }
        }
      }
    } else {
      if (pitch > sessionMetrics.maxFlexion) sessionMetrics.maxFlexion = pitch;
      if (pitch < sessionMetrics.maxExtension) sessionMetrics.maxExtension = pitch;

      const span = wristLimits.top - wristLimits.bottom;
      const effectiveSpan = Math.abs(span) >= 10.0 ? span : 80.0;
      const effectiveBottom = Math.abs(span) >= 10.0 ? wristLimits.bottom : -40.0;
      const progress = (pitch - effectiveBottom) / effectiveSpan;

      if (sessionMetrics.repState === "waiting_bottom" || sessionMetrics.repState === "at_top") {
        if (progress <= 0.25) {
          sessionMetrics.repState = "at_bottom";
          sessionMetrics.peakEmgInRep = percent;
          if (repStatusEl) repStatusEl.textContent = `Bottom ✓ — Curl UP to Top + Forearm EMG ≥ ${EMG_REP_THRESHOLD}% ↑`;
        } else if (sessionMetrics.repState === "waiting_bottom") {
          if (repStatusEl) repStatusEl.textContent = `Lower wrist to Bottom position to start ↓`;
        }
      } else if (sessionMetrics.repState === "at_bottom") {
        if (percent > sessionMetrics.peakEmgInRep) sessionMetrics.peakEmgInRep = percent;

        if (progress >= 0.75) {
          if (sessionMetrics.peakEmgInRep >= EMG_REP_THRESHOLD) {
            sessionMetrics.reps++;
            sessionMetrics.repState = "at_top";
            const repsEl = document.getElementById("hud-reps-count");
            if (repsEl) repsEl.textContent = sessionMetrics.reps;
            if (repStatusEl) repStatusEl.textContent = `Rep #${sessionMetrics.reps} counted! Lower back to Bottom ↓`;
          } else {
            if (repStatusEl) repStatusEl.textContent = `At Top — squeeze Forearm ≥ ${EMG_REP_THRESHOLD}% MVC!`;
          }
        }
      }
    }

    if (percent > sessionMetrics.peakMvc) sessionMetrics.peakMvc = percent;
    sessionMetrics.emgSum += percent;
    sessionMetrics.emgCount++;
  }
}

window.handleIncomingTelemetry = handleIncomingTelemetry;

// HiDPI Retina Clinical Oscilloscope Visualizer
function drawOscilloscope() {
  const canvas = document.getElementById("emg-oscilloscope");
  if (!canvas) return;

  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(200, Math.floor(rect.width || 380));
  const h = Math.max(120, Math.floor(rect.height || 156));
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const isDark = document.body.classList.contains("dark");
  const gridColor = isDark ? "rgba(244,236,224,0.07)" : "rgba(25,24,22,0.07)";
  const lineColor = isDark ? "#38b29a" : "#1e7d6b";

  // Horizontal clinical grid lines (25%, 50%, 75%)
  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1;
  [0.25, 0.5, 0.75].forEach((ratio) => {
    const gy = Math.round(h * ratio) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
    ctx.stroke();
  });

  // 20% Rep verification threshold dashed line
  const threshY = h - (EMG_REP_THRESHOLD / 120.0) * (h - 20) - 10;
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = isDark ? "rgba(230, 106, 53, 0.50)" : "rgba(200, 75, 22, 0.45)";
  ctx.beginPath();
  ctx.moveTo(0, threshY);
  ctx.lineTo(w, threshY);
  ctx.stroke();
  ctx.restore();

  // Waveform stroke
  ctx.beginPath();
  const step = w / (emgHistory.length - 1);
  for (let i = 0; i < emgHistory.length; i++) {
    const val = emgHistory[i];
    const y = h - (val / 120.0) * (h - 20) - 10;
    const x = i * step;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }

  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 2.2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();

  // Soft clinical gradient fill
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, isDark ? "rgba(56, 178, 154, 0.25)" : "rgba(30, 125, 107, 0.18)");
  grad.addColorStop(1, "rgba(56, 178, 154, 0.0)");
  ctx.fillStyle = grad;
  ctx.fill();
}

// Mode Selection Handler
function switchRehabMode(mode, silent = false) {
  currentMode = mode.toLowerCase() === "wrist" ? "wrist" : "elbow";
  if (window.armRenderer) {
    window.armRenderer.setMode(currentMode);
  }

  document.querySelectorAll(".segmented-option[data-mode]").forEach((btn) => {
    const active = btn.dataset.mode === currentMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });

  const stageModeBadge = document.getElementById("stage-mode-badge");
  if (stageModeBadge) {
    stageModeBadge.textContent = currentMode === "wrist" ? "Wrist Curl" : "Bicep Curl";
    stageModeBadge.className = currentMode === "wrist"
      ? "user-role-badge badge-warn"
      : "user-role-badge";
  }
  const miniMode = document.getElementById("mini-mode");
  if (miniMode) miniMode.textContent = currentMode === "wrist" ? "Wrist Curl" : "Bicep Curl";

  const elbowCalBar = document.getElementById("elbow-rom-calibration");
  const wristCalBar = document.getElementById("wrist-rom-calibration");
  if (elbowCalBar) elbowCalBar.style.display = currentMode === "elbow" ? "flex" : "none";
  if (wristCalBar) wristCalBar.style.display = currentMode === "wrist" ? "flex" : "none";

  updateElbowBoundsUI();
  updateWristBoundsUI();

  if (currentDeviceMac) {
    dispatchCommand(`mode:${currentMode}`, silent);
  }

  if (!silent) {
    showToast(`Switched pipeline to ${currentMode === "wrist" ? "WRIST CURL" : "ELBOW CURL"} mode.`, "success");
  }
}

// Command Dispatcher (Tare, Elbow Min/Max, Wrist Bottom/Top, Calibrate, Baseline, Reset)
async function dispatchCommand(cmd, silent = false) {
  if (!currentDeviceMac) {
    if (!silent) showToast("Please select or add a device in Settings first.", "error");
    return;
  }

  // Require confirmation popup before clearing calibrated limits or MVC
  if (cmd === "reset" || cmd === "elbow:reset" || cmd === "wrist:reset") {
    const labels = {
      reset: {
        title: "Reset MyoWare MVC calibration?",
        message: "This clears the stored 100% MVC peak and 0% rest baseline on your ESP32 sensor node."
      },
      "elbow:reset": {
        title: "Reset elbow ROM limits?",
        message: "Calibrated Straight (Min) and Max Flex boundaries will return to the default 0° → 120° range."
      },
      "wrist:reset": {
        title: "Reset wrist curl ROM limits?",
        message: "Calibrated Bottom and Top pitch boundaries will return to the default -40° → +40° range."
      }
    };
    const confirmed = await showConfirmModal({
      ...labels[cmd],
      confirmText: "Reset calibration",
      variant: "warn"
    });
    if (!confirmed) return;
  }

  try {
    const res = await fetch("/api/devices/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mac_address: currentDeviceMac,
        command: cmd
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Command failed.");

    if (silent) return;

    if (cmd === "tare") {
      showToast("Baseline angle zeroed (0°).", "success");
    } else if (cmd === "elbow:min") {
      showToast("Elbow STRAIGHT (Min) position calibrated.", "success");
    } else if (cmd === "elbow:max") {
      showToast("Elbow MAX FLEX (Max) position calibrated.", "success");
    } else if (cmd === "elbow:reset") {
      elbowLimits.min = 0.0;
      elbowLimits.max = 120.0;
      localStorage.setItem("myomotion_elbow_min", "0");
      localStorage.setItem("myomotion_elbow_max", "120");
      updateElbowBoundsUI();
      showToast("Elbow Straight/Max limits reset to 0° / 120°.", "success");
    } else if (cmd === "wrist:bottom") {
      showToast("Wrist Curl BOTTOM (lowest) position calibrated.", "success");
    } else if (cmd === "wrist:top") {
      showToast("Wrist Curl TOP (highest) position calibrated.", "success");
    } else if (cmd === "wrist:reset") {
      wristLimits.bottom = -40.0;
      wristLimits.top = 40.0;
      localStorage.setItem("myomotion_wrist_bottom", "-40");
      localStorage.setItem("myomotion_wrist_top", "40");
      updateWristBoundsUI();
      showToast("Wrist Curl Bottom/Top limits reset to -40° / +40°.", "success");
    } else if (cmd === "calibrate") {
      showToast("MVC Calibration initiated. Flex & squeeze maximum contraction for 3 seconds.", "success");
    } else if (cmd === "baseline") {
      showToast("MyoWare RELAX baseline (0%) captured.", "success");
    } else if (cmd === "reset") {
      showToast("MyoWare calibration reset.", "success");
    } else {
      showToast(`Command '${cmd}' acknowledged by hardware.`, "success");
    }
  } catch (err) {
    if (!silent) showToast(err.message, "error");
  }
}

// Session Lifecycle (Start & Stop)
async function startSession() {
  if (activeSessionId) return;

  const patientName = document.getElementById("session-patient-name")?.value.trim() || "Self";
  const startBtn = document.getElementById("session-start-btn");
  const stopBtn = document.getElementById("session-stop-btn");
  const timerChip = document.getElementById("session-timer-chip");

  try {
    const res = await fetch("/api/rehab/session/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_joint: currentMode,
        patient_name: patientName,
        device_mac: currentDeviceMac || null
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed to start session.");

    activeSessionId = data.session_id;
    sessionStartTime = new Date();

    sessionMetrics = {
      maxFlexion: currentMode === "wrist" ? -90.0 : 0.0,
      maxExtension: 180.0,
      peakMvc: 0.0,
      emgSum: 0.0,
      emgCount: 0,
      reps: 0,
      repState: currentMode === "wrist" ? "waiting_bottom" : "waiting_straight",
      peakEmgInRep: 0.0
    };

    const repsEl = document.getElementById("hud-reps-count");
    if (repsEl) repsEl.textContent = "0";
    const repStatusEl = document.getElementById("hud-rep-status");
    if (repStatusEl) {
      repStatusEl.textContent = currentMode === "wrist"
        ? "Lower wrist to Bottom position to start ↓"
        : "Straighten arm to Min position to start →";
    }

    if (startBtn) startBtn.style.display = "none";
    if (stopBtn) stopBtn.style.display = "inline-flex";
    if (timerChip) timerChip.classList.add("recording");

    const timerEl = document.getElementById("session-timer");
    const miniTimerEl = document.getElementById("mini-timer");
    sessionTimerInterval = setInterval(() => {
      const elapsed = Math.floor((new Date() - sessionStartTime) / 1000);
      const mins = String(Math.floor(elapsed / 60)).padStart(2, "0");
      const secs = String(elapsed % 60).padStart(2, "0");
      if (timerEl) timerEl.textContent = `${mins}:${secs}`;
      if (miniTimerEl) miniTimerEl.textContent = `${mins}:${secs}`;
    }, 1000);

    showToast(`Rehabilitation Session #${activeSessionId} started.`, "success");
  } catch (err) {
    if (!silent) showToast(err.message, "error");
  }
}

async function stopSession() {
  if (!activeSessionId) return;

  const elapsedNow = Math.max(1, Math.floor((new Date() - sessionStartTime) / 1000));
  const minsStr = `${Math.floor(elapsedNow / 60)}m ${elapsedNow % 60}s`;
  const confirmed = await showConfirmModal({
    title: `Finish & archive Session #${activeSessionId}?`,
    message: `Commit ${sessionMetrics.reps} verified reps (${minsStr}, Peak ${Math.round(sessionMetrics.peakMvc)}% MVC) permanently to clinical history.`,
    confirmText: "Commit session",
    variant: "bio"
  });
  if (!confirmed) return;

  const startBtn = document.getElementById("session-start-btn");
  const stopBtn = document.getElementById("session-stop-btn");
  const timerChip = document.getElementById("session-timer-chip");
  clearInterval(sessionTimerInterval);

  const durationSec = Math.max(1, Math.floor((new Date() - sessionStartTime) / 1000));
  const avgMvc = sessionMetrics.emgCount > 0 ? (sessionMetrics.emgSum / sessionMetrics.emgCount) : 0.0;

  try {
    const res = await fetch("/api/rehab/session/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: activeSessionId,
        duration_seconds: durationSec,
        max_flexion_deg: sessionMetrics.maxFlexion === -90.0 ? 0.0 : sessionMetrics.maxFlexion,
        max_extension_deg: sessionMetrics.maxExtension === 180.0 ? 0.0 : sessionMetrics.maxExtension,
        peak_emg_mvc: sessionMetrics.peakMvc,
        avg_emg_mvc: avgMvc,
        reps_count: sessionMetrics.reps
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Failed to commit session.");

    showToast(`Session #${activeSessionId} completed & archived. Total Reps: ${sessionMetrics.reps}`, "success");
    activeSessionId = null;

    if (startBtn) startBtn.style.display = "inline-flex";
    if (stopBtn) stopBtn.style.display = "none";
    if (timerChip) timerChip.classList.remove("recording");
    const timerEl = document.getElementById("session-timer");
    const miniTimerEl = document.getElementById("mini-timer");
    if (timerEl) timerEl.textContent = "00:00";
    if (miniTimerEl) miniTimerEl.textContent = "00:00";

    // Refresh inline history table on Active Rehab immediately after saving!
    if (document.getElementById("rehab-history-tbody")) {
      const rf = document.getElementById("rehab-history-filter")?.value || "";
      loadHistoryRecords(rf, "rehab-history-tbody");
    }
  } catch (err) {
    if (!silent) showToast(err.message, "error");
  }
}

// Device Management for Settings Page
async function loadUserDevices() {
  const container = document.getElementById("devices-list-container");
  if (!container) return;

  try {
    const res = await fetch("/api/devices");
    const devices = await res.json();
    if (!res.ok) throw new Error(devices.detail || "Failed to fetch devices.");

    container.innerHTML = "";
    if (devices.length === 0) {
      container.innerHTML = `
        <div class="text-subtle" style="padding: 24px; text-align: center; font-size: 14px;">
          No hardware nodes registered yet. Enter your ESP32 MAC address on the left.
        </div>`;
      return;
    }

    devices.forEach((d) => {
      if (!currentDeviceMac) {
        currentDeviceMac = d.mac_address;
        localStorage.setItem("myomotion_active_mac", d.mac_address);
        checkCurrentDeviceStatus();
      }
      if (currentDeviceMac === d.mac_address && d.is_online) {
        const now = Date.now();
        if (now - lastAutoArmMs > 2500) {
          lastAutoArmMs = now;
          dispatchCommand(`mode:${currentMode}`, true);
        }
      }
      const isSelected = currentDeviceMac === d.mac_address;

      const card = document.createElement("div");
      card.className = `device-row ${isSelected ? "active-node" : ""}`;

      card.innerHTML = `
        <div style="display:flex; align-items:center; gap:12px;">
          <span class="status-dot ${d.is_online ? "online" : "offline"}"></span>
          <div>
            <div style="font-size:14px; font-weight:600; color:var(--ink);">${escapeHtml(d.device_name)}</div>
            <div class="mono text-subtle" style="font-size:12px;">${escapeHtml(d.mac_address)}</div>
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <span class="user-role-badge ${d.is_online ? "badge-bio" : "badge-danger"}">
            ${d.is_online ? "ONLINE" : "OFFLINE"}
          </span>
          <button type="button" class="btn btn-sm ${isSelected ? "btn-primary" : ""}" onclick="selectActiveDevice('${escapeHtml(d.mac_address)}')">
            ${isSelected ? "Active" : "Select"}
          </button>
          <button type="button" class="btn btn-danger btn-sm" onclick="deleteDevice(${d.id}, '${escapeHtml(d.device_name).replace(/'/g, "\\'")}')" aria-label="Remove device ${escapeHtml(d.device_name)}">
            &times;
          </button>
        </div>
      `;
      container.appendChild(card);
    });
  } catch (err) {
    if (!silent) showToast(err.message, "error");
  }
}

function selectActiveDevice(mac) {
  currentDeviceMac = mac;
  localStorage.setItem("myomotion_active_mac", mac);
  loadUserDevices();
  checkCurrentDeviceStatus();
  showToast(`Device ${mac} designated as active sensor node.`, "success");
}

async function addDeviceHandler(e) {
  e.preventDefault();
  const input = document.getElementById("add-device-mac");
  const nameInput = document.getElementById("add-device-name");
  const rawMac = input.value.trim();
  const name = nameInput?.value.trim() || "MyoMotion Sensor Node";

  if (!rawMac) {
    showToast("Please enter a valid MAC address.", "error");
    return;
  }

  try {
    const res = await fetch("/api/devices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mac_address: rawMac, device_name: name })
    });
    const device = await res.json();
    if (!res.ok) throw new Error(device.detail || "Failed to register node.");

    input.value = "";
    if (nameInput) nameInput.value = "";

    if (device.is_online) {
      showToast(`Device ${device.mac_address} registered and is ONLINE.`, "success");
    } else {
      showToast(`Device ${device.mac_address} registered. Currently offline on MQTT broker.`, "error");
    }

    currentDeviceMac = device.mac_address;
    localStorage.setItem("myomotion_active_mac", device.mac_address);
    loadUserDevices();
    checkCurrentDeviceStatus();
  } catch (err) {
    if (!silent) showToast(err.message, "error");
  }
}

async function deleteDevice(id, deviceName = "") {
  const confirmed = await showConfirmModal({
    title: "Remove wearable sensor node?",
    message: deviceName
      ? `Unlink "${deviceName}" from your clinician account? You can re-pair its MAC address anytime.`
      : "Unlink this ESP32 sensor node from your clinician account? You can re-pair it anytime.",
    confirmText: "Remove node",
    variant: "danger"
  });
  if (!confirmed) return;

  try {
    const res = await fetch(`/api/devices/${id}`, { method: "DELETE" });
    if (!res.ok) throw new Error("Could not remove device.");
    showToast("Device unregistered successfully.", "success");
    loadUserDevices();
  } catch (err) {
    if (!silent) showToast(err.message, "error");
  }
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));
}

function formatSessionDate(isoStr) {
  return new Date(isoStr).toLocaleDateString("en-US", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
  });
}

function formatDuration(sec) {
  const s = Number(sec) || 0;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

// History Records Page & Active Rehab Inline History Sheet
async function loadHistoryRecords(jointFilter = "", tbodyId = "history-table-body") {
  const container = document.getElementById(tbodyId);
  if (!container) return;

  try {
    const url = jointFilter ? `/api/rehab/history?joint=${jointFilter}` : "/api/rehab/history";
    const res = await fetch(url);
    const sessions = await res.json();
    if (!res.ok) throw new Error(sessions.detail || "Failed to load history.");

    lastLoadedHistory = Array.isArray(sessions) ? sessions : [];

    // Update archive summary tiles (if on /history page)
    const sCount = document.getElementById("hist-stat-sessions");
    const sReps = document.getElementById("hist-stat-reps");
    const sRom = document.getElementById("hist-stat-rom");
    const sMvc = document.getElementById("hist-stat-mvc");
    if (sCount) sCount.textContent = lastLoadedHistory.length;
    if (sReps) sReps.textContent = lastLoadedHistory.reduce((acc, s) => acc + (s.reps_count || 0), 0);
    if (sRom) {
      const peakRom = lastLoadedHistory.reduce((acc, s) => Math.max(acc, s.max_flexion_deg || 0), 0);
      sRom.textContent = `${peakRom.toFixed(1)}°`;
    }
    if (sMvc) {
      const peakMvc = lastLoadedHistory.reduce((acc, s) => Math.max(acc, s.peak_emg_mvc || 0), 0);
      sMvc.textContent = `${Math.round(peakMvc)}%`;
    }

    container.innerHTML = "";
    if (lastLoadedHistory.length === 0) {
      container.innerHTML = `<tr><td colspan="9" class="text-subtle" style="text-align:center; padding:32px;">No clinical rehabilitation records logged yet.</td></tr>`;
      return;
    }

    lastLoadedHistory.forEach((s) => {
      const row = document.createElement("tr");
      const patientName = escapeHtml((s.patient_name || "").trim() || "Self");
      const jointBadge = s.target_joint === "elbow" ? "" : "badge-warn";

      row.innerHTML = `
        <td class="mono" style="font-weight:600;">#${s.id}</td>
        <td style="font-weight:600;">${patientName}</td>
        <td class="text-muted">${formatSessionDate(s.start_time)}</td>
        <td><span class="user-role-badge ${jointBadge}">${escapeHtml(s.target_joint.toUpperCase())}</span></td>
        <td class="mono">${s.max_flexion_deg}°</td>
        <td class="mono" style="color:var(--bio); font-weight:600;">${s.peak_emg_mvc}%</td>
        <td class="mono" style="font-weight:600;">${s.reps_count}</td>
        <td class="mono text-muted">${formatDuration(s.duration_seconds)}</td>
        <td class="text-right">
          <button type="button" class="btn btn-danger btn-sm" onclick="deleteHistorySession(${s.id}, '${tbodyId}')" aria-label="Delete session #${s.id}">Delete</button>
        </td>
      `;
      container.appendChild(row);
    });
  } catch (err) {
    if (!silent) showToast(err.message, "error");
  }
}

async function deleteHistorySession(sessionId, tbodyId = "history-table-body") {
  const confirmed = await showConfirmModal({
    title: `Delete clinical session #${sessionId}?`,
    message: "This rehabilitation record and its ROM/sEMG metrics will be permanently removed from the archive.",
    confirmText: "Delete session",
    variant: "danger"
  });
  if (!confirmed) return;

  try {
    const res = await fetch(`/api/rehab/session/${sessionId}`, { method: "DELETE" });
    if (!res.ok) throw new Error("Failed to delete session.");
    showToast(`Session #${sessionId} deleted.`, "success");
    const filterEl = tbodyId === "rehab-history-tbody"
      ? document.getElementById("rehab-history-filter")
      : document.getElementById("history-filter-joint");
    loadHistoryRecords(filterEl?.value || "", tbodyId);
  } catch (err) {
    if (!silent) showToast(err.message, "error");
  }
}

// Floating Settings Bubble Modal Controller (Single-Page Studio)
function openSettingsModal() {
  const modal = document.getElementById("settings-modal");
  if (!modal) return;
  modal.classList.add("open");
  loadUserDevices();
  const navBtn = document.getElementById("nav-settings-btn");
  if (navBtn) navBtn.classList.add("active");
}

function closeSettingsModal() {
  const modal = document.getElementById("settings-modal");
  if (!modal) return;
  modal.classList.remove("open");
  const navBtn = document.getElementById("nav-settings-btn");
  if (navBtn) navBtn.classList.remove("active");
}

function initSettingsModal() {
  const modal = document.getElementById("settings-modal");
  if (!modal) return;

  const openTriggers = [
    document.getElementById("nav-settings-btn"),
    document.getElementById("header-node-chip")
  ];
  openTriggers.forEach((btn) => {
    if (btn) btn.addEventListener("click", openSettingsModal);
  });

  const closeBtn = document.getElementById("close-settings-modal");
  if (closeBtn) closeBtn.addEventListener("click", closeSettingsModal);

  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeSettingsModal();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal.classList.contains("open")) {
      // Only close settings if confirm modal isn't on top
      const confirmOpen = document.getElementById("studio-confirm-modal")?.classList.contains("open");
      if (!confirmOpen) closeSettingsModal();
    }
  });
}

// Smooth 60 FPS Scroll-Driven 3D Shrink Choreography on Active Rehab
function initRehabScrollChoreography() {
  const frame = document.getElementById("hero-3d-frame");
  const hud = document.getElementById("rehab-hud-layer");
  if (!frame || !hud) return;

  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const navLive = document.getElementById("nav-live-btn");
  const navHist = document.getElementById("nav-history-btn");
  let smoothP = 0;

  function tick() {
    const vh = Math.max(window.innerHeight, 600);
    const rawP = Math.max(0, Math.min(1, window.scrollY / (vh * 0.65)));
    smoothP += (rawP - smoothP) * (reduced ? 1 : 0.14);

    const eased = 1 - Math.pow(1 - smoothP, 2.2);
    const scale = 1 - eased * 0.50;
    const translateY = -eased * 16;
    const radius = eased * 38;
    const frameOpacity = 1 - eased * 0.40;

    frame.style.transform = `translate3d(0, ${translateY.toFixed(2)}vh, 0) scale(${scale.toFixed(4)})`;
    frame.style.borderRadius = `${radius.toFixed(1)}px`;
    frame.style.opacity = frameOpacity.toFixed(3);
    frame.classList.toggle("shrunk", eased > 0.14);

    const hudOpacity = Math.max(0, 1 - eased * 1.65);
    const hudLift = -eased * 36;
    hud.style.opacity = hudOpacity.toFixed(3);
    hud.style.transform = `translate3d(0, ${hudLift.toFixed(1)}px, 0)`;
    hud.style.pointerEvents = hudOpacity < 0.12 ? "none" : "";

    // Sync center icon bubbles active highlight as user scrolls between 3D Live & History
    const settingsOpen = document.getElementById("settings-modal")?.classList.contains("open");
    if (navLive && navHist && !settingsOpen) {
      const inHistory = eased > 0.48;
      navLive.classList.toggle("active", !inHistory);
      navHist.classList.toggle("active", inHistory);
    }

    if (window.armRenderer && typeof window.armRenderer.setScrollProgress === "function") {
      window.armRenderer.setScrollProgress(eased);
    }
    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);

  const sheet = document.getElementById("rehab-history-sheet");
  const scrollToHistory = () => {
    closeSettingsModal();
    if (sheet) sheet.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const scrollToTop = () => {
    closeSettingsModal();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  document.getElementById("scroll-to-history-btn")?.addEventListener("click", scrollToHistory);
  document.getElementById("nav-history-btn")?.addEventListener("click", scrollToHistory);
  document.getElementById("scroll-to-top-btn")?.addEventListener("click", scrollToTop);
  document.getElementById("nav-live-btn")?.addEventListener("click", scrollToTop);
}

function exportHistoryCsv() {
  if (!lastLoadedHistory.length) {
    showToast("No session records to export.", "error");
    return;
  }
  const headers = ["Session ID", "Subject", "Start Time", "Joint", "Max Flexion (deg)", "Peak sEMG (%MVC)", "Reps", "Duration (s)"];
  const rows = lastLoadedHistory.map((s) => [
    s.id,
    `"${String(s.patient_name || "Self").replace(/"/g, '""')}"`,
    s.start_time,
    s.target_joint,
    s.max_flexion_deg,
    s.peak_emg_mvc,
    s.reps_count,
    s.duration_seconds
  ]);
  const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `myomotion-sessions-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast("Clinical archive exported to CSV.", "success");
}

function initMicroInteractions() {
  // Cursor-tracking subtle specular spotlight on primary studio cards
  document.querySelectorAll(".spotlight-card").forEach((card) => {
    card.addEventListener("pointermove", (e) => {
      const r = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${e.clientX - r.left}px`);
      card.style.setProperty("--my", `${e.clientY - r.top}px`);
    });
  });

  // Mobile menu drawer toggle
  const menuBtn = document.getElementById("mobile-menu-btn");
  const drawer = document.getElementById("mobile-drawer");
  if (menuBtn && drawer) {
    menuBtn.addEventListener("click", () => {
      const isOpen = drawer.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", String(isOpen));
    });
  }
}

// Global DOM Initialization
document.addEventListener("DOMContentLoaded", async () => {
  initTheme();
  initMicroInteractions();

  const yrEl = document.getElementById("copyright-year");
  if (yrEl) yrEl.textContent = new Date().getFullYear();

  const themeBtn = document.getElementById("theme-toggle-btn");
  if (themeBtn) themeBtn.addEventListener("click", toggleTheme);

  const btnLight = document.getElementById("btn-theme-light");
  const btnDark = document.getElementById("btn-theme-dark");
  if (btnLight) btnLight.addEventListener("click", () => applyTheme("light"));
  if (btnDark) btnDark.addEventListener("click", () => applyTheme("dark"));

  const logoutBtn = document.getElementById("sidebar-logout-btn");
  if (logoutBtn) logoutBtn.addEventListener("click", handleLogout);

  // Authenticate user
  await checkAuth();

  // Load saved device MAC
  currentDeviceMac = localStorage.getItem("myomotion_active_mac") || "";
  checkCurrentDeviceStatus();

  // Initialize 3D Anatomical Kinematics Renderer on Active Rehab page
  const armHost = document.getElementById("arm-simulation-canvas");
  if (armHost && window.ArmKinematicsRenderer) {
    const variant = armHost.dataset.variant || "dashboard";
    window.armRenderer = new ArmKinematicsRenderer("arm-simulation-canvas", {
      variant,
      mode: currentMode
    });
    updateElbowBoundsUI();
    updateWristBoundsUI();
    drawOscilloscope();

    const targetMode = localStorage.getItem("myomotion_target_mode");
    if (targetMode === "wrist" || targetMode === "elbow") {
      localStorage.removeItem("myomotion_target_mode");
      switchRehabMode(targetMode, true);
    }

    initRehabScrollChoreography();

    const resetCamBtn = document.getElementById("reset-cam-btn");
    if (resetCamBtn) {
      resetCamBtn.addEventListener("click", () => {
        if (window.armRenderer) window.armRenderer.resetCamera();
      });
    }
  }

  // Inline Session History sheet on Active Rehab
  if (document.getElementById("rehab-history-tbody")) {
    loadHistoryRecords("", "rehab-history-tbody");
    const rehabFilter = document.getElementById("rehab-history-filter");
    if (rehabFilter) {
      rehabFilter.addEventListener("change", (e) => loadHistoryRecords(e.target.value, "rehab-history-tbody"));
    }
    const rehabExportBtn = document.getElementById("rehab-export-csv-btn");
    if (rehabExportBtn) rehabExportBtn.addEventListener("click", exportHistoryCsv);
  }

  // Hook Segmented mode selector buttons
  document.querySelectorAll(".segmented-option[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => switchRehabMode(btn.dataset.mode));
  });

  // Hook Live Demo preview button
  const demoBtn = document.getElementById("demo-toggle-btn");
  if (demoBtn) {
    demoBtn.addEventListener("click", () => toggleDemoMode());
  }

  // Start live WebSocket stream
  connectWebSocket();

  // Floating Settings Bubble Modal + deep-link hash handling (#history, #settings)
  initSettingsModal();
  if (window.location.hash === "#settings") {
    setTimeout(openSettingsModal, 120);
  } else if (window.location.hash === "#history") {
    setTimeout(() => {
      document.getElementById("rehab-history-sheet")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 180);
  }

  // Settings page / modal forms
  const addDevForm = document.getElementById("add-device-form");
  if (addDevForm) addDevForm.addEventListener("submit", addDeviceHandler);
  if (document.getElementById("devices-list-container")) {
    loadUserDevices();
  }

  // History page
  if (document.getElementById("history-table-body")) {
    loadHistoryRecords();
    const filterSelect = document.getElementById("history-filter-joint");
    if (filterSelect) {
      filterSelect.addEventListener("change", (e) => loadHistoryRecords(e.target.value));
    }
    const exportBtn = document.getElementById("export-csv-btn");
    if (exportBtn) exportBtn.addEventListener("click", exportHistoryCsv);
  }

  // Overview Quick Stats + Recent Sessions preview
  if (document.getElementById("overview-total-sessions")) {
    try {
      const res = await fetch("/api/rehab/history?limit=100");
      const sessions = await res.json();
      if (res.ok && Array.isArray(sessions)) {
        document.getElementById("overview-total-sessions").textContent = sessions.length;
        const totalReps = sessions.reduce((acc, s) => acc + (s.reps_count || 0), 0);
        document.getElementById("overview-total-reps").textContent = totalReps;
        const highestPeak = sessions.reduce((acc, s) => Math.max(acc, s.peak_emg_mvc || 0), 0);
        document.getElementById("overview-peak-mvc").textContent = `${Math.round(highestPeak)}%`;

        const recentBody = document.getElementById("overview-recent-body");
        if (recentBody) {
          recentBody.innerHTML = "";
          if (sessions.length === 0) {
            recentBody.innerHTML = `<tr><td colspan="8" class="text-subtle" style="text-align:center; padding:28px;">No clinical sessions recorded yet. Start a session in Active Rehab.</td></tr>`;
          } else {
            sessions.slice(0, 5).forEach((s) => {
              const tr = document.createElement("tr");
              const patientName = escapeHtml((s.patient_name || "").trim() || "Self");
              const jointBadge = s.target_joint === "elbow" ? "" : "badge-warn";
              tr.innerHTML = `
                <td class="mono" style="font-weight:600;">#${s.id}</td>
                <td style="font-weight:600;">${patientName}</td>
                <td class="text-muted">${formatSessionDate(s.start_time)}</td>
                <td><span class="user-role-badge ${jointBadge}">${escapeHtml(s.target_joint.toUpperCase())}</span></td>
                <td class="mono">${s.max_flexion_deg}°</td>
                <td class="mono" style="color:var(--bio); font-weight:600;">${s.peak_emg_mvc}%</td>
                <td class="mono" style="font-weight:600;">${s.reps_count}</td>
                <td class="mono text-muted">${formatDuration(s.duration_seconds)}</td>
              `;
              recentBody.appendChild(tr);
            });
          }
        }
      }
    } catch (e) {}
  }
});
