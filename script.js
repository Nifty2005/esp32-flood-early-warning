/* ==========================================================================
   ESP32 Smart Flood Early Warning System — Dashboard Controller (v2)
   Sensors: HY-SRF05 Ultrasonic, LM393 Rain Sensor, Analog Water Sensor
   ========================================================================== */

(function () {
  const SENSOR_HEIGHT_CM = 200;
  const MAX_CHART_POINTS = 25;
  const OFFLINE_TIMEOUT_MS = 30000;

  // State
  let thresholds = loadThresholds();
  let isSimulation = !window.isFirebaseConfigured();
  let simTimer = null;
  let offlineCheckTimer = null;
  let firebaseDb = null;
  let currentRef = null;
  let historyRef = null;

  let lastKnownData = null;
  let lastLoggedRisk = null;
  let lastLoggedRain = null;
  let lastLoggedContact = null;
  let readingCount = 0;
  let alarmSoundEnabled = false;
  let audioCtx = null;

  // Simulation baseline state
  let simState = {
    water: 62,
    rainRaw: 3400,
    waterSensorRaw: 180,
    offline: false
  };

  // DOM References
  const el = {
    criticalBanner: document.getElementById("criticalBanner"),
    criticalBannerMsg: document.getElementById("criticalBannerMsg"),
    muteAlarmBtn: document.getElementById("muteAlarmBtn"),
    simBanner: document.getElementById("simBanner"),
    simToggle: document.getElementById("simToggle"),
    riskBadge: document.getElementById("riskBadge"),
    riskText: document.getElementById("riskText"),
    espStatus: document.getElementById("espStatus"),
    espStatusText: document.getElementById("espStatusText"),
    lastUpdated: document.getElementById("lastUpdated"),
    dataSourceLabel: document.getElementById("dataSourceLabel"),

    waterLevelVal: document.getElementById("waterLevelVal"),
    waterGaugeFill: document.getElementById("waterGaugeFill"),
    warnMarker: document.getElementById("warnMarker"),
    critMarker: document.getElementById("critMarker"),
    warnScaleLabel: document.getElementById("warnScaleLabel"),
    critScaleLabel: document.getElementById("critScaleLabel"),
    waterSubtext: document.getElementById("waterSubtext"),

    rainIcon: document.getElementById("rainIcon"),
    rainStatusVal: document.getElementById("rainStatusVal"),
    rainIntensityText: document.getElementById("rainIntensityText"),
    rainRawVal: document.getElementById("rainRawVal"),

    waterSensorPctVal: document.getElementById("waterSensorPctVal"),
    waterContactBadge: document.getElementById("waterContactBadge"),
    waterSensorFill: document.getElementById("waterSensorFill"),
    waterSensorRawVal: document.getElementById("waterSensorRawVal"),

    healthUltrasonic: document.getElementById("healthUltrasonic"),
    healthRain: document.getElementById("healthRain"),
    healthWaterSensor: document.getElementById("healthWaterSensor"),
    healthBuzzer: document.getElementById("healthBuzzer"),

    firebaseConfigStatus: document.getElementById("firebaseConfigStatus"),
    activeModeText: document.getElementById("activeModeText"),
    readingCount: document.getElementById("readingCount"),

    thresholdForm: document.getElementById("thresholdForm"),
    warnInput: document.getElementById("warnInput"),
    critInput: document.getElementById("critInput"),
    resetThresholdsBtn: document.getElementById("resetThresholdsBtn"),
    thresholdFeedback: document.getElementById("thresholdFeedback"),

    alertList: document.getElementById("alertList"),
    clearAlertsBtn: document.getElementById("clearAlertsBtn")
  };

  // Initialize Charts
  const waterChart = new Chart(document.getElementById("waterLevelChart"), {
    type: "line",
    data: {
      labels: [],
      datasets: [{
        label: "Water Level (cm)",
        data: [],
        borderColor: "#1d4ed8",
        backgroundColor: "rgba(37, 99, 235, 0.14)",
        borderWidth: 2.5,
        fill: true,
        tension: 0.3,
        pointRadius: 3
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 250 },
      scales: {
        y: { beginAtZero: true, max: SENSOR_HEIGHT_CM, title: { display: true, text: "cm" } }
      },
      plugins: { legend: { display: false } }
    }
  });

  const waterSensorChart = new Chart(document.getElementById("waterSensorChart"), {
    type: "line",
    data: {
      labels: [],
      datasets: [{
        label: "Surface Water Immersion (%)",
        data: [],
        borderColor: "#0284c7",
        backgroundColor: "rgba(2, 132, 199, 0.14)",
        borderWidth: 2.5,
        fill: true,
        tension: 0.3,
        pointRadius: 3
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 250 },
      scales: {
        y: { beginAtZero: true, max: 100, title: { display: true, text: "%" } }
      },
      plugins: { legend: { display: false } }
    }
  });

  // ------------------------------------------------------------------------
  // Threshold Persistence
  // ------------------------------------------------------------------------
  function loadThresholds() {
    try {
      const saved = JSON.parse(localStorage.getItem("flood_thresholds"));
      if (saved && saved.warn > 0 && saved.crit > saved.warn) return saved;
    } catch (e) {}
    return { warn: 100, crit: 150 };
  }

  function applyThresholdMarkers() {
    el.warnInput.value = thresholds.warn;
    el.critInput.value = thresholds.crit;
    el.warnMarker.style.left = Math.min(100, (thresholds.warn / SENSOR_HEIGHT_CM) * 100) + "%";
    el.critMarker.style.left = Math.min(100, (thresholds.crit / SENSOR_HEIGHT_CM) * 100) + "%";
    el.warnScaleLabel.textContent = `Warn: ${thresholds.warn} cm`;
    el.critScaleLabel.textContent = `Crit: ${thresholds.crit} cm`;
  }

  // ------------------------------------------------------------------------
  // Audio Beep (Web Audio API) for Critical Alerts
  // ------------------------------------------------------------------------
  function playCriticalBeep() {
    if (!alarmSoundEnabled) return;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.18);
    } catch (e) {}
  }

  // ------------------------------------------------------------------------
  // Alert History (Deduplicated on State Transition)
  // ------------------------------------------------------------------------
  function addAlertLog(level, message) {
    const emptyEl = el.alertList.querySelector(".alert-empty");
    if (emptyEl) emptyEl.remove();

    const item = document.createElement("div");
    item.className = `alert-item alert-${level}`;
    const timeStr = new Date().toLocaleTimeString();
    item.innerHTML = `<span><strong>${level.toUpperCase()}:</strong> ${message}</span><span class="alert-time">${timeStr}</span>`;
    el.alertList.prepend(item);

    while (el.alertList.children.length > 30) {
      el.alertList.removeChild(el.alertList.lastChild);
    }
  }

  // ------------------------------------------------------------------------
  // Render Telemetry to Dashboard UI
  // ------------------------------------------------------------------------
  function computeRisk(waterCm, waterSensorPct) {
    if (waterCm >= thresholds.crit || waterSensorPct >= 80) return "CRITICAL";
    if (waterCm >= thresholds.warn || waterSensorPct >= 40) return "WARNING";
    return "NORMAL";
  }

  function updateDashboard(data, appendToChart = true) {
    lastKnownData = data;
    readingCount++;
    el.readingCount.textContent = readingCount;

    const waterCm = Number(data.water_level_cm ?? 0);
    const distCm = Number(data.distance_cm ?? Math.max(0, SENSOR_HEIGHT_CM - waterCm));
    const rainRaw = Number(data.rain_raw ?? 4095);
    const rainStatus = data.rain_status || (rainRaw < 2000 ? "Raining" : "Clear");

    const waterSensorRaw = Number(data.water_sensor_raw ?? 0);
    const waterSensorPct = Number(
      data.water_sensor_pct !== undefined
        ? data.water_sensor_pct
        : Math.min(100, Math.round((waterSensorRaw / 2800) * 100))
    );
    const waterSensorStatus =
      data.water_sensor_status ||
      (waterSensorPct >= 75 ? "Submerged" : waterSensorPct >= 25 ? "Damp / Rising" : "Dry");

    const ultrasonicOk = data.ultrasonic_ok !== false;
    const risk = computeRisk(waterCm, waterSensorPct);
    const buzzerOn = risk === "CRITICAL" || data.buzzer_active === true;
    const ts = data.last_updated ? new Date(data.last_updated) : new Date();

    // Timestamp & Connection Status
    el.lastUpdated.textContent = ts.toLocaleTimeString();
    const isOnline = !data._forceOffline && (Date.now() - ts.getTime() < OFFLINE_TIMEOUT_MS);
    setConnectionStatus(isOnline);

    // Risk Badge & Critical Banner
    el.riskText.textContent = risk;
    el.riskBadge.className = `risk-badge risk-${risk.toLowerCase()}`;
    if (risk === "CRITICAL") {
      el.criticalBanner.classList.remove("hidden");
      el.criticalBannerMsg.textContent = `Water level at ${waterCm.toFixed(1)} cm (Surface Sensor: ${waterSensorPct}%). Immediate action required!`;
      playCriticalBeep();
    } else {
      el.criticalBanner.classList.add("hidden");
    }

    // Ultrasonic Water Level Card
    el.waterLevelVal.textContent = waterCm.toFixed(1);
    const pct = Math.max(0, Math.min(100, (waterCm / SENSOR_HEIGHT_CM) * 100));
    el.waterGaugeFill.style.width = pct + "%";
    el.waterGaugeFill.className = "gauge-fill" + (risk === "CRITICAL" ? " level-crit" : risk === "WARNING" ? " level-warn" : "");
    el.waterSubtext.textContent = `Distance from sensor: ${distCm.toFixed(1)} cm`;

    // LM393 Rain Sensor Card
    el.rainStatusVal.textContent = rainStatus;
    el.rainRawVal.textContent = rainRaw;
    if (rainRaw < 1200) {
      el.rainIcon.textContent = "⛈️";
      el.rainIntensityText.textContent = "Heavy rainfall detected";
    } else if (rainRaw < 2000) {
      el.rainIcon.textContent = "🌧️";
      el.rainIntensityText.textContent = "Light to moderate rain";
    } else {
      el.rainIcon.textContent = "☀️";
      el.rainIntensityText.textContent = "No rain detected on LM393 plate";
    }

    // Surface Water Sensor Card
    el.waterSensorPctVal.textContent = waterSensorPct.toFixed(0);
    el.waterSensorRawVal.textContent = waterSensorRaw;
    el.waterSensorFill.style.width = Math.min(100, waterSensorPct) + "%";
    el.waterContactBadge.textContent = waterSensorStatus;
    if (waterSensorPct < 25) {
      el.waterContactBadge.className = "clarity-badge clarity-clear";
    } else if (waterSensorPct < 75) {
      el.waterContactBadge.className = "clarity-badge clarity-cloudy";
    } else {
      el.waterContactBadge.className = "clarity-badge clarity-muddy";
    }

    // Sensor Health
    el.healthUltrasonic.textContent = ultrasonicOk ? "OK" : "Error";
    el.healthUltrasonic.className = `health-pill ${ultrasonicOk ? "pill-ok" : "pill-err"}`;
    el.healthBuzzer.textContent = buzzerOn ? "ACTIVE" : "Standby";
    el.healthBuzzer.className = `health-pill ${buzzerOn ? "pill-err" : "pill-idle"}`;

    // Deduplicated Alerts (log only on transition)
    if (risk !== lastLoggedRisk) {
      if (risk === "CRITICAL") {
        addAlertLog("critical", `CRITICAL flood condition: ${waterCm.toFixed(1)} cm ultrasonic / ${waterSensorPct}% surface sensor.`);
      } else if (risk === "WARNING") {
        addAlertLog("warning", `WARNING level reached: ${waterCm.toFixed(1)} cm ultrasonic / ${waterSensorPct}% surface sensor.`);
      } else if (lastLoggedRisk !== null) {
        addAlertLog("normal", `Water level receded to ${waterCm.toFixed(1)} cm — Returned to NORMAL.`);
      }
      lastLoggedRisk = risk;
    }

    if (rainStatus !== lastLoggedRain) {
      if (rainStatus === "Raining") {
        addAlertLog("warning", `LM393 Rain Module detected rainfall (AO: ${rainRaw}).`);
      } else if (lastLoggedRain === "Raining") {
        addAlertLog("normal", "Rainfall has stopped.");
      }
      lastLoggedRain = rainStatus;
    }

    if (waterSensorStatus !== lastLoggedContact) {
      if (waterSensorStatus === "Submerged") {
        addAlertLog("critical", `Surface Water Sensor reports SUBMERGED (${waterSensorPct}%).`);
      }
      lastLoggedContact = waterSensorStatus;
    }

    // Update Charts
    if (appendToChart) {
      pushChartPoint(waterChart, ts.toLocaleTimeString(), Number(waterCm.toFixed(1)));
      pushChartPoint(waterSensorChart, ts.toLocaleTimeString(), Number(waterSensorPct.toFixed(0)));
    }
  }

  function pushChartPoint(chart, label, value) {
    chart.data.labels.push(label);
    chart.data.datasets[0].data.push(value);
    if (chart.data.labels.length > MAX_CHART_POINTS) {
      chart.data.labels.shift();
      chart.data.datasets[0].data.shift();
    }
    chart.update();
  }

  function resetCharts() {
    [waterChart, waterSensorChart].forEach((c) => {
      c.data.labels = [];
      c.data.datasets[0].data = [];
      c.update();
    });
  }

  function setConnectionStatus(online) {
    el.espStatus.className = `conn-pill ${online ? "conn-online" : "conn-offline"}`;
    el.espStatusText.textContent = online ? "ESP32 Online" : "ESP32 Offline";
  }

  // ------------------------------------------------------------------------
  // Simulation Mode Engine
  // ------------------------------------------------------------------------
  function startSimulation() {
    stopFirebaseListeners();
    el.simBanner.classList.remove("hidden");
    el.dataSourceLabel.textContent = "Local Simulator (3s interval)";
    el.activeModeText.textContent = "Simulation";
    el.simToggle.checked = true;

    const tick = () => {
      if (simState.offline) {
        setConnectionStatus(false);
        return;
      }
      simState.water = Math.max(10, Math.min(195, simState.water + (Math.random() - 0.48) * 6));
      simState.rainRaw = Math.max(300, Math.min(4095, Math.round(simState.rainRaw + (Math.random() - 0.5) * 160)));
      simState.waterSensorRaw = Math.max(0, Math.min(2800, Math.round(simState.waterSensorRaw + (Math.random() - 0.5) * 120)));

      const pct = Math.min(100, Math.round((simState.waterSensorRaw / 2800) * 100));
      updateDashboard({
        water_level_cm: simState.water,
        distance_cm: SENSOR_HEIGHT_CM - simState.water,
        rain_raw: simState.rainRaw,
        rain_status: simState.rainRaw < 2000 ? "Raining" : "Clear",
        water_sensor_raw: simState.waterSensorRaw,
        water_sensor_pct: pct,
        water_sensor_status: pct >= 75 ? "Submerged" : pct >= 25 ? "Damp / Rising" : "Dry",
        ultrasonic_ok: true,
        last_updated: Date.now()
      });
    };

    tick();
    simTimer = setInterval(tick, 3000);
  }

  function stopSimulation() {
    if (simTimer) {
      clearInterval(simTimer);
      simTimer = null;
    }
    el.simBanner.classList.add("hidden");
  }

  // ------------------------------------------------------------------------
  // Firebase Realtime Database Listener
  // ------------------------------------------------------------------------
  function startFirebaseListeners() {
    stopSimulation();

    if (!window.isFirebaseConfigured()) {
      alert("Firebase is not configured yet. Update firebase-config.js first, or keep Simulation Mode enabled.");
      isSimulation = true;
      startSimulation();
      return;
    }

    el.dataSourceLabel.textContent = "Firebase Realtime Database";
    el.activeModeText.textContent = "Live Hardware";
    el.simToggle.checked = false;
    resetCharts();

    try {
      if (!firebase.apps.length) {
        firebase.initializeApp(window.FIREBASE_CONFIG);
      }
      firebaseDb = firebase.database();

      // Load last 25 historical entries for charts
      historyRef = firebaseDb.ref("flood_monitor/history").limitToLast(MAX_CHART_POINTS);
      historyRef.once("value", (snapshot) => {
        resetCharts();
        snapshot.forEach((child) => {
          const item = child.val();
          const label = item.timestamp ? new Date(item.timestamp).toLocaleTimeString() : "--";
          pushChartPoint(waterChart, label, Number(item.water_level_cm || 0));
          pushChartPoint(waterSensorChart, label, Number(item.water_sensor_pct || 0));
        });
      });

      // Listen for live current readings
      currentRef = firebaseDb.ref("flood_monitor/current");
      currentRef.on("value", (snapshot) => {
        const data = snapshot.val();
        if (data) updateDashboard(data, true);
      });

      // Periodic offline watchdog
      offlineCheckTimer = setInterval(() => {
        if (lastKnownData && lastKnownData.last_updated) {
          const online = Date.now() - Number(lastKnownData.last_updated) < OFFLINE_TIMEOUT_MS;
          setConnectionStatus(online);
        }
      }, 5000);
    } catch (err) {
      console.error("Firebase connection error:", err);
      addAlertLog("critical", "Failed to connect to Firebase. Check firebase-config.js.");
    }
  }

  function stopFirebaseListeners() {
    if (currentRef) { currentRef.off(); currentRef = null; }
    if (historyRef) { historyRef.off(); historyRef = null; }
    if (offlineCheckTimer) { clearInterval(offlineCheckTimer); offlineCheckTimer = null; }
  }

  // ------------------------------------------------------------------------
  // UI Event Listeners
  // ------------------------------------------------------------------------
  el.simToggle.addEventListener("change", () => {
    isSimulation = el.simToggle.checked;
    if (isSimulation) {
      resetCharts();
      startSimulation();
    } else {
      startFirebaseListeners();
    }
  });

  document.querySelectorAll("[data-sim]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-sim");
      simState.offline = false;
      if (mode === "normal") {
        simState.water = 55; simState.rainRaw = 3600; simState.waterSensorRaw = 120;
      } else if (mode === "warning") {
        simState.water = Math.min(thresholds.crit - 12, thresholds.warn + 15);
        simState.rainRaw = 1650; simState.waterSensorRaw = 1350;
      } else if (mode === "critical") {
        simState.water = Math.min(195, thresholds.crit + 18);
        simState.rainRaw = 950; simState.waterSensorRaw = 2450;
      } else if (mode === "storm") {
        simState.water = 178; simState.rainRaw = 520; simState.waterSensorRaw = 2720;
      } else if (mode === "offline") {
        simState.offline = true;
        setConnectionStatus(false);
        addAlertLog("warning", "Simulated ESP32 offline / heartbeat timeout.");
        return;
      }
      const pct = Math.min(100, Math.round((simState.waterSensorRaw / 2800) * 100));
      updateDashboard({
        water_level_cm: simState.water,
        distance_cm: SENSOR_HEIGHT_CM - simState.water,
        rain_raw: simState.rainRaw,
        rain_status: simState.rainRaw < 2000 ? "Raining" : "Clear",
        water_sensor_raw: simState.waterSensorRaw,
        water_sensor_pct: pct,
        water_sensor_status: pct >= 75 ? "Submerged" : pct >= 25 ? "Damp / Rising" : "Dry",
        ultrasonic_ok: true,
        last_updated: Date.now()
      });
    });
  });

  el.thresholdForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const warn = Number(el.warnInput.value);
    const crit = Number(el.critInput.value);
    if (warn >= crit) {
      el.thresholdFeedback.textContent = "Warning level must be lower than Critical level.";
      return;
    }
    thresholds = { warn, crit };
    localStorage.setItem("flood_thresholds", JSON.stringify(thresholds));
    applyThresholdMarkers();
    el.thresholdFeedback.textContent = `Saved! Warn: ${warn} cm, Critical: ${crit} cm.`;
    if (lastKnownData) updateDashboard(lastKnownData, false);
  });

  el.resetThresholdsBtn.addEventListener("click", () => {
    thresholds = { warn: 100, crit: 150 };
    localStorage.setItem("flood_thresholds", JSON.stringify(thresholds));
    applyThresholdMarkers();
    el.thresholdFeedback.textContent = "Reset to defaults (100 cm / 150 cm).";
    if (lastKnownData) updateDashboard(lastKnownData, false);
  });

  el.muteAlarmBtn.addEventListener("click", () => {
    alarmSoundEnabled = !alarmSoundEnabled;
    el.muteAlarmBtn.textContent = alarmSoundEnabled ? "Sound: ON" : "Sound: OFF";
    if (alarmSoundEnabled) playCriticalBeep();
  });

  el.clearAlertsBtn.addEventListener("click", () => {
    el.alertList.innerHTML = '<div class="alert-empty">Alert log cleared. Monitoring active.</div>';
  });

  // ------------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------------
  applyThresholdMarkers();

  if (window.isFirebaseConfigured()) {
    el.firebaseConfigStatus.textContent = "Configured";
    el.firebaseConfigStatus.className = "health-pill pill-ok";
    isSimulation = false;
    startFirebaseListeners();
  } else {
    el.firebaseConfigStatus.textContent = "Placeholder";
    el.firebaseConfigStatus.className = "health-pill pill-warn";
    isSimulation = true;
    startSimulation();
  }
})();
