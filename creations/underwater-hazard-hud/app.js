"use strict";

(function () {
  const HM = window.HAZARD_GOGGLE_MODEL;
  if (!HM) {
    document.body.innerHTML = "<h2 style='padding:24px'>hazard_model.js 로드 실패</h2>";
    return;
  }
  const W = HM.weights;
  const $ = (id) => document.getElementById(id);

  let mode = "preset"; // "preset" | "upload"
  let presetKey = "danger";
  let uploadedImg = null;
  let lastGrid = null; // 16x16 int (0..4)

  const CLASS_META = [
    { id: 0, name: "개방 수역 (안전)", color: "#22c55e" },
    { id: 1, name: "🪸 암초 · 산호초", color: "#ef4444" },
    { id: 2, name: "🪨 해저 암반", color: "#f97316" },
    { id: 3, name: "🚢 인공 장애물", color: "#a855f7" },
    { id: 4, name: "🤿 주변 다이버", color: "#38bdf8" },
  ];

  // Pure-JS forward pass of school-GPU-trained HazardGoggleNet (64x64x3 -> 16x16x5)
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

  function maxPool2x2(input, C, H, Wsize) {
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

  function conv1x1(input, inC, H, Wsize, weight, bias) {
    const outC = weight.length;
    const out = new Float32Array(outC * H * Wsize);
    for (let oc = 0; oc < outC; oc++) {
      const b = bias[oc], wOc = weight[oc], oBase = oc * H * Wsize;
      for (let i = 0; i < H * Wsize; i++) {
        let sum = b;
        for (let ic = 0; ic < inC; ic++) {
          sum += input[ic * H * Wsize + i] * wOc[ic][0][0];
        }
        out[oBase + i] = sum;
      }
    }
    return out;
  }

  function inferOnImage(img) {
    const t0 = performance.now();
    const off = document.createElement("canvas");
    off.width = 64; off.height = 64;
    const ctx = off.getContext("2d");
    ctx.drawImage(img, 0, 0, 64, 64);
    const data = ctx.getImageData(0, 0, 64, 64).data;

    const x0 = new Float32Array(3 * 64 * 64);
    for (let i = 0; i < 4096; i++) {
      x0[i] = data[i * 4] / 255;
      x0[4096 + i] = data[i * 4 + 1] / 255;
      x0[8192 + i] = data[i * 4 + 2] / 255;
    }

    const h1 = maxPool2x2(conv2dRelu(x0, 3, 64, 64, W.c1_w, W.c1_b), 16, 64, 64);
    const h2 = maxPool2x2(conv2dRelu(h1, 16, 32, 32, W.c2_w, W.c2_b), 28, 32, 32);
    const h3 = conv2dRelu(h2, 28, 16, 16, W.c3_w, W.c3_b);
    const logits = conv1x1(h3, 28, 16, 16, W.head_w, W.head_b);

    const grid = [];
    for (let r = 0; r < 16; r++) {
      const row = [];
      for (let c = 0; c < 16; c++) {
        let bestC = 0, bestV = -Infinity;
        for (let k = 0; k < 5; k++) {
          const v = logits[k * 256 + r * 16 + c];
          if (v > bestV) { bestV = v; bestC = k; }
        }
        row.push(bestC);
      }
      grid.push(row);
    }
    return { grid, ms: performance.now() - t0 };
  }

  function analyzeGrid(grid) {
    const counts = [0, 0, 0, 0, 0];
    let obsTotal = 0, centerObs = 0, leftObs = 0, rightObs = 0;
    let centerCount = 0, leftCount = 0, rightCount = 0;

    for (let r = 0; r < 16; r++) {
      for (let c = 0; c < 16; c++) {
        const cls = grid[r][c];
        counts[cls]++;
        const isObs = cls === 1 || cls === 2 || cls === 3;
        if (isObs) obsTotal++;
        if (r >= 4 && r < 12 && c >= 4 && c < 12) {
          centerCount++;
          if (isObs) centerObs++;
        }
        if (r >= 3 && r < 13 && c < 6) {
          leftCount++;
          if (isObs) leftObs++;
        }
        if (r >= 3 && r < 13 && c >= 10) {
          rightCount++;
          if (isObs) rightObs++;
        }
      }
    }

    const pcts = counts.map((v) => (v / 256) * 100);
    const totalObsPct = (obsTotal / 256) * 100;
    const centerObsPct = (centerObs / centerCount) * 100;
    const leftObsPct = (leftObs / leftCount) * 100;
    const rightObsPct = (rightObs / rightCount) * 100;
    const diverPct = pcts[4];

    let level, badge, headline, advice;
    if (centerObsPct >= 50 || totalObsPct >= 55) {
      level = 3;
      badge = "🔴 위험 (DANGER)";
      headline = "전방 암초·장애물 밀집 — 즉시 정지 및 회피!";
      advice = "정면 시야에 장애물이 매우 높게 탐지되었습니다. 전진을 멈추고 안전한 방향으로 우회하세요.";
    } else if (centerObsPct >= 22 || totalObsPct >= 28) {
      level = 2;
      badge = "🟠 경계 (WARNING)";
      headline = "전방 수중 장애물 감지 — 감속 및 우회 필요";
      advice = "전방 및 주변에 암초·암반 또는 인공 구조물이 분포해 있습니다. 속도를 줄이고 회피 경로를 확보하세요.";
    } else if (totalObsPct >= 8 || diverPct >= 8) {
      level = 1;
      badge = "🟡 주의 (CAUTION)";
      headline = diverPct >= 8 && totalObsPct < 8 ? "주변 다이버 근접 — 안전 거리 유지" : "주변부 암초·장애물 존재 — 시야 주시";
      advice = "정면 충돌 위험은 낮지만 주변부 장애물 또는 다이버가 감지되어 주의가 필요합니다.";
    } else {
      level = 0;
      badge = "🟢 안전 (SAFE)";
      headline = "전방 개방 수역 — 정상 진행 가능";
      advice = "전방 시야에서 위협적인 암초·장애물이 탐지되지 않았습니다.";
    }

    // Avoidance direction recommendation
    let steer;
    if (level === 0) {
      steer = "✅ 직진 가능";
    } else if (leftObsPct >= 45 && rightObsPct >= 45) {
      steer = "⬆️ 수면 상향 회피 권장";
    } else if (leftObsPct + 6 < rightObsPct) {
      steer = "⬅️ 좌측 회피 권장";
    } else if (rightObsPct + 6 < leftObsPct) {
      steer = "➡️ 우측 회피 권장";
    } else {
      steer = "⬆️ 감속 · 상방 시야 확보";
    }

    // Dominant hazard type
    const hazTypes = [
      { name: "암초·산호초", pct: pcts[1] },
      { name: "해저 암반", pct: pcts[2] },
      { name: "인공 장애물(구조물/장비)", pct: pcts[3] },
    ].sort((a, b) => b.pct - a.pct);

    return {
      pcts, totalObsPct, centerObsPct, leftObsPct, rightObsPct, diverPct,
      level, badge, headline, advice, steer, dominant: hazTypes[0],
    };
  }

  function renderHud(analysis) {
    const canvas = $("hudCanvas");
    const ctx = canvas.getContext("2d");
    const CW = canvas.width, CH = canvas.height;
    ctx.clearRect(0, 0, CW, CH);

    if (mode === "upload" && uploadedImg) {
      ctx.drawImage(uploadedImg, 0, 0, CW, CH);
    } else {
      const grad = ctx.createLinearGradient(0, 0, 0, CH);
      grad.addColorStop(0, "#0b2b47");
      grad.addColorStop(1, "#051424");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, CW, CH);
    }

    const showHud = $("toggleHud").checked;
    if (showHud && lastGrid) {
      const cw = CW / 16, ch = CH / 16;
      const overlayCols = [
        null,
        "rgba(239, 68, 68, 0.50)",   // 1 Reef
        "rgba(249, 115, 22, 0.48)",  // 2 Rock
        "rgba(168, 85, 247, 0.55)",  // 3 Artificial obstacle
        "rgba(56, 189, 248, 0.52)",  // 4 Diver
      ];
      for (let r = 0; r < 16; r++) {
        for (let c = 0; c < 16; c++) {
          const col = overlayCols[lastGrid[r][c]];
          if (col) {
            ctx.fillStyle = col;
            ctx.fillRect(c * cw, r * ch, Math.ceil(cw), Math.ceil(ch));
          }
        }
      }

      // Smart Goggle Center Reticle (forward danger zone: rows 4..12, cols 4..12)
      const rx = CW * 0.25, ry = CH * 0.25, rw = CW * 0.5, rh = CH * 0.5;
      const lvCol = ["#22c55e", "#eab308", "#f97316", "#ef4444"][analysis.level];
      ctx.strokeStyle = lvCol;
      ctx.lineWidth = 2.5;
      ctx.setLineDash([8, 6]);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);

      // HUD Top Banner inside goggle view
      ctx.fillStyle = "rgba(5, 12, 21, 0.78)";
      ctx.fillRect(10, 10, CW - 20, 30);
      ctx.fillStyle = lvCol;
      ctx.font = "bold 12.5px sans-serif";
      ctx.fillText(`HUD ${analysis.badge}`, 18, 29);
      ctx.fillStyle = "#a5f3fc";
      ctx.textAlign = "right";
      ctx.fillText(analysis.steer, CW - 18, 29);
      ctx.textAlign = "left";
    }
  }

  function renderUI(analysis) {
    $("riskHero").innerHTML = `
      <div class="risk-top">
        <span class="risk-pill lv${analysis.level}">${analysis.badge}</span>
        <span class="steer-pill">${analysis.steer}</span>
      </div>
      <h3>${analysis.headline}</h3>
      <p>${analysis.advice}</p>
    `;

    $("centerVal").textContent = `${analysis.centerObsPct.toFixed(1)}%`;
    $("totalVal").textContent = `${analysis.totalObsPct.toFixed(1)}%`;

    $("bars").innerHTML = [1, 2, 3, 4]
      .map((cid) => {
        const meta = CLASS_META[cid];
        const pct = analysis.pcts[cid];
        return `
          <div class="bar-row">
            <span>${meta.name}</span>
            <div class="track"><div class="fill" style="width:${Math.min(100, pct)}%;background:${meta.color}"></div></div>
            <span style="text-align:right;color:#cbd5e1;">${pct.toFixed(1)}%</span>
          </div>
        `;
      })
      .join("");

    $("basisList").innerHTML = `
      <li><strong>전방 시야 밀도:</strong> 수경 정면 중앙 구역의 장애물 점유율이 <strong>${analysis.centerObsPct.toFixed(1)}%</strong>(전체 ${analysis.totalObsPct.toFixed(1)}%)로 측정되어 <strong>${analysis.badge}</strong> 판정.</li>
      <li><strong>주요 위험 요소:</strong> ${analysis.dominant.pct >= 1 ? `<strong>${analysis.dominant.name} (${analysis.dominant.pct.toFixed(1)}%)</strong>가 가장 큰 비중을 차지함.` : "뚜렷한 암초·장애물이 탐지되지 않음."} ${analysis.diverPct >= 5 ? `(주변 다이버 ${analysis.diverPct.toFixed(1)}% 감지)` : ""}</li>
      <li><strong>회피 방향 판단:</strong> 좌측 장애물 <strong>${analysis.leftObsPct.toFixed(1)}%</strong> vs 우측 장애물 <strong>${analysis.rightObsPct.toFixed(1)}%</strong> 비교 결과 → <strong>${analysis.steer}</strong>.</li>
    `;

    renderHud(analysis);
  }

  function loadPreset(key) {
    mode = "preset";
    presetKey = key;
    const p = HM.presets[key];
    if (!p) return;
    lastGrid = p.grid;
    $("sourceChip").textContent = `SUIM 예시 (${p.sample_id})`;
    $("inferChip").textContent = `SUIM 실측 · AI 일치 ${p.pixel_acc}%`;
    $("presetRow").querySelectorAll(".preset-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.preset === key);
    });
    renderUI(analyzeGrid(lastGrid));
  }

  function handleFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      mode = "upload";
      uploadedImg = img;
      const out = inferOnImage(img);
      lastGrid = out.grid;
      $("sourceChip").textContent = `업로드: ${file.name.slice(0, 20)}`;
      $("inferChip").textContent = `온디바이스 AI (${out.ms.toFixed(0)} ms)`;
      $("presetRow").querySelectorAll(".preset-btn").forEach((b) => b.classList.remove("active"));
      renderUI(analyzeGrid(lastGrid));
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

  $("presetRow").querySelectorAll(".preset-btn").forEach((b) => {
    b.addEventListener("click", () => loadPreset(b.dataset.preset));
  });
  $("toggleHud").addEventListener("change", () => {
    if (lastGrid) renderHud(analyzeGrid(lastGrid));
  });

  loadPreset("danger");
})();
