/* Osaka Intuitive Compass Navigator (iPhone Safari + On-Device GPU-Trained AI) */
(function () {
  "use strict";

  const AI = window.OsakaGPSAI;
  const PLACES = window.OSAKA_PLACES || [];
  const HOTEL = window.OSAKA_HOTEL || null;
  const MY_SPOTS = window.OSAKA_MY_SPOTS || [];
  const OSAKA_CENTER = HOTEL
    ? { lat: HOTEL.lat, lon: HOTEL.lon }
    : { lat: 34.668726, lon: 135.501297 };

  // ---------- App State ----------
  const state = {
    sensorsStarted: false,
    simMode: false,
    simWalkTimer: null,
    pinMode: false,
    arStream: null,

    // Position (AI-fused)
    pos: null, // { lat, lon }
    rawGps: null, // { lat, lon, accuracy, time }
    lastGpsTime: 0,
    manualPinTime: 0,
    gpsAccuracy: null,

    // Compass & Motion
    hasCompass: false,
    headingDeg: 0, // smoothed 0..359 (0=North)
    emaSin: 0,
    emaCos: 1,
    compassAccuracy: 15,
    displayArrowDeg: 0,

    // PDR Step Counter
    stepCount: 0,
    stepsSinceGps: 0,
    gravityLP: 9.81,
    lastStepTime: 0,

    // AI Diagnostics
    lastWeights: { gpsWeight: 0.5, compassWeight: 0.85 },
    rejectedSpikes: 0,
    canyonInfo: { score: 0.15, zoneName: "오사카" },

    // Navigation
    activeArea: "내 일정",
    dest: null, // { name, jp, lat, lon, tip }
    routeCoords: [], // Array of [lat, lon]
    routeSteps: [], // Parsed OSRM turn-by-turn steps
    routeDistanceM: null,
    lastRouteFetchPos: null,
    lastRouteFetchTime: 0,
    displayPos: null, // Smooth 60fps interpolated display position
  };

  // ---------- DOM Elements ----------
  const el = {
    sensorBanner: document.getElementById("sensor-banner"),
    btnStartSensors: document.getElementById("btn-start-sensors"),
    btnSimToggle: document.getElementById("btn-sim-toggle"),
    hudCard: document.getElementById("hud-card"),
    statusPill: document.getElementById("status-pill"),
    statusText: document.getElementById("status-text"),
    aiPill: document.getElementById("ai-pill"),
    compassTicks: document.getElementById("compass-ticks"),
    arrowWrap: document.getElementById("arrow-wrap"),
    turnInstruction: document.getElementById("turn-instruction"),
    nextTurnBanner: document.getElementById("next-turn-banner"),
    nextStepHint: document.getElementById("next-step-hint"),
    destName: document.getElementById("dest-name"),
    destJp: document.getElementById("dest-jp"),
    destDist: document.getElementById("dest-dist"),
    destEta: document.getElementById("dest-eta"),
    btnGoHotel: document.getElementById("btn-go-hotel"),
    btnArMode: document.getElementById("btn-ar-mode"),
    btnPinMode: document.getElementById("btn-pin-mode"),
    btnAppleMaps: document.getElementById("btn-apple-maps"),
    calibHint: document.getElementById("calib-hint"),

    // Simulator
    simPanel: document.getElementById("sim-panel"),
    simHeadingVal: document.getElementById("sim-heading-val"),
    simHeadingSlider: document.getElementById("sim-heading-slider"),
    btnSimStep: document.getElementById("btn-sim-step"),
    btnSimWalk: document.getElementById("btn-sim-walk"),
    btnSimSpike: document.getElementById("btn-sim-spike"),

    // Pin Banner
    pinBanner: document.getElementById("pin-banner"),
    btnPinCancel: document.getElementById("btn-pin-cancel"),

    // Map Controls
    btnTileSwitch: document.getElementById("btn-tile-switch"),
    btnLocalTest: document.getElementById("btn-local-test"),
    btnRecenter: document.getElementById("btn-recenter"),
    btnFitRoute: document.getElementById("btn-fit-route"),
    btnMapExpand: document.getElementById("btn-map-expand"),
    mapCanvas: document.getElementById("map"),
    routeStepsBox: document.getElementById("route-steps-box"),
    routeStepsList: document.getElementById("route-steps-list"),

    // Search & Places
    searchForm: document.getElementById("search-form"),
    searchInput: document.getElementById("search-input"),
    searchResults: document.getElementById("search-results"),
    areaTabs: document.getElementById("area-tabs"),
    placesList: document.getElementById("places-list"),

    // AI Stats
    aiDevice: document.getElementById("ai-device"),
    aiReduction: document.getElementById("ai-reduction"),
    aiCanyon: document.getElementById("ai-canyon"),
    aiWeights: document.getElementById("ai-weights"),
    aiSteps: document.getElementById("ai-steps"),
    aiRejected: document.getElementById("ai-rejected"),

    // AR Overlay
    arOverlay: document.getElementById("ar-overlay"),
    arVideo: document.getElementById("ar-video"),
    arDestName: document.getElementById("ar-dest-name"),
    arDestDist: document.getElementById("ar-dest-dist"),
    arArrowWrap: document.getElementById("ar-arrow-wrap"),
    arInstruction: document.getElementById("ar-instruction"),
    btnArClose: document.getElementById("btn-ar-close"),
  };

  // ---------- Math / Geo Utilities ----------
  const TO_RAD = Math.PI / 180;
  const TO_DEG = 180 / Math.PI;

  function norm360(deg) {
    return ((deg % 360) + 360) % 360;
  }

  function norm180(deg) {
    let d = norm360(deg);
    if (d > 180) d -= 360;
    return d;
  }

  function haversineM(lat1, lon1, lat2, lon2) {
    return AI.haversineMeters(lat1, lon1, lat2, lon2);
  }

  function bearingDeg(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * TO_RAD;
    const p2 = lat2 * TO_RAD;
    const dl = (lon2 - lon1) * TO_RAD;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return norm360(Math.atan2(y, x) * TO_DEG);
  }

  function moveByMeters(lat, lon, distM, headingDeg) {
    const rad = headingDeg * TO_RAD;
    const dLat = (distM * Math.cos(rad)) / 111320;
    const dLon = (distM * Math.sin(rad)) / (111320 * Math.cos(lat * TO_RAD));
    return { lat: lat + dLat, lon: lon + dLon };
  }

  function formatDist(m) {
    if (m == null || Number.isNaN(m)) return "-- m";
    if (m < 1000) return `${Math.round(m)} m`;
    return `${(m / 1000).toFixed(2)} km`;
  }

  function cardinalKorean(deg) {
    const dirs = ["북", "북동", "동", "남동", "남", "남서", "서", "북서"];
    return dirs[Math.round(norm360(deg) / 45) % 8];
  }

  function smoothArrowTo(targetRelativeDeg) {
    const diff = norm180(targetRelativeDeg - state.displayArrowDeg);
    state.displayArrowDeg += diff * 0.35;
    if (Math.abs(diff) < 0.4) state.displayArrowDeg += diff;
    return state.displayArrowDeg;
  }

  // ---------- Leaflet Map Setup (Zero-API-Key Free Tiles) ----------
  const map = L.map("map", {
    center: [OSAKA_CENTER.lat, OSAKA_CENTER.lon],
    zoom: 16,
    zoomControl: false,
  });

  const TILE_PROVIDERS = [
    {
      name: "한국어지도",
      url: "https://mt{s}.google.com/vt/lyrs=m&hl=ko&x={x}&y={y}&z={z}",
      opts: { subdomains: ["0", "1", "2", "3"], attribution: "&copy; Google Maps (한국어)", maxZoom: 20 },
    },
    {
      name: "한국어위성",
      url: "https://mt{s}.google.com/vt/lyrs=y&hl=ko&x={x}&y={y}&z={z}",
      opts: { subdomains: ["0", "1", "2", "3"], attribution: "&copy; Google Satellite (한국어)", maxZoom: 20 },
    },
    {
      name: "OSM 상세",
      url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      opts: { attribution: "&copy; OpenStreetMap contributors", maxZoom: 19 },
    },
    {
      name: "일본공식(GSI)",
      url: "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png",
      opts: { attribution: "&copy; 国土地理院 (GSI Japan)", maxZoom: 18 },
    },
  ];
  let activeTileIdx = 0;
  let activeTileLayer = L.tileLayer(TILE_PROVIDERS[0].url, TILE_PROVIDERS[0].opts).addTo(map);

  // Permanently mark her hotel and saved Osaka spots with compact offset pins so the route stays clear
  MY_SPOTS.forEach((spot) => {
    const cls = spot.isHotel
      ? "hotel-map-label"
      : spot.isShop
      ? "shop-map-label"
      : "food-map-label";
    const pinIcon = L.divIcon({
      className: "hotel-marker-icon",
      iconSize: [0, 0],
      iconAnchor: [0, 0],
      html: `<div class="spot-pin-wrap"><div class="${cls}">${spot.pinLabel || spot.name}</div><div class="spot-pin-stem"></div><div class="spot-pin-dot"></div></div>`,
    });
    L.marker([spot.lat, spot.lon], { icon: pinIcon, zIndexOffset: spot.isHotel ? 340 : 310 })
      .addTo(map)
      .on("click", () => selectDestination(spot));
  });

  function switchMapTiles() {
    activeTileIdx = (activeTileIdx + 1) % TILE_PROVIDERS.length;
    map.removeLayer(activeTileLayer);
    const p = TILE_PROVIDERS[activeTileIdx];
    activeTileLayer = L.tileLayer(p.url, p.opts).addTo(map);
    el.btnTileSwitch.textContent = `🗺️ ${p.name}`;
  }

  const userConeIcon = L.divIcon({
    className: "user-cone-icon",
    iconSize: [56, 56],
    iconAnchor: [28, 28],
    html: `
      <div class="user-cone-wrapper">
        <svg class="user-cone-beam" id="map-cone-beam" viewBox="0 0 56 56">
          <defs>
            <radialGradient id="coneGrad" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.75"/>
              <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
            </radialGradient>
          </defs>
          <path d="M28 28 L10 3 A28 28 0 0 1 46 3 Z" fill="url(#coneGrad)"/>
        </svg>
        <div class="user-cone-dot"></div>
      </div>`,
  });

  let userMarker = null;
  let rawGpsMarker = null;
  let destMarker = null;
  let nextTurnMarker = null;
  let routeLayerGroup = null;
  let accuracyCircle = null;
  let lastStepsRenderKey = "";

  function renderHighContrastRoute(coords, isDirect = false) {
    if (routeLayerGroup) map.removeLayer(routeLayerGroup);
    const layers = [];
    if (isDirect) {
      layers.push(
        L.polyline(coords, { color: "#ffffff", weight: 9, opacity: 0.9, dashArray: "10, 10" }),
        L.polyline(coords, { color: "#2563eb", weight: 5, opacity: 0.95, dashArray: "10, 10" })
      );
    } else {
      // Triple-layer walking line: dark shadow + crisp white border + vivid blue core + walking dots
      layers.push(
        L.polyline(coords, { color: "#0f172a", weight: 13, opacity: 0.45, lineCap: "round", lineJoin: "round" }),
        L.polyline(coords, { color: "#ffffff", weight: 10, opacity: 0.96, lineCap: "round", lineJoin: "round" }),
        L.polyline(coords, { color: "#2563eb", weight: 6.5, opacity: 1.0, lineCap: "round", lineJoin: "round" }),
        L.polyline(coords, { color: "#dbeafe", weight: 2.5, opacity: 0.95, dashArray: "2, 12", lineCap: "round" })
      );
    }
    routeLayerGroup = L.layerGroup(layers).addTo(map);
  }

  function renderRouteStepsList(activeTurnLat = null, activeTurnLon = null, force = false) {
    const key = `${state.routeSteps.length}|${activeTurnLat ?? ""}|${activeTurnLon ?? ""}`;
    if (!force && key === lastStepsRenderKey) return;
    lastStepsRenderKey = key;

    if (!state.routeSteps.length) {
      el.routeStepsBox.classList.add("hidden");
      el.routeStepsList.innerHTML = "";
      return;
    }
    el.routeStepsBox.classList.remove("hidden");
    el.routeStepsList.innerHTML = "";

    state.routeSteps.forEach((step, idx) => {
      const li = document.createElement("li");
      const isActive =
        activeTurnLat != null &&
        Math.abs(step.lat - activeTurnLat) < 1e-5 &&
        Math.abs(step.lon - activeTurnLon) < 1e-5;
      li.className = "route-step-item" + (isActive ? " active" : "");
      const distLabel = step.legDistM > 0 ? formatDist(step.legDistM) : "";
      li.innerHTML = `
        <span class="route-step-num">${idx + 1}</span>
        <span class="route-step-text">${step.label}</span>
        <span class="route-step-dist">${distLabel}</span>
      `;
      li.addEventListener("click", () => {
        map.setView([step.lat, step.lon], 18, { animate: true });
      });
      el.routeStepsList.appendChild(li);
    });
  }

  map.on("click", (e) => {
    if (!state.pinMode) return;
    setManualPosition(e.latlng.lat, e.latlng.lng, "지도에서 지정한 위치");
    togglePinMode(false);
  });

  function updateMapVisuals(recenter = false) {
    const shown = state.displayPos || state.pos;
    if (shown) {
      if (!userMarker) {
        userMarker = L.marker([shown.lat, shown.lon], {
          icon: userConeIcon,
          zIndexOffset: 500,
        }).addTo(map);
      } else {
        userMarker.setLatLng([shown.lat, shown.lon]);
      }

      const beam = document.getElementById("map-cone-beam");
      if (beam) {
        beam.style.transform = `rotate(${state.headingDeg.toFixed(1)}deg)`;
      }

      if (state.gpsAccuracy != null) {
        if (!accuracyCircle) {
          accuracyCircle = L.circle([shown.lat, shown.lon], {
            radius: Math.min(state.gpsAccuracy, 60),
            color: "#38bdf8",
            weight: 1,
            fillColor: "#38bdf8",
            fillOpacity: 0.1,
          }).addTo(map);
        } else {
          accuracyCircle.setLatLng([shown.lat, shown.lon]);
          accuracyCircle.setRadius(Math.min(state.gpsAccuracy, 60));
        }
      }

      if (recenter) {
        map.panTo([shown.lat, shown.lon], { animate: true });
      }
    }

    if (state.rawGps) {
      if (!rawGpsMarker) {
        rawGpsMarker = L.circleMarker([state.rawGps.lat, state.rawGps.lon], {
          radius: 5,
          color: "#ffffff",
          weight: 1.5,
          fillColor: "#f43f5e",
          fillOpacity: 0.85,
        }).addTo(map);
      } else {
        rawGpsMarker.setLatLng([state.rawGps.lat, state.rawGps.lon]);
      }
    }
  }

  // ---------- AI GPS + PDR Sensor Fusion ----------
  function ingestRawGps(rawLat, rawLon, accuracyM, courseDeg = null) {
    const now = Date.now();
    const acc = Math.max(3, accuracyM || 20);
    state.rawGps = { lat: rawLat, lon: rawLon, accuracy: acc, time: now };
    state.gpsAccuracy = acc;

    const canyon = AI.getCanyonScore(rawLat, rawLon);
    state.canyonInfo = canyon;

    // First fix ever: snap immediately
    if (!state.pos) {
      state.pos = { lat: rawLat, lon: rawLon };
      state.lastGpsTime = now;
      state.stepsSinceGps = 0;
      updateMapVisuals(true);
      updateGuidance();
      maybeFetchRoute(true);
      renderPlaces();
      return;
    }

    // If user manually pinned position within last 12 seconds, respect manual pin gently
    const sincePinSec = (now - state.manualPinTime) / 1000;
    const dtSec = Math.max(0.4, (now - state.lastGpsTime) / 1000);
    const jumpDist = haversineM(state.pos.lat, state.pos.lon, rawLat, rawLon);
    const impliedSpeed = jumpDist / dtSec;

    // Heading consistency
    let headingCos = 0.5;
    if (courseDeg != null && !Number.isNaN(courseDeg)) {
      headingCos = Math.cos(norm180(courseDeg - state.headingDeg) * TO_RAD);
    }

    const features = [
      Math.min(2.5, acc / 60.0),
      Math.min(3.0, impliedSpeed / 4.0),
      Math.min(3.0, jumpDist / 45.0),
      canyon.score,
      Math.min(3.0, dtSec / 5.0),
      Math.min(2.5, state.stepsSinceGps / 8.0),
      headingCos,
      Math.min(2.5, (state.compassAccuracy || 15) / 45.0),
    ];

    const weights = AI.predictWeights(features);
    state.lastWeights = weights;

    let wGps = weights.gpsWeight;
    if (sincePinSec < 12) {
      wGps *= 0.15;
    }

    // Detect & count urban-canyon multipath spike blocked by AI
    if (jumpDist > 22 && wGps < 0.25) {
      state.rejectedSpikes += 1;
      setStatus("warn", `빌딩 GPS 튐(${Math.round(jumpDist)}m) AI가 차단!`);
    } else if (acc <= 15) {
      setStatus("good", `GPS 양호 (±${Math.round(acc)}m)`);
    } else if (acc <= 40) {
      setStatus("warn", `빌딩 간섭 보정 중 (±${Math.round(acc)}m)`);
    } else {
      setStatus("bad", `실내/지하 약신호 · 걸음+나침반 활성`);
    }

    // If GPS is genuinely clean and far away (e.g., user took subway to another district), resync smoothly
    if (jumpDist > 180 && acc < 35 && dtSec > 8) {
      wGps = 0.85;
    }

    // Snap fused position gently onto the active pedestrian route if within 22m (reduces building drift)
    let fusedLat = (1 - wGps) * state.pos.lat + wGps * rawLat;
    let fusedLon = (1 - wGps) * state.pos.lon + wGps * rawLon;
    const snapped = snapToRouteIfClose(fusedLat, fusedLon, 22);
    if (snapped) {
      fusedLat = 0.45 * fusedLat + 0.55 * snapped.lat;
      fusedLon = 0.45 * fusedLon + 0.55 * snapped.lon;
    }

    state.pos = { lat: fusedLat, lon: fusedLon };
    if (!state.displayPos) state.displayPos = { ...state.pos };
    state.lastGpsTime = now;
    state.stepsSinceGps = 0;

    updateAiStatsUI();
    updateMapVisuals(false);
    updateGuidance();
    maybeFetchRoute(false);
  }

  function snapToRouteIfClose(lat, lon, maxSnapM = 22) {
    if (state.routeCoords.length < 2) return null;
    let best = null;
    let bestD = Infinity;
    for (let i = 0; i < state.routeCoords.length - 1; i++) {
      const a = state.routeCoords[i];
      const b = state.routeCoords[i + 1];
      const dx = b[1] - a[1];
      const dy = b[0] - a[0];
      const lenSq = dx * dx + dy * dy;
      let t = lenSq > 0 ? ((lon - a[1]) * dx + (lat - a[0]) * dy) / lenSq : 0;
      t = Math.max(0, Math.min(1, t));
      const projLat = a[0] + t * dy;
      const projLon = a[1] + t * dx;
      const d = haversineM(lat, lon, projLat, projLon);
      if (d < bestD) {
        bestD = d;
        best = { lat: projLat, lon: projLon, dist: d };
      }
    }
    return best && best.dist <= maxSnapM ? best : null;
  }

  function applyStepPdr(strideM = 0.68) {
    if (!state.pos) return;
    state.pos = moveByMeters(state.pos.lat, state.pos.lon, strideM, state.headingDeg);
    state.stepCount += 1;
    state.stepsSinceGps += 1;
    state.canyonInfo = AI.getCanyonScore(state.pos.lat, state.pos.lon);
    updateAiStatsUI();
    updateMapVisuals(false);
    updateGuidance();
  }

  function setManualPosition(lat, lon, label) {
    state.pos = { lat, lon };
    state.manualPinTime = Date.now();
    state.lastGpsTime = Date.now();
    state.stepsSinceGps = 0;
    state.canyonInfo = AI.getCanyonScore(lat, lon);
    setStatus("good", `위치 고정됨: ${label}`);
    updateMapVisuals(true);
    updateGuidance();
    maybeFetchRoute(true);
    renderPlaces();
  }

  // ---------- iPhone Compass & Motion Sensors ----------
  function updateHeadingSmooth(rawDeg, accDeg = 15) {
    state.hasCompass = true;
    state.compassAccuracy = accDeg;
    const rad = norm360(rawDeg) * TO_RAD;
    const alpha = 0.28; // crisp 60fps response without jitter
    state.emaSin = (1 - alpha) * state.emaSin + alpha * Math.sin(rad);
    state.emaCos = (1 - alpha) * state.emaCos + alpha * Math.cos(rad);
    state.headingDeg = norm360(Math.atan2(state.emaSin, state.emaCos) * TO_DEG);

    // Show calibration guide if iPhone reports poor magnetic accuracy
    if (accDeg < 0 || accDeg > 35) {
      el.calibHint.classList.remove("hidden");
    } else {
      el.calibHint.classList.add("hidden");
    }
  }

  function handleOrientation(e) {
    if (state.simMode) return;
    let heading = null;
    let acc = 15;

    // iOS Safari true magnetic heading (most reliable on iPhone)
    if (typeof e.webkitCompassHeading === "number" && !Number.isNaN(e.webkitCompassHeading)) {
      heading = e.webkitCompassHeading;
      if (typeof e.webkitCompassAccuracy === "number") {
        acc = e.webkitCompassAccuracy;
      }
    } else if (typeof e.alpha === "number") {
      // Android / fallback
      heading = norm360(360 - e.alpha);
    }

    if (heading !== null) {
      updateHeadingSmooth(heading, acc);
    }
  }

  function handleMotion(e) {
    if (state.simMode || !state.pos) return;
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;

    const mag = Math.hypot(a.x, a.y, a.z);
    state.gravityLP = 0.9 * state.gravityLP + 0.1 * mag;
    const dyn = mag - state.gravityLP;
    const now = Date.now();

    // Pedestrian step peak detection with 380ms refractory window
    if (dyn > 1.45 && now - state.lastStepTime > 380) {
      state.lastStepTime = now;
      applyStepPdr(0.68);
    }
  }

  async function startIphoneSensors() {
    let orientGranted = true;
    try {
      if (
        typeof DeviceOrientationEvent !== "undefined" &&
        typeof DeviceOrientationEvent.requestPermission === "function"
      ) {
        const res = await DeviceOrientationEvent.requestPermission();
        orientGranted = res === "granted";
      }
    } catch (err) {
      console.warn("Orientation permission error:", err);
    }

    try {
      if (
        typeof DeviceMotionEvent !== "undefined" &&
        typeof DeviceMotionEvent.requestPermission === "function"
      ) {
        await DeviceMotionEvent.requestPermission();
      }
    } catch (err) {
      console.warn("Motion permission error:", err);
    }

    if (orientGranted) {
      window.addEventListener("deviceorientation", handleOrientation, true);
      window.addEventListener("deviceorientationabsolute", handleOrientation, true);
    }
    window.addEventListener("devicemotion", handleMotion, true);

    if ("geolocation" in navigator) {
      setStatus("warn", "GPS 신호 수신 중...");
      navigator.geolocation.watchPosition(
        (p) => {
          if (state.simMode) return;
          const { latitude, longitude, accuracy, heading } = p.coords;
          ingestRawGps(latitude, longitude, accuracy, heading);

          // Friendly hint if currently outside Osaka (e.g., testing in Korea)
          const distFromOsaka = haversineM(latitude, longitude, OSAKA_CENTER.lat, OSAKA_CENTER.lon);
          if (distFromOsaka > 60000 && !state.dest) {
            el.nextStepHint.textContent =
              "현재 한국입니다 · '🚶 주변 200m 테스트'로 실제 걸으며 확인하거나 '🧪 미리보기'를 써보세요!";
          }
        },
        (err) => {
          if (state.simMode) return;
          setStatus("bad", "위치 권한 필요 (설정 > Safari > 위치 허용)");
          console.warn("Geolocation error:", err);
        },
        {
          enableHighAccuracy: true,
          maximumAge: 0,
          timeout: 12000,
        }
      );
    } else {
      setStatus("bad", "이 브라우저는 GPS를 지원하지 않습니다.");
    }

    state.sensorsStarted = true;
    el.sensorBanner.classList.add("hidden");
  }

  // ---------- OSRM Pedestrian Walking Route + Turn-by-Turn Korean Parser ----------
  function translateManeuver(step) {
    const m = step.maneuver || {};
    const type = m.type || "";
    const mod = m.modifier || "";
    const street = step.name ? ` (${step.name})` : "";

    if (type === "arrive") return `🎉 목적지 도착${street}`;
    if (type === "depart") return `🚶 출발해서 직진${street}`;
    if (type === "roundabout" || type === "rotary") return `🔄 로터리 통과${street}`;

    const modMap = {
      "sharp right": "↪️ 오른쪽으로 크게 꺾기",
      "right": "↱ 오른쪽으로 우회전",
      "slight right": "↗️ 오른쪽 갈림길로",
      "straight": "⬆️ 그대로 직진",
      "slight left": "↖️ 왼쪽 갈림길로",
      "left": "↰ 왼쪽으로 좌회전",
      "sharp left": "↩️ 왼쪽으로 크게 꺾기",
      "uturn": "🔄 유턴 (뒤로 돌기)",
    };
    return (modMap[mod] || "⬆️ 도로 따라 직진") + street;
  }

  async function maybeFetchRoute(force = false) {
    if (!state.pos || !state.dest) return;
    const directDist = haversineM(state.pos.lat, state.pos.lon, state.dest.lat, state.dest.lon);
    if (directDist > 30000) {
      // Cross-region (>30km, e.g. Korea -> Osaka): draw simple dashed line
      drawDirectLine();
      return;
    }

    const now = Date.now();
    // Auto-reroute if user walked > 28m off the route line or moved > 45m
    let offRoute = false;
    if (state.routeCoords.length >= 2) {
      offRoute = !snapToRouteIfClose(state.pos.lat, state.pos.lon, 28);
    }

    if (!force && !offRoute && state.lastRouteFetchPos) {
      const moved = haversineM(
        state.pos.lat,
        state.pos.lon,
        state.lastRouteFetchPos.lat,
        state.lastRouteFetchPos.lon
      );
      if (moved < 45 && now - state.lastRouteFetchTime < 15000) return;
    }

    state.lastRouteFetchPos = { ...state.pos };
    state.lastRouteFetchTime = now;

    // Use OpenStreetMap Germany's true PEDESTRIAN (foot) OSRM engine!
    // (Unlike router.project-osrm.org which ignores /foot/ and routes like a car on one-way streets)
    const url =
      `https://routing.openstreetmap.de/routed-foot/route/v1/foot/` +
      `${state.pos.lon.toFixed(6)},${state.pos.lat.toFixed(6)};` +
      `${state.dest.lon.toFixed(6)},${state.dest.lat.toFixed(6)}` +
      `?overview=full&geometries=geojson&steps=true`;

    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error("OSRM failed");
      const data = await res.json();
      if (!data.routes || !data.routes.length) throw new Error("No route");

      const route = data.routes[0];
      state.routeCoords = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
      state.routeDistanceM = route.distance;

      // Parse turn-by-turn maneuvers (include distance walking up to each turn)
      const rawSteps = (route.legs && route.legs[0] && route.legs[0].steps) || [];
      state.routeSteps = rawSteps
        .map((s, idx) => {
          if (idx === 0 || !s.maneuver || !s.maneuver.location) return null;
          const prevDist = rawSteps[idx - 1] ? rawSteps[idx - 1].distance || 0 : 0;
          return {
            lat: s.maneuver.location[1],
            lon: s.maneuver.location[0],
            type: s.maneuver.type,
            modifier: s.maneuver.modifier || "",
            legDistM: prevDist,
            label: translateManeuver(s),
          };
        })
        .filter(Boolean);

      renderHighContrastRoute(state.routeCoords, false);
      renderRouteStepsList(null, null, true);

      // In simulation mode, align initial virtual heading with the real first walking segment
      if (state.simMode && force && state.routeCoords.length >= 2) {
        const wp = getTargetWaypoint();
        if (wp) {
          const b = bearingDeg(state.pos.lat, state.pos.lon, wp.lat, wp.lon);
          state.headingDeg = norm360(b + 5);
          el.simHeadingSlider.value = Math.round(state.headingDeg);
          el.simHeadingVal.textContent = `${Math.round(state.headingDeg)}° (${cardinalKorean(state.headingDeg)})`;
        }
      }

      updateGuidance();
    } catch (err) {
      drawDirectLine();
    }
  }

  function drawDirectLine() {
    if (!state.pos || !state.dest) return;
    state.routeCoords = [
      [state.pos.lat, state.pos.lon],
      [state.dest.lat, state.dest.lon],
    ];
    state.routeSteps = [];
    state.routeDistanceM = null;
    if (nextTurnMarker) {
      map.removeLayer(nextTurnMarker);
      nextTurnMarker = null;
    }
    renderHighContrastRoute(state.routeCoords, true);
    renderRouteStepsList(null, null, true);
  }

  function getUpcomingTurnStep() {
    if (!state.pos || !state.routeSteps.length) return null;
    // Find first maneuver still ahead (within reasonable order, > 8m away unless it's arrive)
    for (let i = 0; i < state.routeSteps.length; i++) {
      const s = state.routeSteps[i];
      const d = haversineM(state.pos.lat, state.pos.lon, s.lat, s.lon);
      if (d > 9 || s.type === "arrive") {
        return { ...s, distM: d };
      }
    }
    return null;
  }

  // Find lookahead waypoint along street route so arrow guides down actual Osaka streets
  function getTargetWaypoint() {
    if (!state.dest) return null;
    if (!state.pos || state.routeCoords.length < 2) {
      return { lat: state.dest.lat, lon: state.dest.lon, isFinal: true };
    }

    let closestIdx = 0;
    let closestDist = Infinity;
    for (let i = 0; i < state.routeCoords.length; i++) {
      const d = haversineM(state.pos.lat, state.pos.lon, state.routeCoords[i][0], state.routeCoords[i][1]);
      if (d < closestDist) {
        closestDist = d;
        closestIdx = i;
      }
    }

    // Look ahead ~22m along the route geometry
    let accM = 0;
    for (let i = closestIdx; i < state.routeCoords.length - 1; i++) {
      const seg = haversineM(
        state.routeCoords[i][0],
        state.routeCoords[i][1],
        state.routeCoords[i + 1][0],
        state.routeCoords[i + 1][1]
      );
      accM += seg;
      if (accM >= 22) {
        return {
          lat: state.routeCoords[i + 1][0],
          lon: state.routeCoords[i + 1][1],
          isFinal: i + 1 === state.routeCoords.length - 1,
        };
      }
    }

    return { lat: state.dest.lat, lon: state.dest.lon, isFinal: true };
  }

  // ---------- Guidance & 60fps HUD Render Loop ----------
  function computeInstruction(deltaDeg, distM) {
    if (distM <= 18) {
      return { text: "🎉 목적지 바로 앞 도착!", css: "state-straight" };
    }
    const abs = Math.abs(deltaDeg);
    if (abs <= 18) {
      return { text: "⬆️ 그대로 직진하세요!", css: "state-straight" };
    }
    if (abs <= 55) {
      return {
        text: deltaDeg > 0 ? "↗️ 살짝 오른쪽으로 (1~2시 방향)" : "↖️ 살짝 왼쪽으로 (10~11시 방향)",
        css: "state-turn",
      };
    }
    if (abs <= 130) {
      return {
        text: deltaDeg > 0 ? "➡️ 오른쪽으로 돌아주세요" : "⬅️ 왼쪽으로 돌아주세요",
        css: "state-turn",
      };
    }
    return { text: "🔄 뒤로 돌아서 가세요! (반대 방향)", css: "state-back" };
  }

  function updateGuidance() {
    if (!state.dest) return;
    el.destName.textContent = state.dest.name;
    el.destJp.textContent = state.dest.jp || "";
    el.arDestName.textContent = state.dest.name;

    // Native iPhone Apple Maps walking link
    el.btnAppleMaps.href = `https://maps.apple.com/?daddr=${state.dest.lat},${state.dest.lon}&dirflg=w`;
    el.btnAppleMaps.classList.remove("disabled");

    if (!state.pos) {
      el.turnInstruction.textContent = "위에서 '🧭 지금 시작하기'를 눌러주세요";
      return;
    }

    const straightDist = haversineM(state.pos.lat, state.pos.lon, state.dest.lat, state.dest.lon);
    const displayDist =
      state.routeDistanceM && Math.abs(state.routeDistanceM - straightDist) < 3000
        ? Math.max(straightDist, state.routeDistanceM * 0.95)
        : straightDist;

    // Recompute remaining distance along route if available
    let remainM = straightDist;
    if (state.routeCoords.length >= 2) {
      let closestIdx = 0;
      let minD = Infinity;
      for (let i = 0; i < state.routeCoords.length; i++) {
        const d = haversineM(state.pos.lat, state.pos.lon, state.routeCoords[i][0], state.routeCoords[i][1]);
        if (d < minD) {
          minD = d;
          closestIdx = i;
        }
      }
      let sum = minD;
      for (let i = closestIdx; i < state.routeCoords.length - 1; i++) {
        sum += haversineM(
          state.routeCoords[i][0],
          state.routeCoords[i][1],
          state.routeCoords[i + 1][0],
          state.routeCoords[i + 1][1]
        );
      }
      remainM = sum;
    } else {
      remainM = displayDist;
    }

    const mins = Math.max(1, Math.round(remainM / 72)); // ~4.3 km/h walking speed
    el.destDist.textContent = formatDist(remainM);
    el.destEta.textContent = `도보 약 ${mins}분`;
    el.arDestDist.textContent = `${formatDist(remainM)} · 약 ${mins}분`;

    const wp = getTargetWaypoint();
    const targetBearing = bearingDeg(state.pos.lat, state.pos.lon, wp.lat, wp.lon);
    const relativeDeg = norm180(targetBearing - state.headingDeg);

    const instr = computeInstruction(relativeDeg, straightDist);
    el.turnInstruction.textContent = instr.text;
    el.arInstruction.textContent = instr.text;

    el.hudCard.classList.remove("state-idle", "state-straight", "state-turn", "state-back");
    el.hudCard.classList.add(instr.css);

    // Show upcoming turn-by-turn corner instruction & highlight corner on map
    const nextTurn = getUpcomingTurnStep();
    if (nextTurn && straightDist > 18) {
      const dTxt = formatDist(nextTurn.distM);
      el.nextTurnBanner.textContent = `${dTxt} 앞 · ${nextTurn.label}`;
      el.nextTurnBanner.classList.remove("hidden");
      if (!nextTurnMarker) {
        nextTurnMarker = L.circleMarker([nextTurn.lat, nextTurn.lon], {
          radius: 9,
          color: "#0f172a",
          weight: 3,
          fillColor: "#facc15",
          fillOpacity: 1,
        }).addTo(map);
      } else {
        nextTurnMarker.setLatLng([nextTurn.lat, nextTurn.lon]);
      }
      renderRouteStepsList(nextTurn.lat, nextTurn.lon);
    } else {
      el.nextTurnBanner.classList.add("hidden");
      if (nextTurnMarker) {
        map.removeLayer(nextTurnMarker);
        nextTurnMarker = null;
      }
      renderRouteStepsList(null, null);
    }

    if (state.dest.tip && straightDist <= 120) {
      el.nextStepHint.textContent = `💡 ${state.dest.tip}`;
    } else {
      el.nextStepHint.textContent = wp.isFinal
        ? `목적지 방위 ${Math.round(targetBearing)}° (${cardinalKorean(targetBearing)}) · 내 시선 ${Math.round(state.headingDeg)}°`
        : `실제 보행로 따라 안내 중 · 다음 지점 ${Math.round(targetBearing)}° (${cardinalKorean(targetBearing)})`;
    }
  }

  // Smooth 60fps animation loop for compass dial, arrow, AR arrow, and interpolated map dot
  function animationLoop() {
    // Rotate N/E/S/W ticks opposite to phone heading
    el.compassTicks.style.transform = `rotate(${(-state.headingDeg).toFixed(1)}deg)`;

    // Smoothly interpolate displayed position toward AI-fused position at 60fps
    if (state.pos) {
      if (!state.displayPos) {
        state.displayPos = { ...state.pos };
      } else {
        state.displayPos.lat += (state.pos.lat - state.displayPos.lat) * 0.22;
        state.displayPos.lon += (state.pos.lon - state.displayPos.lon) * 0.22;
        if (userMarker) {
          userMarker.setLatLng([state.displayPos.lat, state.displayPos.lon]);
        }
      }
    }

    const beam = document.getElementById("map-cone-beam");
    if (beam) {
      beam.style.transform = `rotate(${state.headingDeg.toFixed(1)}deg)`;
    }

    if (state.pos && state.dest) {
      const wp = getTargetWaypoint();
      const targetBearing = bearingDeg(state.pos.lat, state.pos.lon, wp.lat, wp.lon);
      const relativeDeg = norm180(targetBearing - state.headingDeg);
      const smoothDeg = smoothArrowTo(relativeDeg);
      el.arrowWrap.style.transform = `rotate(${smoothDeg.toFixed(1)}deg)`;
      el.arArrowWrap.style.transform = `rotate(${smoothDeg.toFixed(1)}deg)`;
      updateGuidance();
    }

    requestAnimationFrame(animationLoop);
  }

  // ---------- Destination Selection & Osaka Search ----------
  function selectDestination(place) {
    // Auto-start iPhone GPS & compass right on her first destination tap (1-tap UX!)
    if (!state.sensorsStarted && !state.simMode) {
      startIphoneSensors();
    }
    state.dest = place;
    if (destMarker) map.removeLayer(destMarker);
    destMarker = L.marker([place.lat, place.lon])
      .addTo(map)
      .bindPopup(`<strong>${place.name}</strong><br/>${place.jp || ""}`)
      .openPopup();

    renderPlaces();
    updateGuidance();
    maybeFetchRoute(true);

    if (state.pos) {
      const bounds = L.latLngBounds([
        [state.pos.lat, state.pos.lon],
        [place.lat, place.lon],
      ]);
      map.fitBounds(bounds, { padding: [44, 44], maxZoom: 17 });
    } else {
      map.setView([place.lat, place.lon], 16);
    }

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderPlaces() {
    const filtered = PLACES.filter((p) => p.area === state.activeArea);
    el.placesList.innerHTML = "";

    filtered.forEach((p) => {
      const card = document.createElement("div");
      card.className = "place-card" + (state.dest && state.dest.id === p.id ? " selected" : "");

      const distText = state.pos
        ? formatDist(haversineM(state.pos.lat, state.pos.lon, p.lat, p.lon))
        : "";

      card.innerHTML = `
        <div class="place-info">
          <strong>${p.name}</strong>
          <div class="place-jp">${p.jp}</div>
          <div class="place-tip">${p.tip}</div>
        </div>
        <div class="place-btns">
          ${distText ? `<span class="place-dist-badge">${distText}</span>` : ""}
          <button class="go-btn" type="button">여기로 안내</button>
          <button class="pin-here-btn" type="button">지금 여기임</button>
        </div>
      `;

      card.querySelector(".go-btn").addEventListener("click", () => selectDestination(p));
      card.querySelector(".pin-here-btn").addEventListener("click", () => {
        setManualPosition(p.lat, p.lon, p.name);
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
      el.placesList.appendChild(card);
    });
  }

  async function searchOsaka(query) {
    const q = query.trim();
    if (!q) return;

    // 1) Support pasting Google Maps URL (@lat,lon) or direct coordinates
    const coordMatch = q.match(/(-?\d{2}\.\d+)[,\s]+(-?\d{3}\.\d+)/);
    if (coordMatch) {
      const lat = parseFloat(coordMatch[1]);
      const lon = parseFloat(coordMatch[2]);
      selectDestination({
        id: "custom_coord",
        name: `지정 좌표 (${lat.toFixed(4)}, ${lon.toFixed(4)})`,
        jp: "Google Maps 좌표",
        lat,
        lon,
        tip: "입력한 좌표로 안내합니다.",
      });
      el.searchResults.classList.add("hidden");
      return;
    }

    el.searchResults.classList.remove("hidden");
    el.searchResults.innerHTML = `<div class="search-result-item"><strong>오사카에서 "${q}" 검색 중...</strong></div>`;

    // 2) Match local curated Osaka places first
    const localHits = PLACES.filter(
      (p) =>
        p.name.toLowerCase().includes(q.toLowerCase()) ||
        p.jp.toLowerCase().includes(q.toLowerCase()) ||
        p.area.includes(q)
    );

    // 3) Query OpenStreetMap Nominatim bounded to Osaka
    let remoteHits = [];
    try {
      const url =
        `https://nominatim.openstreetmap.org/search?format=json&limit=5` +
        `&viewbox=135.10,34.90,135.75,34.25&bounded=1` +
        `&accept-language=ko,ja,en&q=${encodeURIComponent(q + " Osaka")}`;
      const res = await fetch(url);
      if (res.ok) {
        const items = await res.json();
        remoteHits = items.map((it, idx) => ({
          id: `osm_${idx}`,
          name: it.display_name.split(",")[0],
          jp: it.display_name.split(",").slice(1, 3).join(", ").trim(),
          lat: parseFloat(it.lat),
          lon: parseFloat(it.lon),
          tip: "오사카 검색 결과",
        }));
      }
    } catch (err) {
      console.warn("Nominatim error:", err);
    }

    const combined = [...localHits, ...remoteHits].slice(0, 6);
    if (!combined.length) {
      el.searchResults.innerHTML = `<div class="search-result-item"><strong>결과가 없어요.</strong><span>영어/일본어 상호나 구글맵 좌표를 붙여넣어 보세요.</span></div>`;
      return;
    }

    el.searchResults.innerHTML = "";
    combined.forEach((place) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "search-result-item";
      btn.innerHTML = `<strong>${place.name}</strong><span>${place.jp || place.area || ""}</span>`;
      btn.addEventListener("click", () => {
        selectDestination(place);
        el.searchResults.classList.add("hidden");
      });
      el.searchResults.appendChild(btn);
    });
  }

  // ---------- Camera AR Mode ----------
  async function openArMode() {
    if (!state.dest) {
      alert("먼저 아래에서 목적지를 하나 골라주세요!");
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert("이 브라우저에서는 카메라 AR을 열 수 없습니다. Safari(HTTPS)에서 열어주세요.");
      return;
    }
    try {
      state.arStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      el.arVideo.srcObject = state.arStream;
      el.arOverlay.classList.remove("hidden");
    } catch (err) {
      alert("카메라 권한을 허용해 주셔야 AR 방향 화살표를 볼 수 있어요.");
    }
  }

  function closeArMode() {
    el.arOverlay.classList.add("hidden");
    if (state.arStream) {
      state.arStream.getTracks().forEach((t) => t.stop());
      state.arStream = null;
    }
    el.arVideo.srcObject = null;
  }

  // ---------- Simulator Mode (Test in Korea!) ----------
  function toggleSimMode() {
    state.simMode = !state.simMode;
    el.btnSimToggle.classList.toggle("active", state.simMode);
    el.simPanel.classList.toggle("hidden", !state.simMode);

    if (state.simMode) {
      el.sensorBanner.classList.add("hidden");
      const startSpot = PLACES.find((p) => p.id === "maccha_house") || PLACES.find((p) => p.id === "namba_exit14") || OSAKA_CENTER;
      const targetSpot = PLACES.find((p) => p.id === "donki_doton") || HOTEL || PLACES[0];
      state.pos = { lat: startSpot.lat, lon: startSpot.lon };
      state.displayPos = { lat: startSpot.lat, lon: startSpot.lon };
      state.rawGps = { lat: startSpot.lat, lon: startSpot.lon, accuracy: 12, time: Date.now() };
      state.lastGpsTime = Date.now();
      state.gpsAccuracy = 12;
      const initBearing = bearingDeg(startSpot.lat, startSpot.lon, targetSpot.lat, targetSpot.lon);
      state.headingDeg = norm360(initBearing + 8);
      el.simHeadingSlider.value = Math.round(state.headingDeg);
      el.simHeadingVal.textContent = `${Math.round(state.headingDeg)}° (${cardinalKorean(state.headingDeg)})`;
      setStatus("good", "현재 위치: 🍵 마차하우스 (난바워크 2번가)");
      selectDestination(targetSpot);
      updateMapVisuals(true);
      updateAiStatsUI();
    } else {
      if (state.simWalkTimer) {
        clearInterval(state.simWalkTimer);
        state.simWalkTimer = null;
        el.btnSimWalk.textContent = "▶️ 자동 걷기";
      }
      if (!state.sensorsStarted) {
        el.sensorBanner.classList.remove("hidden");
      }
      setStatus("warn", "실제 GPS 대기 중");
    }
  }

  function injectSimSpike() {
    if (!state.pos) return;
    // Simulate a nasty 55m Namba building reflection GPS jump!
    const randomAngle = Math.random() * 360;
    const spiked = moveByMeters(state.pos.lat, state.pos.lon, 55, randomAngle);
    ingestRawGps(spiked.lat, spiked.lon, 38, null);
  }

  // ---------- UI Helpers ----------
  function setStatus(level, text) {
    el.statusPill.classList.remove("good", "warn", "bad");
    el.statusPill.classList.add(level);
    el.statusText.textContent = text;
  }

  function togglePinMode(forceVal) {
    state.pinMode = typeof forceVal === "boolean" ? forceVal : !state.pinMode;
    el.btnPinMode.classList.toggle("active", state.pinMode);
    el.pinBanner.classList.toggle("hidden", !state.pinMode);
    if (state.pinMode) {
      document.getElementById("map").scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function updateAiStatsUI() {
    const meta = AI.meta;
    el.aiDevice.textContent = meta.device;
    el.aiReduction.textContent = `-${meta.canyonErrorReductionPct}% (${meta.canyonRawRmseM}m → ${meta.canyonFusedRmseM}m)`;
    el.aiCanyon.textContent = `${Math.round(state.canyonInfo.score * 100)}% (${state.canyonInfo.zoneName})`;
    const wG = Math.round(state.lastWeights.gpsWeight * 100);
    const wP = 100 - wG;
    el.aiWeights.textContent = `GPS ${wG}% / 걸음 ${wP}%`;
    el.aiSteps.textContent = `${state.stepCount} 걸음`;
    el.aiRejected.textContent = `${state.rejectedSpikes} 회`;
    el.aiPill.textContent = `AI 필터 · 걸음 ${wP}%`;
  }

  // ---------- Event Bindings ----------
  el.btnStartSensors.addEventListener("click", startIphoneSensors);
  el.btnSimToggle.addEventListener("click", toggleSimMode);
  if (el.btnGoHotel && HOTEL) {
    el.btnGoHotel.addEventListener("click", () => selectDestination(HOTEL));
  }
  el.btnArMode.addEventListener("click", openArMode);
  el.btnArClose.addEventListener("click", closeArMode);
  el.btnPinMode.addEventListener("click", () => togglePinMode());
  el.btnPinCancel.addEventListener("click", () => togglePinMode(false));

  el.btnTileSwitch.addEventListener("click", switchMapTiles);

  // Real-world local walk test (works right now in Korea!)
  el.btnLocalTest.addEventListener("click", async () => {
    if (state.simMode) toggleSimMode();
    if (!state.sensorsStarted) {
      await startIphoneSensors();
    }
    const launchLocalGoal = (lat, lon) => {
      const goal = moveByMeters(lat, lon, 220, 55); // ~220m NE along actual local roads
      selectDestination({
        id: "local_walk_test",
        name: "🚶 주변 220m 실전 도보 테스트 지점",
        jp: "현재 위치 기준 실제 도로 길찾기 테스트",
        lat: goal.lat,
        lon: goal.lon,
        tip: "한국에서 직접 걸으며 나침반·걸음·턴바이턴 반응을 확인하세요!",
      });
    };
    if (state.pos) {
      launchLocalGoal(state.pos.lat, state.pos.lon);
    } else if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        (p) => {
          ingestRawGps(p.coords.latitude, p.coords.longitude, p.coords.accuracy, p.coords.heading);
          launchLocalGoal(p.coords.latitude, p.coords.longitude);
        },
        () => alert("위치 권한을 허용해야 현재 주변 200m 실전 테스트를 할 수 있어요!"),
        { enableHighAccuracy: true, timeout: 10000 }
      );
    }
  });

  el.btnRecenter.addEventListener("click", () => {
    if (state.pos) map.setView([state.pos.lat, state.pos.lon], 17, { animate: true });
  });

  el.btnFitRoute.addEventListener("click", () => {
    if (state.pos && state.dest) {
      const pts =
        state.routeCoords.length >= 2
          ? state.routeCoords
          : [
              [state.pos.lat, state.pos.lon],
              [state.dest.lat, state.dest.lon],
            ];
      map.fitBounds(L.latLngBounds(pts), { padding: [46, 46], maxZoom: 18 });
    }
  });

  el.btnMapExpand.addEventListener("click", () => {
    const isExpanded = el.mapCanvas.classList.toggle("expanded");
    el.btnMapExpand.textContent = isExpanded ? "🗗 작게" : "⛶ 크게";
    setTimeout(() => map.invalidateSize(), 260);
  });

  el.simHeadingSlider.addEventListener("input", (e) => {
    state.headingDeg = parseFloat(e.target.value);
    el.simHeadingVal.textContent = `${Math.round(state.headingDeg)}° (${cardinalKorean(state.headingDeg)})`;
    updateGuidance();
  });

  el.btnSimStep.addEventListener("click", () => {
    applyStepPdr(3.5);
  });

  el.btnSimWalk.addEventListener("click", () => {
    if (state.simWalkTimer) {
      clearInterval(state.simWalkTimer);
      state.simWalkTimer = null;
      el.btnSimWalk.textContent = "▶️ 자동 걷기";
      return;
    }
    el.btnSimWalk.textContent = "⏸️ 걷기 정지";
    state.simWalkTimer = setInterval(() => {
      if (!state.pos || !state.dest) return;
      const d = haversineM(state.pos.lat, state.pos.lon, state.dest.lat, state.dest.lon);
      if (d <= 15) {
        clearInterval(state.simWalkTimer);
        state.simWalkTimer = null;
        el.btnSimWalk.textContent = "▶️ 자동 걷기";
        return;
      }
      const wp = getTargetWaypoint();
      const b = bearingDeg(state.pos.lat, state.pos.lon, wp.lat, wp.lon);
      state.headingDeg = b;
      el.simHeadingSlider.value = Math.round(b);
      el.simHeadingVal.textContent = `${Math.round(b)}° (${cardinalKorean(b)})`;
      applyStepPdr(4.0);
    }, 450);
  });

  el.btnSimSpike.addEventListener("click", injectSimSpike);

  el.areaTabs.addEventListener("click", (e) => {
    const btn = e.target.closest(".tab-btn");
    if (!btn) return;
    el.areaTabs.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.activeArea = btn.dataset.area;
    renderPlaces();
  });

  el.searchForm.addEventListener("submit", (e) => {
    e.preventDefault();
    searchOsaka(el.searchInput.value);
  });

  // ---------- Init ----------
  updateAiStatsUI();
  renderPlaces();
  requestAnimationFrame(animationLoop);
})();
