"use strict";

(function () {
  const M = window.DRONE_RF_MODEL;
  if (!M) {
    document.body.innerHTML = "<h2 style='padding:24px'>rf_model.js 로드 실패</h2>";
    return;
  }
  const W = M.weights;
  const ED_THRESH = M.meta.ed_threshold;
  const $ = (id) => document.getElementById(id);

  let scenario = "drone"; // drone | drone_wifi | wifi | noise
  let timer = null;

  const CLASSES = [
    { id: 3, name: "🚨 불법 드론 (FHSS)", color: "#ef4444" },
    { id: 1, name: "📶 선박 Wi-Fi (OFDM)", color: "#38bdf8" },
    { id: 2, name: "📡 연안 IoT / BT", color: "#2dd4bf" },
    { id: 0, name: "🟢 해상 배경 잡음", color: "#22c55e" },
  ];

  // Marsaglia-Tsang Gamma(4, 0.25) approximation via sum of 4 exponentials (exact!)
  function gamma4() {
    let s = 0;
    for (let i = 0; i < 4; i++) s += -Math.log(Math.max(1e-7, Math.random()));
    return s * 0.25;
  }

  // Matches train_drone_rf.py 1-to-1
  function synthesizeFrame(sc, snrDb, fogOn) {
    const H = 32, Wf = 32;
    const power = new Float32Array(H * Wf);
    const sig = new Float32Array(H * Wf);
    const linSnr = Math.pow(10, snrDb / 10);

    const addWifi = (wSnrLin) => {
      const f0 = 1 + Math.floor(Math.random() * (Wf - 10));
      const t0 = Math.floor(Math.random() * 4);
      const t1 = H - Math.floor(Math.random() * 4);
      for (let t = t0; t < t1; t++) {
        for (let f = f0; f < f0 + 8; f++) {
          sig[t * Wf + f] += wSnrLin * 1.4 * (0.8 + 0.4 * Math.random());
        }
      }
    };

    const addDrone = () => {
      const dwell = 2 + Math.floor(Math.random() * 2);
      const hopW = 1 + Math.floor(Math.random() * 2);
      let curF = Math.floor(Math.random() * (Wf - hopW));
      for (let t = 0; t < H; t += dwell) {
        for (let k = 0; k < 5; k++) {
          const nf = Math.floor(Math.random() * (Wf - hopW));
          if (Math.abs(nf - curF) >= 4) { curF = nf; break; }
        }
        const tEnd = Math.min(H, t + dwell);
        const amp = linSnr * 4.5 * (0.85 + 0.4 * Math.random());
        for (let tt = t; tt < tEnd; tt++) {
          for (let f = curF; f < curF + hopW; f++) sig[tt * Wf + f] += amp;
        }
      }
      // Video downlink carrier
      if (Math.random() < 0.7) {
        const vf = 2 + Math.floor(Math.random() * (Wf - 7));
        for (let t = 0; t < H; t++) {
          for (let f = vf; f < vf + 3; f++) {
            sig[t * Wf + f] += linSnr * 1.4 * (0.85 + 0.3 * Math.random());
          }
        }
      }
    };

    if (sc === "wifi") {
      addWifi(linSnr);
    } else if (sc === "drone") {
      addDrone();
    } else if (sc === "drone_wifi") {
      addDrone();
      addWifi(Math.pow(10, 1 / 10)); // normal ship Wi-Fi around +1 dB
    }

    let sumPower = 0;
    const xNorm = new Float32Array(H * Wf);
    for (let t = 0; t < H; t++) {
      const fade = fogOn ? (0.65 + 0.65 * Math.random()) : 1.0;
      for (let f = 0; f < Wf; f++) {
        const idx = t * Wf + f;
        const p = gamma4() + sig[idx] * fade;
        power[idx] = p;
        sumPower += p;
        const lp = Math.log10(p + 1e-4);
        xNorm[idx] = Math.max(0, Math.min(1, (lp + 0.6) / 1.8));
      }
    }
    return { xNorm, meanEnergy: sumPower / (H * Wf) };
  }

  // Pure-JS DroneRFNet forward pass (1x32x32 -> 4 logits)
  function conv2dRelu(input, inC, H, Wsize, weight, bias) {
    const outC = weight.length;
    const out = new Float32Array(outC * H * Wsize);
    for (let oc = 0; oc < outC; oc++) {
      const b = bias[oc], wOc = weight[oc], oBase = oc * H * Wsize;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < Wsize; x++) {
          let sum = b;
          for (let ic = 0; ic < inC; ic++) {
            const wIc = wOc[ic], iBase = ic * H * Wsize;
            for (let ky = -1; ky <= 1; ky++) {
              const iy = y + ky;
              if (iy < 0 || iy >= H) continue;
              const wRow = wIc[ky + 1], rowOff = iBase + iy * Wsize;
              for (let kx = -1; kx <= 1; kx++) {
                const ix = x + kx;
                if (ix < 0 || ix >= Wsize) continue;
                sum += input[rowOff + ix] * wRow[kx + 1];
              }
            }
          }
          out[oBase + y * Wsize + x] = sum > 0 ? sum : 0;
        }
      }
    }
    return out;
  }

  function maxPool2(input, C, H, Wsize) {
    const H2 = H >> 1, W2 = Wsize >> 1;
    const out = new Float32Array(C * H2 * W2);
    for (let c = 0; c < C; c++) {
      const iBase = c * H * Wsize, oBase = c * H2 * W2;
      for (let y = 0; y < H2; y++) {
        for (let x = 0; x < W2; x++) {
          const r0 = iBase + (y * 2) * Wsize + x * 2;
          const r1 = r0 + Wsize;
          let m = input[r0];
          if (input[r0 + 1] > m) m = input[r0 + 1];
          if (input[r1] > m) m = input[r1];
          if (input[r1 + 1] > m) m = input[r1 + 1];
          out[oBase + y * W2 + x] = m;
        }
      }
    }
    return out;
  }

  function inferFrame(xNorm) {
    const t0 = performance.now();
    const h1 = maxPool2(conv2dRelu(xNorm, 1, 32, 32, W.c1_w, W.c1_b), 12, 32, 32); // 12x16x16
    const h2 = maxPool2(conv2dRelu(h1, 12, 16, 16, W.c2_w, W.c2_b), 20, 16, 16);   // 20x8x8
    const h3 = conv2dRelu(h2, 20, 8, 8, W.c3_w, W.c3_b);                           // 24x8x8

    // Global Avg + Global Max Pooling -> 48
    const feat = new Float32Array(48);
    for (let c = 0; c < 24; c++) {
      const base = c * 64;
      let sum = 0, mx = -Infinity;
      for (let i = 0; i < 64; i++) {
        const v = h3[base + i];
        sum += v;
        if (v > mx) mx = v;
      }
      feat[c] = sum / 64;
      feat[24 + c] = mx;
    }

    const logits = new Float32Array(4);
    let maxL = -Infinity;
    for (let o = 0; o < 4; o++) {
      let s = W.fc_b[o];
      const wRow = W.fc_w[o];
      for (let i = 0; i < 48; i++) s += feat[i] * wRow[i];
      logits[o] = s;
      if (s > maxL) maxL = s;
    }
    let expSum = 0;
    const probs = [0, 0, 0, 0];
    for (let o = 0; o < 4; o++) { probs[o] = Math.exp(logits[o] - maxL); expSum += probs[o]; }
    for (let o = 0; o < 4; o++) probs[o] = (probs[o] / expSum) * 100;

    let pred = 0;
    for (let o = 1; o < 4; o++) if (probs[o] > probs[pred]) pred = o;
    return { pred, probs, ms: performance.now() - t0 };
  }

  // Viridis-like RF spectrogram color map
  function heatColor(v) {
    const t = Math.max(0, Math.min(1, v));
    let r, g, b;
    if (t < 0.35) {
      const u = t / 0.35;
      r = Math.round(8 + 22 * u);
      g = Math.round(16 + 75 * u);
      b = Math.round(40 + 95 * u);
    } else if (t < 0.7) {
      const u = (t - 0.35) / 0.35;
      r = Math.round(30 + 185 * u);
      g = Math.round(91 + 110 * u);
      b = Math.round(135 - 90 * u);
    } else {
      const u = (t - 0.7) / 0.3;
      r = Math.round(215 + 40 * u);
      g = Math.round(201 - 120 * u);
      b = Math.round(45 - 20 * u);
    }
    return `rgb(${r},${g},${b})`;
  }

  function drawSpectrogram(xNorm, isDrone) {
    const c = $("specCanvas");
    const ctx = c.getContext("2d");
    const CW = c.width, CH = c.height;
    ctx.clearRect(0, 0, CW, CH);
    const pad = { l: 44, r: 14, t: 20, b: 34 };
    const pw = CW - pad.l - pad.r, ph = CH - pad.t - pad.b;
    const cellW = pw / 32, cellH = ph / 32;

    for (let t = 0; t < 32; t++) {
      for (let f = 0; f < 32; f++) {
        ctx.fillStyle = heatColor(xNorm[t * 32 + f]);
        ctx.fillRect(pad.l + f * cellW, pad.t + t * cellH, Math.ceil(cellW), Math.ceil(cellH));
      }
    }

    // Axes & labels
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.strokeRect(pad.l, pad.t, pw, ph);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "11px sans-serif";
    const freqs = ["2.40", "2.42", "2.44", "2.46", "2.48 GHz"];
    freqs.forEach((lbl, i) => {
      const x = pad.l + (i / 4) * pw;
      ctx.fillText(lbl, i === 4 ? x - 44 : x - 12, CH - 12);
    });
    ctx.fillText("시간", 8, pad.t + 12);
    ctx.fillText("0ms", 10, pad.t + 30);
    ctx.fillText("32ms", 6, pad.t + ph - 4);

    if (isDrone) {
      ctx.fillStyle = "rgba(239, 68, 68, 0.88)";
      ctx.fillRect(pad.l + 8, pad.t + 8, 178, 24);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 12px sans-serif";
      ctx.fillText("🚨 DRONE FHSS DETECTED", pad.l + 15, pad.t + 24);
    }
    $("specFrame").classList.toggle("alert", isDrone);
  }

  function renderBenchChart() {
    const meta = M.meta;
    $("benchStats").innerHTML = `
      <div class="bs-item"><span>선박 Wi-Fi 오탐률 (기존 ED vs AI)</span><strong>ED ${meta.wifi_fa_ed}% → AI ${meta.wifi_fa_cnn}%</strong></div>
      <div class="bs-item"><span>드론 탐지율 (-3 dB / 0 dB)</span><strong>${M.snr_curve.find((x) => x.snr_db === -3).pd_cnn}% / ${M.snr_curve.find((x) => x.snr_db === 0).pd_cnn}%</strong></div>
    `;

    const c = $("curveCanvas");
    const g = c.getContext("2d");
    const CW = c.width, CH = c.height;
    g.clearRect(0, 0, CW, CH);
    const pad = { l: 40, r: 16, t: 22, b: 30 };
    const pw = CW - pad.l - pad.r, ph = CH - pad.t - pad.b;

    g.strokeStyle = "rgba(255,255,255,0.1)";
    g.fillStyle = "#94a3b8";
    g.font = "10.5px sans-serif";
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (i / 4) * ph;
      g.beginPath(); g.moveTo(pad.l, y); g.lineTo(CW - pad.r, y); g.stroke();
      g.fillText(`${100 - i * 25}%`, 4, y + 4);
    }

    const pts = M.snr_curve;
    const drawLine = (key, color, dash) => {
      g.save();
      g.strokeStyle = color;
      g.lineWidth = 2.4;
      g.setLineDash(dash);
      g.beginPath();
      pts.forEach((p, i) => {
        const x = pad.l + (i / (pts.length - 1)) * pw;
        const y = pad.t + (1 - p[key] / 100) * ph;
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      });
      g.stroke();
      g.restore();
    };
    drawLine("pd_ed", "#94a3b8", [5, 4]);
    drawLine("pd_cnn", "#22d3ee", []);

    pts.forEach((p, i) => {
      if (i % 2 === 0) {
        const x = pad.l + (i / (pts.length - 1)) * pw;
        g.fillStyle = "#94a3b8";
        g.fillText(`${p.snr_db}dB`, x - 12, CH - 8);
      }
    });

    g.fillStyle = "#22d3ee"; g.fillRect(pad.l + 4, 5, 10, 10);
    g.fillStyle = "#a5f3fc"; g.fillText("AI DroneRFNet (Wi-Fi 오탐 4.9%)", pad.l + 18, 13);
    g.fillStyle = "#94a3b8"; g.fillRect(pad.l + 204, 5, 10, 10);
    g.fillStyle = "#cbd5e1"; g.fillText("기존 ED (Wi-Fi 오탐 74.9%)", pad.l + 218, 13);
  }

  function runOneScan() {
    const snrDb = Number($("snrSlider").value);
    const fogOn = $("fogToggle").checked;
    $("snrOut").textContent = `${snrDb > 0 ? "+" : ""}${snrDb} dB`;

    const { xNorm, meanEnergy } = synthesizeFrame(scenario, snrDb, fogOn);
    const res = inferFrame(xNorm);
    const edAlarm = meanEnergy > ED_THRESH;
    const isDronePred = res.pred === 3;
    const isActuallyDrone = scenario === "drone" || scenario === "drone_wifi";

    drawSpectrogram(xNorm, isDronePred);
    $("inferChip").textContent = `CNN 추론 ${res.ms.toFixed(1)} ms`;

    const hero = $("alertHero");
    hero.classList.toggle("drone-on", isDronePred);
    const statusMap = {
      3: ["st-drone", "🚨 불법 드론 침입 경보!", "2.4 GHz 대역에서 드론 특유의 주파수 도약(FHSS) 스펙트럼 패턴이 탐지되었습니다. 관제실 경보를 발령합니다."],
      1: ["st-wifi", "📶 정상 선박 Wi-Fi (안전)", "고정 대역 OFDM 선박·항만 통신 신호로 판별되었습니다. 불법 드론 경보를 울리지 않습니다."],
      2: ["st-bt", "📡 연안 IoT / 블루투스 (안전)", "협대역 간헐 버스트 신호로 일반 생활·항만 기기 통신입니다."],
      0: ["st-clear", "🟢 이상 없음 (개방 대역)", "불법 드론이나 침입 RF 신호가 감지되지 않은 정상 해상 배경 상태입니다."],
    };
    const [stCls, title, desc] = statusMap[res.pred];
    hero.innerHTML = `
      <span class="pill-status ${stCls}">${title} (확신도 ${res.probs[res.pred].toFixed(1)}%)</span>
      <h3>${isDronePred ? "불법 드론 RF 신호 포착 — 항만 보안 경보" : "정상 해상 RF 환경 — 경보 없음"}</h3>
      <p>${desc}</p>
    `;

    // CNN vs ED comparison cards
    const cnnRight = isDronePred === isActuallyDrone;
    const edRight = edAlarm === isActuallyDrone;
    $("cnnVerdict").className = `cv ${cnnRight ? "ok-txt" : "warn-txt"}`;
    $("cnnVerdict").textContent = isDronePred ? "🚨 드론 경보 발령" : "✅ 정상 (경보 없음)";
    $("cnnNote").textContent = cnnRight
      ? (scenario === "wifi" ? "선박 Wi-Fi를 정확히 구분해 오탐 방지!" : "FHSS 2D 패턴 기반 정확한 판별")
      : "극저SNR 잡음으로 탐지 한계 도달";

    $("edVerdict").className = `cv ${edRight ? "ok-txt" : "bad-txt"}`;
    $("edVerdict").textContent = edAlarm ? "🚨 에너지 초과 경보" : "✅ 에너지 정상";
    $("edNote").textContent =
      scenario === "wifi" && edAlarm
        ? `❌ 오탐! 선박 Wi-Fi 에너지(${meanEnergy.toFixed(2)})를 드론으로 착각`
        : !edRight
        ? `❌ 미탐! 평균 에너지(${meanEnergy.toFixed(2)})가 임계값(${ED_THRESH}) 미만`
        : `평균 에너지 ${meanEnergy.toFixed(2)} (임계값 ${ED_THRESH})`;

    $("probBars").innerHTML = CLASSES.map((c) => {
      const p = res.probs[c.id];
      return `
        <div class="bar-row">
          <span>${c.name}</span>
          <div class="track"><div class="fill" style="width:${p.toFixed(1)}%;background:${c.color}"></div></div>
          <span style="text-align:right;color:#cbd5e1;">${p.toFixed(1)}%</span>
        </div>
      `;
    }).join("");
  }

  // Events
  $("scenarioGrid").querySelectorAll(".sc-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("scenarioGrid").querySelectorAll(".sc-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      scenario = btn.dataset.sc;
      runOneScan();
    });
  });
  $("snrSlider").addEventListener("input", runOneScan);
  $("fogToggle").addEventListener("change", runOneScan);
  $("scanOnceBtn").addEventListener("click", runOneScan);
  $("playBtn").addEventListener("click", () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
      $("playBtn").textContent = "▶ 실시간 연속 스캔";
      $("playBtn").classList.remove("playing");
    } else {
      $("playBtn").textContent = "⏸ 스캔 일시정지";
      $("playBtn").classList.add("playing");
      timer = setInterval(runOneScan, 650);
    }
  });

  renderBenchChart();
  runOneScan();
})();
