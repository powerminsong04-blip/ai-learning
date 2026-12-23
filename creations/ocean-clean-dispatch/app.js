"use strict";

(function () {
  const DD = window.DISPATCH_DATA;
  const OD = window.OCEAN_DATA;
  if (!DD) {
    document.body.innerHTML = "<h2 style='padding:24px'>dispatch_data.js 로드 실패</h2>";
    return;
  }

  const $ = (id) => document.getElementById(id);

  // Local PC day03 RTX 5060 reference (from timing_pc.csv, single-class count vs 8-class count note)
  const PC_REF = { 1: 0.137, 48: 1.354, 256: null };

  const PORTS = {
    namhang: { name: "부산 남항 거점", lat: 35.06, lon: 129.02 },
    newport: { name: "부산 신항 거점", lat: 35.07, lon: 128.82 },
    gijang: { name: "기장 대변항 거점", lat: 35.22, lon: 129.23 },
  };

  // Virtual 900 MHz relay stations (same model as busan-maritime-route)
  const STATIONS = [
    { name: "중계소 A (가덕)", lat: 34.96, lon: 128.86 },
    { name: "중계소 B (영도)", lat: 35.06, lon: 129.08 },
    { name: "중계소 C (기장)", lat: 35.20, lon: 129.24 },
  ];

  const LEVEL_META = {
    3: { label: "🚢 L3 대형 크레인선", color: "#ef4444", cls: "lv3" },
    2: { label: "🚤 L2 중형 수거선/ROV", color: "#f59e0b", cls: "lv2" },
    1: { label: "🤿 L1 다이버/소형 보트", color: "#3b82f6", cls: "lv1" },
    0: { label: "✅ L0 전송 생략", color: "#22c55e", cls: "lv0" },
  };

  const MASK_COLORS = [
    "#0f172a", // 0 BW Water
    "#3b82f6", // 1 HD Diver
    "#22c55e", // 2 PF Plants
    "#06b6d4", // 3 WR Wrecks/Debris
    "#ef4444", // 4 RO Robot/Gear
    "#d946ef", // 5 RI Reefs
    "#eab308", // 6 FV Fish
    "#cbd5e1", // 7 SR Seafloor
  ];

  // State
  let activeFilter = "all";
  let selectedIdx = 0;
  let computedSites = [];
  let mapBounds = { latMin: 34.90, latMax: 35.27, lonMin: 128.76, lonMax: 129.40 };
  let siteScreenPts = [];

  const rad = (x) => (x * Math.PI) / 180;
  function km(lat1, lon1, lat2, lon2) {
    const p = rad(lat1), q = rad(lat2);
    const a = Math.sin((q - p) / 2) ** 2 + Math.cos(p) * Math.cos(q) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(Math.min(1, a)));
  }

  // Extract representative environmental snapshot from OCEAN_DATA (2024 dates)
  const dateSelect = $("dateSelect");
  let availableDates = [];
  if (OD && Array.isArray(OD.dates)) {
    availableDates = OD.dates
      .map((d, idx) => ({ d, idx }))
      .filter((x) => x.d >= "2024-01-01" && x.d <= "2024-12-31");
    // Sample every 15 days + latest for clean dropdown
    const picked = availableDates.filter((_, i) => i % 15 === 0);
    if (availableDates.length && picked.at(-1)?.d !== availableDates.at(-1).d) {
      picked.push(availableDates.at(-1));
    }
    picked.reverse().forEach((x) => {
      const opt = document.createElement("option");
      opt.value = String(x.idx);
      opt.textContent = `${x.d} (09 UTC)`;
      dateSelect.appendChild(opt);
    });
  } else {
    const opt = document.createElement("option");
    opt.value = "0";
    opt.textContent = "기본 기상 가정 (풍속 5m/s, 파고 1.0m)";
    dateSelect.appendChild(opt);
  }

  function getOceanEnvAt(dateIdx) {
    // Average valid Busan-area wind/wave/sst from OCEAN_DATA if available
    if (!OD || !OD.weather) return { wind: 5.5, wave: 1.1, sst: 18.0, air: 16.0 };
    const t = Number(dateIdx) || 0;
    const avg = (arr) => {
      if (!arr) return null;
      let s = 0, c = 0;
      for (const v of arr) {
        if (typeof v === "number" && Number.isFinite(v)) { s += v; c++; }
      }
      return c ? s / c : null;
    };
    const u = avg(OD.weather.u10?.[t]);
    const v = avg(OD.weather.v10?.[t]);
    const wind = avg(OD.weather.wind_speed?.[t]) ?? (u != null && v != null ? Math.hypot(u, v) : 5.5);
    const wave = avg(OD.weather.swh?.[t]) ?? 1.1;
    let air = avg(OD.weather.t2m?.[t]);
    if (air != null && air > 150) air -= 273.15;
    const sst = avg(OD.sst?.[t]) ?? 18.0;
    return { wind, wave, sst, air: air ?? 17.0 };
  }

  function estimateSinr(lat, lon, env) {
    const margin = 0.35 * env.wind + 1.1 * env.wave + 0.12 * Math.abs(env.air - env.sst);
    const horizon = 4.12 * (Math.sqrt(40) + Math.sqrt(8));
    let bestRx = -Infinity;
    for (const s of STATIONS) {
      const d = Math.max(1.0, km(lat, lon, s.lat, s.lon));
      const fspl = 32.44 + 20 * Math.log10(900) + 20 * Math.log10(d);
      const loss = 0.75 * Math.max(0, d - horizon);
      const rx = 33 + 10 - fspl - loss - margin;
      if (rx > bestRx) bestRx = rx;
    }
    const floor = 10 * Math.log10(10 ** (-101 / 10) + 10 ** (-97 / 10));
    return bestRx - floor;
  }

  function recomputeDispatch(pcts, frameArea, density, ecoLimit) {
    const [, , pf, wr, ro, ri, fv] = pcts;
    const targetPct = wr + ro;
    const ecoPct = ri + pf + fv;
    const areaM2 = (targetPct / 100) * frameArea;
    const volM3 = (wr / 100) * frameArea * 0.45 + (ro / 100) * frameArea * 0.25;
    const weightKg = volM3 * density;

    let level, unit, reason;
    if (targetPct < 1.0) {
      level = 0;
      unit = "수거 불필요 (전송 생략)";
      reason = "인공잔해 비중 1% 미만 — 빈 바다/자연 해역으로 판단해 원본 전송 생략(통신 절감)";
    } else if (weightKg >= 450 || wr >= 25) {
      level = 3;
      unit = "대형 크레인선 / 인양선";
      reason = "대형 침적 구조물 고비중 — 추정 하중이 커서 크레인·중장비 인양 선박 투입 필수";
    } else if ((weightKg >= 80 || targetPct >= 6) && ecoPct < ecoLimit) {
      level = 2;
      unit = "중형 수거선 / ROV";
      reason = "중규모 인공잔해 — 인력 수거 한계 초과, 기계식 수거선 또는 ROV 투입 권장";
    } else {
      level = 1;
      unit = "다이버 / 소형 보트 팀";
      reason =
        ecoPct >= ecoLimit && targetPct >= 6
          ? `주변 산호·수초·어류 생태계(${ecoPct.toFixed(1)}%) 밀집 — 비파괴 정밀 수작업 권장`
          : "소규모 잔해 — 소형 보트·잠수사 팀으로 신속 회수 가능";
    }

    return {
      targetPct,
      ecoPct,
      areaM2,
      volM3,
      weightKg,
      level,
      unit,
      reason,
    };
  }

  // Fine 32x24 grid Dijkstra over Busan coastal bounding box for smooth shortest vs comm-aware routing
  const GW = 34, GH = 22;
  function buildCommGrid(env) {
    const grid = new Float32Array(GW * GH);
    for (let r = 0; r < GH; r++) {
      const lat = mapBounds.latMin + ((r + 0.5) / GH) * (mapBounds.latMax - mapBounds.latMin);
      for (let c = 0; c < GW; c++) {
        const lon = mapBounds.lonMin + ((c + 0.5) / GW) * (mapBounds.lonMax - mapBounds.lonMin);
        grid[r * GW + c] = estimateSinr(lat, lon, env);
      }
    }
    return grid;
  }

  function latLonToCell(lat, lon) {
    const r = Math.max(0, Math.min(GH - 1, Math.floor(((lat - mapBounds.latMin) / (mapBounds.latMax - mapBounds.latMin)) * GH)));
    const c = Math.max(0, Math.min(GW - 1, Math.floor(((lon - mapBounds.lonMin) / (mapBounds.lonMax - mapBounds.lonMin)) * GW)));
    return r * GW + c;
  }
  function cellToLatLon(idx) {
    const r = Math.floor(idx / GW), c = idx % GW;
    return [
      mapBounds.latMin + ((r + 0.5) / GH) * (mapBounds.latMax - mapBounds.latMin),
      mapBounds.lonMin + ((c + 0.5) / GW) * (mapBounds.lonMax - mapBounds.lonMin),
    ];
  }

  function dijkstraPath(startIdx, endIdx, sinrGrid, weight, threshold) {
    const N = GW * GH;
    const dist = new Float64Array(N).fill(Infinity);
    const parent = new Int32Array(N).fill(-1);
    const done = new Uint8Array(N);
    dist[startIdx] = 0;
    for (let step = 0; step < N; step++) {
      let u = -1, best = Infinity;
      for (let i = 0; i < N; i++) {
        if (!done[i] && dist[i] < best) { best = dist[i]; u = i; }
      }
      if (u < 0 || u === endIdx) break;
      done[u] = 1;
      const r = Math.floor(u / GW), c = u % GW;
      const [lat1, lon1] = cellToLatLon(u);
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const nr = r + dr, nc = c + dc;
          if (nr < 0 || nr >= GH || nc < 0 || nc >= GW) continue;
          const v = nr * GW + nc;
          const [lat2, lon2] = cellToLatLon(v);
          const d = km(lat1, lon1, lat2, lon2);
          const minS = Math.min(sinrGrid[u], sinrGrid[v]);
          const pen = 1 + weight * Math.max(0, threshold - minS) / 6;
          const nd = dist[u] + d * pen;
          if (nd < dist[v]) { dist[v] = nd; parent[v] = u; }
        }
      }
    }
    const path = [];
    let cur = endIdx;
    while (cur !== -1) { path.push(cur); if (cur === startIdx) break; cur = parent[cur]; }
    return path.reverse();
  }

  function computeMultiStopTour(port, targetSites, sinrGrid, weight, threshold) {
    if (!targetSites.length) return { cells: [], distKm: 0, covPct: 100, avgSinr: 0, order: [] };
    // Greedy nearest-neighbor visit order from port
    const remaining = [...targetSites];
    const order = [];
    let curLat = port.lat, curLon = port.lon;
    while (remaining.length) {
      let bestI = 0, bestD = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const d = km(curLat, curLon, remaining[i].lat, remaining[i].lon);
        if (d < bestD) { bestD = d; bestI = i; }
      }
      const next = remaining.splice(bestI, 1)[0];
      order.push(next);
      curLat = next.lat; curLon = next.lon;
    }
    const waypoints = [{ lat: port.lat, lon: port.lon }, ...order];
    const allCells = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const seg = dijkstraPath(
        latLonToCell(waypoints[i].lat, waypoints[i].lon),
        latLonToCell(waypoints[i + 1].lat, waypoints[i + 1].lon),
        sinrGrid,
        weight,
        threshold
      );
      if (i > 0 && seg.length) seg.shift();
      allCells.push(...seg);
    }
    let totalDist = 0, coveredDist = 0, weightedSinr = 0;
    for (let i = 1; i < allCells.length; i++) {
      const [a1, a2] = cellToLatLon(allCells[i - 1]);
      const [b1, b2] = cellToLatLon(allCells[i]);
      const d = km(a1, a2, b1, b2);
      const s1 = sinrGrid[allCells[i - 1]], s2 = sinrGrid[allCells[i]];
      totalDist += d;
      weightedSinr += d * ((s1 + s2) / 2);
      if (Math.min(s1, s2) >= threshold) coveredDist += d;
    }
    return {
      cells: allCells,
      distKm: totalDist,
      covPct: totalDist ? (coveredDist / totalDist) * 100 : 100,
      avgSinr: totalDist ? weightedSinr / totalDist : 0,
      order,
    };
  }

  function sinrColor(v) {
    // Deep ocean palette: low SINR = muted rose/navy, high SINR = teal/cyan
    const t = Math.max(0, Math.min(1, (v + 10) / 30));
    const r = Math.round(58 + (18 - 58) * t);
    const g = Math.round(35 + (140 - 35) * t);
    const b = Math.round(68 + (148 - 68) * t);
    return `rgb(${r},${g},${b})`;
  }

  function renderKpis(counts) {
    const m = DD.meta;
    const speedup = (m.gpu_inference_fps / m.cpu_inference_fps).toFixed(1);
    $("kpiStrip").innerHTML = `
      <div class="kpi">
        <div class="label">SUIM 1,598장 GPU 전체 스캔</div>
        <div class="value">${m.gpu_full_scan_ms} ms</div>
        <div class="sub">${m.server_gpu} 실측</div>
      </div>
      <div class="kpi">
        <div class="label">MiniUNet AI 추론 속도</div>
        <div class="value">${m.gpu_inference_fps.toLocaleString()} img/s</div>
        <div class="sub">CPU(${m.cpu_inference_fps} img/s) 대비 ${speedup}× 빠름</div>
      </div>
      <div class="kpi">
        <div class="label">빈 바다 필터링 · 통신 절감</div>
        <div class="value">${m.bandwidth_save_pct}%</div>
        <div class="sub">1,598장 중 ${DD.level_counts_all["0"].toLocaleString()}장 전송 생략 가능</div>
      </div>
      <div class="kpi">
        <div class="label">현재 부산 12개 구역 배차</div>
        <div class="value">L3:${counts[3]} · L2:${counts[2]} · L1:${counts[1]}</div>
        <div class="sub">전송 생략(L0): ${counts[0]}곳 · 슬라이더 연동</div>
      </div>
    `;
  }

  function drawMap(sinrGrid, shortTour, commTour, port, filteredSet) {
    const canvas = $("mapCanvas");
    const g = canvas.getContext("2d");
    const W = canvas.width, H = canvas.height;
    g.clearRect(0, 0, W, H);
    const pad = { l: 56, r: 22, t: 24, b: 36 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;

    const toXY = (lat, lon) => [
      pad.l + ((lon - mapBounds.lonMin) / (mapBounds.lonMax - mapBounds.lonMin)) * pw,
      pad.t + (1 - (lat - mapBounds.latMin) / (mapBounds.latMax - mapBounds.latMin)) * ph,
    ];

    // Heatmap cells
    const cw = pw / GW, ch = ph / GH;
    for (let r = 0; r < GH; r++) {
      for (let c = 0; c < GW; c++) {
        const val = sinrGrid[r * GW + c];
        g.fillStyle = sinrColor(val);
        g.fillRect(pad.l + c * cw, pad.t + (GH - 1 - r) * ch, cw + 0.6, ch + 0.6);
      }
    }

    // Subtle grid lines & lat/lon ticks
    g.strokeStyle = "rgba(255,255,255,0.08)";
    g.lineWidth = 1;
    g.fillStyle = "#94a3b8";
    g.font = "11px sans-serif";
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (i / 4) * ph;
      const lat = mapBounds.latMax - (i / 4) * (mapBounds.latMax - mapBounds.latMin);
      g.beginPath(); g.moveTo(pad.l, y); g.lineTo(W - pad.r, y); g.stroke();
      g.fillText(`${lat.toFixed(2)}°N`, 6, y + 4);
    }
    for (let i = 0; i <= 4; i++) {
      const x = pad.l + (i / 4) * pw;
      const lon = mapBounds.lonMin + (i / 4) * (mapBounds.lonMax - mapBounds.lonMin);
      g.beginPath(); g.moveTo(x, pad.t); g.lineTo(x, H - pad.b); g.stroke();
      g.fillText(`${lon.toFixed(2)}°E`, x - 18, H - 12);
    }

    // Draw routes
    const drawCellsRoute = (cells, color, width, dash) => {
      if (cells.length < 2) return;
      g.save();
      g.strokeStyle = color;
      g.lineWidth = width;
      g.lineJoin = "round";
      g.lineCap = "round";
      g.setLineDash(dash);
      g.beginPath();
      cells.forEach((idx, k) => {
        const [lat, lon] = cellToLatLon(idx);
        const [x, y] = toXY(lat, lon);
        if (k === 0) g.moveTo(x, y); else g.lineTo(x, y);
      });
      g.stroke();
      g.restore();
    };
    drawCellsRoute(shortTour.cells, "rgba(248,250,252,0.85)", 2.4, [6, 5]);
    drawCellsRoute(commTour.cells, "#2dd4bf", 3.6, []);

    // Draw relay stations
    STATIONS.forEach((s) => {
      const [x, y] = toXY(s.lat, s.lon);
      g.fillStyle = "#ffffff";
      g.strokeStyle = "#0b1420";
      g.lineWidth = 2;
      g.beginPath(); g.arc(x, y, 6, 0, Math.PI * 2); g.fill(); g.stroke();
      g.fillStyle = "#e2e8f0";
      g.font = "bold 11px sans-serif";
      g.fillText(s.name, x + 9, y + 4);
    });

    // Draw port
    const [px, py] = toXY(port.lat, port.lon);
    g.fillStyle = "#38bdf8";
    g.strokeStyle = "#fff";
    g.lineWidth = 2;
    g.fillRect(px - 7, py - 7, 14, 14);
    g.strokeRect(px - 7, py - 7, 14, 14);
    g.fillStyle = "#bae6fd";
    g.font = "bold 12px sans-serif";
    g.fillText(`⚓ ${port.name}`, px + 10, py - 4);

    // Draw 12 survey sites
    siteScreenPts = [];
    computedSites.forEach((s, idx) => {
      const [x, y] = toXY(s.lat, s.lon);
      siteScreenPts.push({ idx, x, y });
      const active = filteredSet.has(idx);
      const isSel = idx === selectedIdx;
      const col = LEVEL_META[s.dyn.level].color;

      g.save();
      g.globalAlpha = active ? 1 : 0.32;
      if (isSel) {
        g.beginPath();
        g.arc(x, y, 14, 0, Math.PI * 2);
        g.strokeStyle = "#ffffff";
        g.lineWidth = 2.5;
        g.stroke();
      }
      g.beginPath();
      g.arc(x, y, isSel ? 9 : 7.5, 0, Math.PI * 2);
      g.fillStyle = col;
      g.fill();
      g.strokeStyle = "#0b1420";
      g.lineWidth = 2;
      g.stroke();

      g.fillStyle = "#f8fafc";
      g.font = isSel ? "bold 11.5px sans-serif" : "10.5px sans-serif";
      g.fillText(`${s.site_id}`, x + 10, y + 4);
      g.restore();
    });
  }

  function renderMaskCanvas(canvasId, grid) {
    const c = $(canvasId);
    const g = c.getContext("2d");
    const rows = grid.length, cols = grid[0].length;
    const cw = c.width / cols, ch = c.height / rows;
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        g.fillStyle = MASK_COLORS[grid[r][col]] || "#000";
        g.fillRect(col * cw, r * ch, Math.ceil(cw), Math.ceil(ch));
      }
    }
  }

  function renderSelectedDetail() {
    const s = computedSites[selectedIdx];
    if (!s) return;
    const d = s.dyn;
    const lv = LEVEL_META[d.level];
    $("detailTitle").textContent = `${s.site_id} · ${s.name} (${s.zone})`;
    $("detailSub").textContent = `SUIM 테스트 샘플: ${s.sample_id} · 좌표 (${s.lat.toFixed(2)}°N, ${s.lon.toFixed(2)}°E) · AI 예측 등급: ${LEVEL_META[s.pred_dispatch.level].label}`;
    $("detailAcc").textContent = `AI 픽셀 정확도 ${s.pixel_acc}%`;

    $("dispatchBanner").innerHTML = `
      <span class="badge ${lv.cls}">${lv.label}</span>
      <div style="font-weight:700;font-size:15px;">${d.unit}</div>
      <p class="reason">${d.reason}</p>
    `;

    const wLo = Math.round(d.weightKg * 0.6), wHi = Math.round(d.weightKg * 1.4);
    const vLo = (d.volM3 * 0.6).toFixed(2), vHi = (d.volM3 * 1.4).toFixed(2);
    $("statMini").innerHTML = `
      <div><span>추정 잔해 면적</span><strong>${d.areaM2.toFixed(2)} m²</strong><small>WR+RO ${d.targetPct.toFixed(1)}%</small></div>
      <div><span>추정 부피 (±40%)</span><strong>${d.volM3.toFixed(2)} m³</strong><small>${vLo} ~ ${vHi} m³</small></div>
      <div><span>추정 무게 (±40%)</span><strong>${d.weightKg.toFixed(0)} kg</strong><small>${wLo} ~ ${wHi} kg · 생태계 ${d.ecoPct.toFixed(1)}%</small></div>
    `;

    $("classBars").innerHTML = DD.classes
      .map((c, i) => {
        const pct = s.gt_pcts[i];
        return `
          <div class="bar-row">
            <span>${c.code} ${c.name}</span>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, pct)}%;background:${MASK_COLORS[i]}"></div></div>
            <span style="text-align:right;color:#cbd5e1;">${pct.toFixed(1)}%</span>
          </div>
        `;
      })
      .join("");

    renderMaskCanvas("gtCanvas", s.gt_grid);
    renderMaskCanvas("predCanvas", s.pred_grid);

    $("maskLegend").innerHTML = DD.classes
      .map((c, i) => `<span><i class="dot" style="background:${MASK_COLORS[i]}"></i>${c.code} ${c.name}</span>`)
      .join("");
  }

  function renderBenchAndTrain() {
    // Table
    $("benchTable").innerHTML = DD.server_benchmarks
      .map((b) => {
        const pcVal = PC_REF[b.n] != null ? `${PC_REF[b.n].toFixed(3)} ms` : "미측정";
        const ratio = (b.cpu_ms / b.gpu_roundtrip_ms).toFixed(1);
        return `
          <tr>
            <td><strong>${b.n}장</strong></td>
            <td>${b.cpu_ms.toFixed(2)} ms</td>
            <td>${b.gpu_pure_ms.toFixed(2)} ms</td>
            <td><strong>${b.gpu_roundtrip_ms.toFixed(2)} ms</strong> (${b.cpu_ms > b.gpu_roundtrip_ms ? `${ratio}× 빠름` : "CPU 우세"})</td>
            <td>${pcVal}</td>
            <td>${b.peak_mib.toFixed(1)} MiB</td>
          </tr>
        `;
      })
      .join("");

    // Benchmark bar chart
    const bc = $("benchCanvas");
    const bg = bc.getContext("2d");
    bg.clearRect(0, 0, bc.width, bc.height);
    const pad = { l: 46, r: 16, t: 20, b: 34 };
    const pw = bc.width - pad.l - pad.r, ph = bc.height - pad.t - pad.b;
    const maxMs = Math.max(...DD.server_benchmarks.map((b) => b.cpu_ms)) * 1.1;

    bg.strokeStyle = "rgba(255,255,255,0.1)";
    bg.fillStyle = "#94a3b8";
    bg.font = "11px sans-serif";
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (i / 4) * ph;
      const val = Math.round(maxMs * (1 - i / 4));
      bg.beginPath(); bg.moveTo(pad.l, y); bg.lineTo(bc.width - pad.r, y); bg.stroke();
      bg.fillText(`${val}`, 6, y + 4);
    }

    const groupW = pw / DD.server_benchmarks.length;
    DD.server_benchmarks.forEach((b, idx) => {
      const gx = pad.l + idx * groupW + 18;
      const bw = 28;
      const hCpu = (b.cpu_ms / maxMs) * ph;
      const hGpu = (b.gpu_roundtrip_ms / maxMs) * ph;
      bg.fillStyle = "#64748b";
      bg.fillRect(gx, pad.t + ph - hCpu, bw, hCpu);
      bg.fillStyle = "#2dd4bf";
      bg.fillRect(gx + bw + 8, pad.t + ph - hGpu, bw, hGpu);

      bg.fillStyle = "#e2e8f0";
      bg.fillText(`${b.n}장`, gx + 18, bc.height - 10);
      bg.fillStyle = "#cbd5e1";
      bg.fillText(`${Math.round(b.cpu_ms)}`, gx, pad.t + ph - hCpu - 4);
      bg.fillStyle = "#5eead4";
      bg.fillText(`${Math.round(b.gpu_roundtrip_ms)}`, gx + bw + 8, pad.t + ph - hGpu - 4);
    });
    bg.fillStyle = "#64748b"; bg.fillRect(pad.l + 8, 4, 10, 10);
    bg.fillStyle = "#cbd5e1"; bg.fillText("서버 CPU", pad.l + 22, 13);
    bg.fillStyle = "#2dd4bf"; bg.fillRect(pad.l + 96, 4, 10, 10);
    bg.fillStyle = "#5eead4"; bg.fillText("RTX 6000 Ada (왕복)", pad.l + 110, 13);

    // Training curve chart
    const tc = $("trainCanvas");
    const tg = tc.getContext("2d");
    tg.clearRect(0, 0, tc.width, tc.height);
    const tpw = tc.width - pad.l - pad.r, tph = tc.height - pad.t - pad.b;
    const hist = DD.train_history;

    tg.strokeStyle = "rgba(255,255,255,0.1)";
    tg.fillStyle = "#94a3b8";
    tg.font = "11px sans-serif";
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (i / 4) * tph;
      tg.beginPath(); tg.moveTo(pad.l, y); tg.lineTo(tc.width - pad.r, y); tg.stroke();
      tg.fillText(`${100 - i * 25}%`, 6, y + 4);
    }

    // Accuracy line
    tg.strokeStyle = "#38bdf8";
    tg.lineWidth = 2.5;
    tg.beginPath();
    hist.forEach((h, i) => {
      const x = pad.l + (i / (hist.length - 1)) * tpw;
      const y = pad.t + (1 - h.test_pixel_acc / 100) * tph;
      if (i === 0) tg.moveTo(x, y); else tg.lineTo(x, y);
    });
    tg.stroke();

    // Loss line (normalized to 0..2.2)
    tg.strokeStyle = "#f59e0b";
    tg.lineWidth = 2;
    tg.beginPath();
    hist.forEach((h, i) => {
      const x = pad.l + (i / (hist.length - 1)) * tpw;
      const y = pad.t + (1 - Math.min(1, h.train_loss / 2.2)) * tph;
      if (i === 0) tg.moveTo(x, y); else tg.lineTo(x, y);
    });
    tg.stroke();

    tg.fillStyle = "#38bdf8"; tg.fillRect(pad.l + 8, 4, 10, 10);
    tg.fillStyle = "#bae6fd"; tg.fillText(`Test 정확도 (${hist.at(-1).test_pixel_acc}%)`, pad.l + 22, 13);
    tg.fillStyle = "#f59e0b"; tg.fillRect(pad.l + 172, 4, 10, 10);
    tg.fillStyle = "#fde68a"; tg.fillText(`Train Loss (${hist.at(-1).train_loss})`, pad.l + 186, 13);
    tg.fillStyle = "#94a3b8";
    tg.fillText("Epoch 1", pad.l, tc.height - 10);
    tg.fillText(`Epoch ${hist.length}`, tc.width - pad.r - 48, tc.height - 10);
  }

  function renderTable() {
    $("siteTable").innerHTML = computedSites
      .map((s, idx) => {
        const d = s.dyn;
        const lv = LEVEL_META[d.level];
        return `
          <tr data-idx="${idx}" class="${idx === selectedIdx ? "selected" : ""}">
            <td><strong>${s.site_id}</strong></td>
            <td>${s.name}</td>
            <td><code>${s.sample_id}</code></td>
            <td>${d.targetPct.toFixed(1)}%</td>
            <td>${d.ecoPct.toFixed(1)}%</td>
            <td>${d.volM3.toFixed(2)} m³</td>
            <td><strong>${d.weightKg.toFixed(0)} kg</strong></td>
            <td><span class="badge ${lv.cls}" style="margin:0;padding:3px 8px;font-size:11px;">${lv.label}</span></td>
          </tr>
        `;
      })
      .join("");

    $("siteTable").querySelectorAll("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        selectedIdx = Number(tr.dataset.idx);
        updateAll();
      });
    });
  }

  function updateAll() {
    const frameArea = Number($("frameArea").value);
    const density = Number($("density").value);
    const ecoLimit = Number($("ecoLimit").value);
    const threshold = Number($("sinrThresh").value);
    const weight = Number($("commWeight").value);
    const port = PORTS[$("portSelect").value];
    const env = getOceanEnvAt(dateSelect.value);

    $("frameAreaOut").textContent = `${frameArea.toFixed(1)} m²`;
    $("densityOut").textContent = `${density} kg/m³`;
    $("ecoLimitOut").textContent = `${ecoLimit}%`;
    $("sinrThreshOut").textContent = `${threshold} dB`;
    $("commWeightOut").textContent = weight.toFixed(1);

    const counts = { 0: 0, 1: 0, 2: 0, 3: 0 };
    computedSites = DD.hotspots.map((h) => {
      const dyn = recomputeDispatch(h.gt_pcts, frameArea, density, ecoLimit);
      counts[dyn.level]++;
      return { ...h, dyn };
    });

    const filteredSites = [];
    const filteredSet = new Set();
    computedSites.forEach((s, idx) => {
      const match = activeFilter === "all" ? s.dyn.level > 0 : s.dyn.level === Number(activeFilter);
      if (match) {
        filteredSites.push(s);
        filteredSet.add(idx);
      }
    });

    const sinrGrid = buildCommGrid(env);
    const shortTour = computeMultiStopTour(port, filteredSites, sinrGrid, 0, threshold);
    const commTour = computeMultiStopTour(port, filteredSites, sinrGrid, weight, threshold);

    renderKpis(counts);
    drawMap(sinrGrid, shortTour, commTour, port, filteredSet);
    renderSelectedDetail();
    renderTable();

    $("routeBadge").textContent = `순회 대상 ${filteredSites.length}곳 · 풍속 ${env.wind.toFixed(1)}m/s · 파고 ${env.wave.toFixed(1)}m`;
    $("routeSummary").innerHTML = `
      <div class="route-box">
        <div class="rb-title">거리 최단 순회 (점선)</div>
        <div class="rb-val">${shortTour.distKm.toFixed(1)} km</div>
        <div class="rb-sub">통신 유지율 ${shortTour.covPct.toFixed(1)}% · 평균 ${shortTour.avgSinr.toFixed(1)} dB</div>
      </div>
      <div class="route-box">
        <div class="rb-title">통신 고려 최적 순회 (실선)</div>
        <div class="rb-val">${commTour.distKm.toFixed(1)} km</div>
        <div class="rb-sub">통신 유지율 ${commTour.covPct.toFixed(1)}% · 평균 ${commTour.avgSinr.toFixed(1)} dB</div>
      </div>
      <div class="route-box">
        <div class="rb-title">추천 순회 순서</div>
        <div class="rb-val" style="font-size:13px;">${commTour.order.length ? commTour.order.map((x) => x.site_id).join(" → ") : "대상 없음"}</div>
        <div class="rb-sub">${port.name} 출발</div>
      </div>
    `;
  }

  // Event bindings
  $("filterGrid").querySelectorAll(".filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("filterGrid").querySelectorAll(".filter-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeFilter = btn.dataset.level;
      updateAll();
    });
  });

  ["frameArea", "density", "ecoLimit", "portSelect", "dateSelect", "sinrThresh", "commWeight"].forEach((id) => {
    $(id).addEventListener("input", updateAll);
    $(id).addEventListener("change", updateAll);
  });

  $("resetBtn").addEventListener("click", () => {
    $("frameArea").value = "6";
    $("density").value = "450";
    $("ecoLimit").value = "30";
    $("portSelect").value = "namhang";
    $("sinrThresh").value = "5";
    $("commWeight").value = "4";
    activeFilter = "all";
    $("filterGrid").querySelectorAll(".filter-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.level === "all");
    });
    updateAll();
  });

  $("mapCanvas").addEventListener("click", (e) => {
    const rect = $("mapCanvas").getBoundingClientRect();
    const scaleX = $("mapCanvas").width / rect.width;
    const scaleY = $("mapCanvas").height / rect.height;
    const mx = (e.clientX - rect.left) * scaleX;
    const my = (e.clientY - rect.top) * scaleY;
    let best = -1, bestD = 24;
    for (const p of siteScreenPts) {
      const d = Math.hypot(p.x - mx, p.y - my);
      if (d < bestD) { bestD = d; best = p.idx; }
    }
    if (best >= 0) {
      selectedIdx = best;
      updateAll();
    }
  });

  renderBenchAndTrain();
  updateAll();
})();
