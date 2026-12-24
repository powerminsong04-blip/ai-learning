"use strict";

(function () {
  const B = window.NIGHT_SAR_BENCH;
  const $ = (id) => document.getElementById(id);

  const rgbCanvas = $("rgbCanvas"), rgbCtx = rgbCanvas.getContext("2d");
  const irCanvas = $("irCanvas"), irCtx = irCanvas.getContext("2d");
  const CW = rgbCanvas.width, CH = rgbCanvas.height;

  const WEATHER_CFG = {
    day: {
      name: "☀️ 주간 맑음",
      modeTitle: "RGB + IR 균형 융합 모드",
      modeDesc: "주간 가시성이 좋아 광학(구명조끼 색상)과 열화상 체온을 함께 융합해 오탐을 최소화합니다.",
      rgbVis: 0.94,
      irVis: 0.90,
      gateRgb: 45,
      gateIr: 55,
      pillCls: "",
    },
    fog: {
      name: "🌫️ 짙은 해무",
      modeTitle: "열화상(IR) 우선 전환 모드",
      modeDesc: "해무로 RGB 광학 신뢰도가 급락하여 AI 게이트가 열화상 센서 가중치를 88% 이상으로 자동 전환합니다.",
      rgbVis: 0.30,
      irVis: 0.92,
      gateRgb: 11,
      gateIr: 89,
      pillCls: "ir",
    },
    night: {
      name: "🌙 야간 암흑",
      modeTitle: "야간 열화상(IR) 주력 모드",
      modeDesc: "야간 무광 환경에서 RGB는 사실상 관측 불가 → 36.5°C 체온 기반 열화상 모델로 즉시 전환합니다.",
      rgbVis: 0.10,
      irVis: 0.96,
      gateRgb: 8,
      gateIr: 92,
      pillCls: "ir",
    },
    storm: {
      name: "⛈️ 야간 + 강풍/고파고",
      modeTitle: "IR 전용 + 칼만 파도 가림 추적 복원 모드",
      modeDesc: "야간·고파고 환경에서 열화상 가중치 98.5% 적용 + 파도에 조난자가 가려져도 모션 예측으로 추적을 유지합니다.",
      rgbVis: 0.06,
      irVis: 0.86,
      gateRgb: 2,
      gateIr: 98,
      pillCls: "ir",
    },
  };

  let weather = "night";
  let playing = true;
  let t = 0;
  let lastTs = performance.now();

  // Simulated drowning person drifting with current
  const person = { x: 110, y: 138, vx: 26, vy: 8 };
  // Kalman-like motion tracker state
  const tracker = {
    x: 110,
    y: 138,
    vx: 26,
    vy: 8,
    occludedSec: 0,
    uncertainty: 10,
  };

  // Wave occlusion crest state
  let waveCrest = { active: false, x: -80, duration: 0 };

  function triggerWave() {
    waveCrest = { active: true, x: person.x - 95, duration: 0 };
  }

  function renderBenchTable() {
    if (!B || !B.benchmarks) return;
    $("benchBody").innerHTML = B.benchmarks
      .map(
        (r) => `
      <tr>
        <td><strong>${r.name}</strong></td>
        <td style="color:${r.rgb_acc < 70 ? "#f87171" : "#cbd5e1"}">${r.rgb_acc.toFixed(1)}%</td>
        <td>${r.ir_acc.toFixed(1)}%</td>
        <td><strong style="color:#4ade80">${r.fusion_acc.toFixed(1)}%</strong></td>
        <td>${r.gate_ir_pct.toFixed(1)}%</td>
      </tr>`
      )
      .join("");
  }

  function update(dt) {
    t += dt;

    // Move drifting person gently inside camera frame
    person.x += person.vx * dt;
    person.y += (person.vy + Math.sin(t * 2.1) * 10) * dt;
    if (person.x > CW - 44) { person.x = CW - 44; person.vx = -Math.abs(person.vx); }
    if (person.x < 44) { person.x = 44; person.vx = Math.abs(person.vx); }
    if (person.y > CH - 48) { person.y = CH - 48; person.vy = -Math.abs(person.vy); }
    if (person.y < 52) { person.y = 52; person.vy = Math.abs(person.vy); }

    // Periodic automatic waves in storm mode
    if (weather === "storm" && !waveCrest.active && Math.random() < dt * 0.28) {
      triggerWave();
    }

    let isOccluded = false;
    if (waveCrest.active) {
      waveCrest.x += 92 * dt;
      waveCrest.duration += dt;
      if (Math.abs(waveCrest.x - person.x) < 42) {
        isOccluded = true;
      }
      if (waveCrest.x > CW + 80) {
        waveCrest.active = false;
      }
    }

    if (isOccluded) {
      // Predict position using last velocity (Kalman predict step)
      tracker.occludedSec += dt;
      tracker.x = Math.max(20, Math.min(CW - 20, tracker.x + tracker.vx * dt));
      tracker.y = Math.max(20, Math.min(CH - 20, tracker.y + tracker.vy * dt));
      tracker.uncertainty = Math.min(34, 12 + tracker.occludedSec * 14);
    } else {
      // Measurement update (re-acquire!)
      tracker.occludedSec = 0;
      tracker.x += (person.x - tracker.x) * Math.min(1, dt * 10);
      tracker.y += (person.y - tracker.y) * Math.min(1, dt * 10);
      tracker.vx = person.vx;
      tracker.vy = person.vy;
      tracker.uncertainty = 11;
    }

    return isOccluded;
  }

  function drawScene(isOccluded) {
    const cfg = WEATHER_CFG[weather];
    const jitter = Math.sin(t * 7) * 2.2;
    const rgbConf = isOccluded ? 4 + Math.abs(jitter) : Math.max(3, Math.min(99, cfg.rgbVis * 100 + jitter));
    const irConf = isOccluded ? 9 + Math.abs(jitter) : Math.max(8, Math.min(99, cfg.irVis * 100 + jitter * 0.7));
    const rawFused = (rgbConf * cfg.gateRgb + irConf * cfg.gateIr) / 100;
    // Tracker preserves continuity confidence during brief wave occlusion
    const fusedConf = isOccluded
      ? Math.max(58, 86 - tracker.occludedSec * 11)
      : Math.min(99.4, Math.max(rawFused, irConf * 0.98 + 1.5));

    // ---- 1. Draw RGB Camera ----
    rgbCtx.clearRect(0, 0, CW, CH);
    const bgCols = {
      day: ["#0d4f7c", "#0a3659"],
      fog: ["#475b6e", "#384b5c"],
      night: ["#03070f", "#02050b"],
      storm: ["#040a14", "#02060e"],
    }[weather];
    const g1 = rgbCtx.createLinearGradient(0, 0, 0, CH);
    g1.addColorStop(0, bgCols[0]);
    g1.addColorStop(1, bgCols[1]);
    rgbCtx.fillStyle = g1;
    rgbCtx.fillRect(0, 0, CW, CH);

    // Water ripples
    rgbCtx.strokeStyle = weather === "day" ? "rgba(255,255,255,0.16)" : "rgba(148,163,184,0.08)";
    rgbCtx.lineWidth = 1.5;
    for (let i = 0; i < 9; i++) {
      const ry = ((i * 32 + t * 14) % CH);
      rgbCtx.beginPath();
      rgbCtx.moveTo(0, ry);
      rgbCtx.quadraticCurveTo(CW / 2, ry + Math.sin(t * 2 + i) * 6, CW, ry);
      rgbCtx.stroke();
    }

    // Person in RGB (faint in fog/night, hidden under wave)
    if (!isOccluded) {
      rgbCtx.save();
      rgbCtx.globalAlpha = weather === "day" ? 1 : weather === "fog" ? 0.32 : 0.11;
      rgbCtx.fillStyle = "#f97316"; // Orange life jacket
      rgbCtx.beginPath();
      rgbCtx.arc(person.x, person.y, 11, 0, Math.PI * 2);
      rgbCtx.fill();
      rgbCtx.fillStyle = "#fde68a";
      rgbCtx.beginPath();
      rgbCtx.arc(person.x, person.y - 4, 5, 0, Math.PI * 2);
      rgbCtx.fill();
      rgbCtx.restore();
    }

    // Fog haze overlay
    if (weather === "fog") {
      rgbCtx.fillStyle = "rgba(203, 213, 225, 0.36)";
      rgbCtx.fillRect(0, 0, CW, CH);
    }

    // Wave crest overlay in RGB
    if (waveCrest.active) {
      const wg = rgbCtx.createLinearGradient(waveCrest.x - 45, 0, waveCrest.x + 45, 0);
      wg.addColorStop(0, "rgba(148,163,184,0)");
      wg.addColorStop(0.5, weather === "day" ? "rgba(241,245,249,0.88)" : "rgba(148,163,184,0.55)");
      wg.addColorStop(1, "rgba(148,163,184,0)");
      rgbCtx.fillStyle = wg;
      rgbCtx.fillRect(waveCrest.x - 45, 0, 90, CH);
    }

    // RGB detection box (only if RGB confident)
    if (!isOccluded && rgbConf > 45) {
      rgbCtx.strokeStyle = "#38bdf8";
      rgbCtx.lineWidth = 2;
      rgbCtx.strokeRect(person.x - 18, person.y - 18, 36, 36);
      rgbCtx.fillStyle = "#38bdf8";
      rgbCtx.font = "bold 10.5px sans-serif";
      rgbCtx.fillText(`RGB ${rgbConf.toFixed(0)}%`, person.x - 18, person.y - 22);
    } else {
      rgbCtx.fillStyle = "rgba(239,68,68,0.85)";
      rgbCtx.font = "bold 11px sans-serif";
      rgbCtx.fillText(isOccluded ? "파도 가림 — RGB 신호 소실" : "저조도/해무 — RGB 탐지 실패", 10, 20);
    }

    // ---- 2. Draw Thermal IR Camera (FLIR Ironbow) ----
    irCtx.clearRect(0, 0, CW, CH);
    const g2 = irCtx.createLinearGradient(0, 0, 0, CH);
    g2.addColorStop(0, "#120726");
    g2.addColorStop(1, "#1e0b3b");
    irCtx.fillStyle = g2;
    irCtx.fillRect(0, 0, CW, CH);

    // Subtle cold sea thermal ripples
    irCtx.strokeStyle = "rgba(139, 92, 246, 0.14)";
    for (let i = 0; i < 8; i++) {
      const ry = ((i * 34 + t * 14) % CH);
      irCtx.beginPath();
      irCtx.moveTo(0, ry);
      irCtx.lineTo(CW, ry + Math.cos(t * 2 + i) * 4);
      irCtx.stroke();
    }

    // Bright 36.5°C human thermal signature (unless covered by cold wave)
    if (!isOccluded) {
      const heat = irCtx.createRadialGradient(person.x, person.y, 2, person.x, person.y, 19);
      heat.addColorStop(0, "#ffffff");
      heat.addColorStop(0.35, "#fde047");
      heat.addColorStop(0.7, "rgba(249, 115, 22, 0.7)");
      heat.addColorStop(1, "rgba(249, 115, 22, 0)");
      irCtx.fillStyle = heat;
      irCtx.beginPath();
      irCtx.arc(person.x, person.y, 19, 0, Math.PI * 2);
      irCtx.fill();
    }

    // Cold wave crest on IR
    if (waveCrest.active) {
      const wg2 = irCtx.createLinearGradient(waveCrest.x - 45, 0, waveCrest.x + 45, 0);
      wg2.addColorStop(0, "rgba(15,23,42,0)");
      wg2.addColorStop(0.5, "rgba(30, 58, 138, 0.85)");
      wg2.addColorStop(1, "rgba(15,23,42,0)");
      irCtx.fillStyle = wg2;
      irCtx.fillRect(waveCrest.x - 45, 0, 90, CH);
    }

    // Fused / Kalman Tracker overlay on IR canvas
    if (isOccluded) {
      irCtx.save();
      irCtx.strokeStyle = "#fbbf24";
      irCtx.lineWidth = 2.2;
      irCtx.setLineDash([6, 4]);
      irCtx.beginPath();
      irCtx.arc(tracker.x, tracker.y, tracker.uncertainty, 0, Math.PI * 2);
      irCtx.stroke();
      irCtx.strokeRect(tracker.x - 20, tracker.y - 20, 40, 40);
      irCtx.setLineDash([]);
      irCtx.fillStyle = "#fde047";
      irCtx.font = "bold 11px sans-serif";
      irCtx.fillText(`🔄 추적 복원 (${tracker.occludedSec.toFixed(1)}s)`, Math.max(8, tracker.x - 42), Math.max(18, tracker.y - 25));
      irCtx.restore();
    } else {
      irCtx.strokeStyle = "#4ade80";
      irCtx.lineWidth = 2.2;
      irCtx.strokeRect(tracker.x - 18, tracker.y - 18, 36, 36);
      irCtx.fillStyle = "#4ade80";
      irCtx.font = "bold 10.5px sans-serif";
      irCtx.fillText(`IR 36.5°C · ${irConf.toFixed(0)}%`, Math.max(8, tracker.x - 28), Math.max(16, tracker.y - 22));
    }

    // ---- 3. Update Right Panel UI ----
    $("weatherChip").textContent = cfg.name;
    $("rgbStatusTag").textContent = rgbConf > 45 ? `탐지 ${rgbConf.toFixed(0)}%` : "관측 불가";
    $("irStatusTag").textContent = isOccluded ? "파도 가림" : `36.5°C (${irConf.toFixed(0)}%)`;
    $("trackChip").textContent = isOccluded ? "🔄 추적 복원 중" : "🎯 LOCKED";

    $("modeHero").innerHTML = `
      <span class="mode-pill ${isOccluded ? "occluded" : cfg.pillCls}">
        ${isOccluded ? "🔄 파도 가림 — 칼만 추적 복원 가동" : cfg.modeTitle}
      </span>
      <h3>${isOccluded ? "파도 통과 중 조난자 위치 예측 유지" : `현재 기상: ${cfg.name}`}</h3>
      <p>${cfg.modeDesc}</p>
      <div class="gate-bar-wrap">
        <div style="display:flex;justify-content:space-between;">
          <span>📷 RGB 가중치 ${cfg.gateRgb}%</span>
          <span>🔥 열화상(IR) 가중치 ${cfg.gateIr}%</span>
        </div>
        <div class="gate-track">
          <div class="gate-rgb" style="width:${cfg.gateRgb}%"></div>
          <div class="gate-ir" style="width:${cfg.gateIr}%"></div>
        </div>
      </div>
    `;

    $("confBars").innerHTML = [
      { label: "📷 광학 RGB 신뢰도", val: rgbConf, col: "#38bdf8" },
      { label: "🔥 열화상 IR 신뢰도", val: irConf, col: "#f97316" },
      { label: "🛡️ 융합·추적 최종", val: fusedConf, col: isOccluded ? "#fbbf24" : "#22c55e" },
    ]
      .map(
        (b) => `
      <div class="bar-row">
        <span>${b.label}</span>
        <div class="track"><div class="fill" style="width:${b.val.toFixed(1)}%;background:${b.col}"></div></div>
        <span style="text-align:right;color:#e2e8f0;font-weight:700;">${b.val.toFixed(0)}%</span>
      </div>`
      )
      .join("");

    const errMeters = (tracker.uncertainty * 0.12).toFixed(1);
    $("trackGrid").innerHTML = `
      <div class="t-box"><span>추적 상태</span><strong style="color:${isOccluded ? "#fbbf24" : "#4ade80"}">${isOccluded ? "파도 가림 복원" : "정상 락온"}</strong></div>
      <div class="t-box"><span>가림 지속 시간</span><strong>${tracker.occludedSec.toFixed(1)} 초</strong></div>
      <div class="t-box"><span>추정 화면 좌표</span><strong>(${Math.round(tracker.x)}, ${Math.round(tracker.y)})</strong></div>
      <div class="t-box"><span>위치 예측 오차</span><strong>±${errMeters} m</strong></div>
    `;
  }

  function loop(now) {
    const dt = Math.min(0.05, (now - lastTs) / 1000);
    lastTs = now;
    const occ = playing ? update(dt) : false;
    drawScene(occ);
    requestAnimationFrame(loop);
  }

  $("weatherRow").querySelectorAll(".w-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("weatherRow").querySelectorAll(".w-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      weather = btn.dataset.w;
    });
  });

  $("waveBtn").addEventListener("click", triggerWave);
  $("playBtn").addEventListener("click", () => {
    playing = !playing;
    $("playBtn").textContent = playing ? "⏸ 일시정지" : "▶ 재생";
  });

  renderBenchTable();
  requestAnimationFrame(loop);
})();
