"use strict";

(function () {
  const M = window.TINY_SEG_MODEL;
  const DD = window.DISPATCH_DATA;
  const $ = (id) => document.getElementById(id);

  // State
  let currentMode = "preset"; // "preset" | "upload"
  let currentPresetKey = "large";
  let uploadedImage = null;
  let lastGrid = null;      // 2D int array (0..7)
  let lastPcts = null;      // length 8 percentages
  let lastInferMs = 0;

  // Map 4 preset buttons to representative SUIM TEST hotspots from dispatch_data.js
  function getPresetItem(key) {
    if (!DD || !DD.hotspots) return null;
    if (key === "large") return DD.hotspots.find((h) => h.gt_dispatch.level === 3) || DD.hotspots[0];
    if (key === "medium") return DD.hotspots.find((h) => h.gt_dispatch.level === 2) || DD.hotspots[4];
    if (key === "small") return DD.hotspots.find((h) => h.gt_dispatch.level === 1) || DD.hotspots[6];
    return DD.hotspots.find((h) => h.gt_dispatch.level === 0) || DD.hotspots[9];
  }

  // Pure-JS forward pass of school-GPU-trained BrowserTinySegNet (64x64x3 -> 16x16x8)
  function conv2dRelu(input, inC, H, W, weight, bias, applyRelu) {
    const outC = weight.length;
    const out = new Float32Array(outC * H * W);
    for (let oc = 0; oc < outC; oc++) {
      const b = bias[oc];
      const wOc = weight[oc];
      const oBase = oc * H * W;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          let sum = b;
          for (let ic = 0; ic < inC; ic++) {
            const wIc = wOc[ic];
            const iBase = ic * H * W;
            for (let ky = -1; ky <= 1; ky++) {
              const iy = y + ky;
              if (iy < 0 || iy >= H) continue;
              const wRow = wIc[ky + 1];
              const rowOff = iBase + iy * W;
              for (let kx = -1; kx <= 1; kx++) {
                const ix = x + kx;
                if (ix < 0 || ix >= W) continue;
                sum += input[rowOff + ix] * wRow[kx + 1];
              }
            }
          }
          out[oBase + y * W + x] = applyRelu ? (sum > 0 ? sum : 0) : sum;
        }
      }
    }
    return out;
  }

  function maxPool2x2(input, C, H, W) {
    const H2 = H >> 1, W2 = W >> 1;
    const out = new Float32Array(C * H2 * W2);
    for (let c = 0; c < C; c++) {
      const iBase = c * H * W, oBase = c * H2 * W2;
      for (let y = 0; y < H2; y++) {
        for (let x = 0; x < W2; x++) {
          const r0 = iBase + (y * 2) * W + x * 2;
          const r1 = r0 + W;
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

  function conv1x1(input, inC, H, W, weight, bias) {
    const outC = weight.length;
    const out = new Float32Array(outC * H * W);
    for (let oc = 0; oc < outC; oc++) {
      const b = bias[oc];
      const wOc = weight[oc];
      const oBase = oc * H * W;
      for (let i = 0; i < H * W; i++) {
        let sum = b;
        for (let ic = 0; ic < inC; ic++) {
          sum += input[ic * H * W + i] * wOc[ic][0][0];
        }
        out[oBase + i] = sum;
      }
    }
    return out;
  }

  function runTinySegNetOnImage(img) {
    const t0 = performance.now();
    const off = document.createElement("canvas");
    off.width = 64;
    off.height = 64;
    const ctx = off.getContext("2d");
    ctx.drawImage(img, 0, 0, 64, 64);
    const data = ctx.getImageData(0, 0, 64, 64).data;

    const x0 = new Float32Array(3 * 64 * 64);
    for (let i = 0; i < 64 * 64; i++) {
      x0[i] = data[i * 4] / 255;
      x0[4096 + i] = data[i * 4 + 1] / 255;
      x0[8192 + i] = data[i * 4 + 2] / 255;
    }

    const h1 = maxPool2x2(conv2dRelu(x0, 3, 64, 64, M.c1_w, M.c1_b, true), 16, 64, 64); // 16x32x32
    const h2 = maxPool2x2(conv2dRelu(h1, 16, 32, 32, M.c2_w, M.c2_b, true), 24, 32, 32); // 24x16x16
    const h3 = conv2dRelu(h2, 24, 16, 16, M.c3_w, M.c3_b, true);                          // 24x16x16
    const logits = conv1x1(h3, 24, 16, 16, M.head_w, M.head_b);                          // 8x16x16

    const grid = [];
    const counts = new Array(8).fill(0);
    for (let r = 0; r < 16; r++) {
      const row = [];
      for (let c = 0; c < 16; c++) {
        let bestC = 0, bestV = -Infinity;
        for (let k = 0; k < 8; k++) {
          const v = logits[k * 256 + r * 16 + c];
          if (v > bestV) { bestV = v; bestC = k; }
        }
        row.push(bestC);
        counts[bestC]++;
      }
      grid.push(row);
    }
    const pcts = counts.map((v) => (v / 256) * 100);
    const ms = performance.now() - t0;
    return { grid, pcts, ms };
  }

  function evaluateDispatch(pcts, frameArea, density) {
    const [, hd, pf, wr, ro, ri, fv] = pcts;
    const debrisPct = wr + ro;
    const ecoPct = ri + pf + fv;
    const areaM2 = (debrisPct / 100) * frameArea;
    const volM3 = (wr / 100) * frameArea * 0.45 + (ro / 100) * frameArea * 0.25;
    const weightKg = volM3 * density;

    let level, badge, vessel, crew, summary, ruleNote;
    if (debrisPct < 1.0) {
      level = 0;
      badge = "✅ 수거 불필요 (모니터링)";
      vessel = "출동 생략 (원격 모니터링 유지)";
      crew = "투입 인력: 없음 (0명)";
      summary = "쓰레기·인공잔해 비중이 1% 미만인 자연 해역으로 판단되어 불필요한 선박 출동을 생략합니다.";
      ruleNote = "잔해 비중 1% 미만 → 출동 생략(비용·연료 절감)";
    } else if (weightKg >= 450 || wr >= 25) {
      level = 3;
      badge = "🚢 대형 수거선 출동";
      vessel = "대형 크레인선 / 인양선 (20톤급 이상)";
      crew = "권장 인력: 인양·크레인 전문팀 4~6명";
      summary = "대형 침적 잔해가 화면의 큰 비중을 차지해 추정 하중이 450kg 이상입니다. 크레인 장비가 탑재된 대형 선박이 필요합니다.";
      ruleNote = "추정 무게 450kg 이상(또는 대형 잔해 25%↑) → 대형 크레인선 배정";
    } else if ((weightKg >= 80 || debrisPct >= 6) && ecoPct < 30) {
      level = 2;
      badge = "🚤 중형 수거선 출동";
      vessel = "중형 청항선 / 작업선 (5~10톤급) · ROV 1대";
      crew = "권장 인력: 선원 및 수거 작업자 2~4명";
      summary = "인력만으로 건지기 어려운 중규모 침적물입니다. 기계식 인양 장비를 갖춘 중형 수거선 투입이 효율적입니다.";
      ruleNote = "추정 무게 80~450kg · 생태계 밀집도 낮음 → 중형 수거선 배정";
    } else {
      level = 1;
      badge = "🤿 다이버 · 소형 보트 출동";
      vessel = "소형 작업 보트 (1~3톤급)";
      crew = "권장 인력: 산업/수중 다이버 2~3명";
      if (ecoPct >= 30 && debrisPct >= 6) {
        summary = "잔해 규모는 중간이지만 주변 산호·수초·어류 생태계 비중이 높아, 대형 장비 대신 다이버 정밀 수작업이 안전합니다.";
        ruleNote = `보호 생태계 ${ecoPct.toFixed(1)}% 밀집(30%↑) → 생태 비파괴 다이버 팀 배정`;
      } else {
        summary = "소규모 침적물로 추정되어 대형 선박 없이 소형 보트와 다이버 팀만으로 신속·저비용 회수가 가능합니다.";
        ruleNote = "추정 무게 80kg 미만 소규모 잔해 → 소형 보트·다이버 팀 배정";
      }
    }

    return {
      debrisPct, ecoPct, hd, wr, ro,
      areaM2, volM3, weightKg,
      level, badge, vessel, crew, summary, ruleNote,
    };
  }

  function overlayColorForClass(c) {
    // 3(WR), 4(RO) -> Debris red | 2(PF),5(RI),6(FV) -> Ecosystem amber | 1(HD) -> Diver blue | 0,7 -> transparent/dark
    if (c === 3 || c === 4) return "rgba(239, 68, 68, 0.58)";
    if (c === 2 || c === 5 || c === 6) return "rgba(234, 179, 8, 0.42)";
    if (c === 1) return "rgba(56, 189, 248, 0.55)";
    return null;
  }

  function renderPreview() {
    const canvas = $("previewCanvas");
    const ctx = canvas.getContext("2d");
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    // Background
    if (currentMode === "upload" && uploadedImage) {
      // Letterbox-fit uploaded photo
      ctx.fillStyle = "#09121e";
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(uploadedImage, 0, 0, W, H);
    } else {
      // Stylized deep-sea gradient background for preset mask view (no raw JPG bundled)
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, "#0f2c4a");
      grad.addColorStop(1, "#081728");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    }

    if ($("toggleOverlay").checked && lastGrid) {
      const rows = lastGrid.length, cols = lastGrid[0].length;
      const cw = W / cols, ch = H / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const cls = lastGrid[r][c];
          const col = overlayColorForClass(cls);
          if (col) {
            ctx.fillStyle = col;
            ctx.fillRect(c * cw, r * ch, Math.ceil(cw), Math.ceil(ch));
          } else if (currentMode === "preset" && cls === 7) {
            ctx.fillStyle = "rgba(148, 163, 184, 0.22)";
            ctx.fillRect(c * cw, r * ch, Math.ceil(cw), Math.ceil(ch));
          }
        }
      }
    }

    if (currentMode === "preset") {
      ctx.fillStyle = "rgba(9, 18, 30, 0.72)";
      ctx.fillRect(10, 10, 260, 26);
      ctx.fillStyle = "#cbd5e1";
      ctx.font = "12px sans-serif";
      const item = getPresetItem(currentPresetKey);
      ctx.fillText(`SUIM 실측 샘플 (${item ? item.sample_id : ""}) · 마스크 시각화`, 18, 27);
    }
  }

  function renderResults() {
    if (!lastPcts) return;
    const frameArea = Number($("frameArea").value);
    const density = Number($("density").value);
    $("frameAreaOut").textContent = `${frameArea.toFixed(1)} m²`;
    $("densityOut").textContent = `${density} kg/m³`;

    const res = evaluateDispatch(lastPcts, frameArea, density);
    const lvClass = `lv${res.level}`;

    $("dispatchHero").innerHTML = `
      <span class="dispatch-badge ${lvClass}">${res.badge}</span>
      <h3>${res.vessel}</h3>
      <div class="crew">${res.crew}</div>
      <p class="summary">${res.summary}</p>
    `;

    const wLo = Math.round(res.weightKg * 0.6), wHi = Math.round(res.weightKg * 1.4);
    const vLo = (res.volM3 * 0.6).toFixed(2), vHi = (res.volM3 * 1.4).toFixed(2);
    $("weightVal").textContent = `${Math.round(res.weightKg).toLocaleString()} kg`;
    $("weightRange").textContent = `추정 범위 (±40%): ${wLo.toLocaleString()} ~ ${wHi.toLocaleString()} kg`;
    $("volVal").textContent = `${res.volM3.toFixed(2)} m³`;
    $("volRange").textContent = `추정 범위 (±40%): ${vLo} ~ ${vHi} m³`;

    $("debrisRatio").textContent = `${res.debrisPct.toFixed(1)}% (면적 약 ${res.areaM2.toFixed(2)} m²)`;
    $("ecoRatio").textContent = `${res.ecoPct.toFixed(1)}%`;

    $("basisList").innerHTML = `
      <li><strong>탐지 면적 환산:</strong> AI가 쓰레기·인공잔해 영역을 <strong>${res.debrisPct.toFixed(1)}%</strong>(구조물 ${res.wr.toFixed(1)}% · 장비 ${res.ro.toFixed(1)}%)로 식별 → 촬영 면적(${frameArea.toFixed(1)} m²) 기준 약 <strong>${res.areaM2.toFixed(2)} m²</strong>.</li>
      <li><strong>부피 · 무게 추정:</strong> 평균 유효 두께(구조물 0.45m · 장비 0.25m)로 부피 <strong>${res.volM3.toFixed(2)} m³</strong> 산출 후 유효 밀도(${density} kg/m³)를 곱해 약 <strong>${Math.round(res.weightKg).toLocaleString()} kg</strong> 추정.</li>
      <li><strong>생태계 보호 점검:</strong> 주변 산호·수초·어류 비중이 <strong>${res.ecoPct.toFixed(1)}%</strong>로 ${res.ecoPct >= 30 ? "높아 대형 기계 투입 시 훼손 우려가 있음" : "낮아 기계식 수거선 투입이 가능함"}.</li>
      <li><strong>배차 기준 적용:</strong> ${res.ruleNote}.</li>
    `;

    renderPreview();
  }

  function loadPreset(key) {
    currentMode = "preset";
    currentPresetKey = key;
    const item = getPresetItem(key);
    if (!item) return;
    lastGrid = item.gt_grid;
    lastPcts = item.gt_pcts;
    $("sourceTag").textContent = `SUIM 실측 (${item.sample_id})`;
    $("inferTag").textContent = "SUIM 실측 마스크";
    $("presetRow").querySelectorAll(".preset-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.preset === key);
    });
    renderResults();
  }

  function handleFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      currentMode = "upload";
      uploadedImage = img;
      const out = runTinySegNetOnImage(img);
      lastGrid = out.grid;
      lastPcts = out.pcts;
      lastInferMs = out.ms;
      $("sourceTag").textContent = `업로드: ${file.name.slice(0, 22)}`;
      $("inferTag").textContent = `AI 분석 완료 (${lastInferMs.toFixed(0)} ms)`;
      $("presetRow").querySelectorAll(".preset-btn").forEach((b) => b.classList.remove("active"));
      renderResults();
    };
    img.src = url;
  }

  // Events
  const dropzone = $("dropzone");
  const fileInput = $("fileInput");
  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") fileInput.click(); });
  fileInput.addEventListener("change", (e) => handleFile(e.target.files[0]));
  dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("dragover"); });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
  });

  $("presetRow").querySelectorAll(".preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => loadPreset(btn.dataset.preset));
  });

  $("toggleOverlay").addEventListener("change", renderPreview);
  $("frameArea").addEventListener("input", renderResults);
  $("density").addEventListener("input", renderResults);

  // Initial load
  loadPreset("large");
})();
