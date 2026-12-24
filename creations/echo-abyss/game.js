"use strict";

(function () {
  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  const $ = (id) => document.getElementById(id);

  let audioCtx = null;
  let muted = false;
  function getAudio() {
    if (muted) return null;
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    return audioCtx;
  }

  function playSonarPing() {
    const ac = getAudio();
    if (!ac) return;
    try {
      const now = ac.currentTime;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(1320, now);
      osc.frequency.exponentialRampToValueAtTime(980, now + 0.45);
      gain.gain.setValueAtTime(0.11, now);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.65);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now);
      osc.stop(now + 0.66);
    } catch (_) {}
  }

  function playTone(freq, dur = 0.14, type = "sine", vol = 0.08) {
    const ac = getAudio();
    if (!ac) return;
    try {
      const now = ac.currentTime;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now);
      osc.stop(now + dur);
    } catch (_) {}
  }

  const DEPTHS = ["800m", "1,600m", "2,500m"];
  const keys = {};
  let running = false;
  let stage = 1;
  let totalPings = 0;
  let totalScore = 0;
  let bestScore = Number(localStorage.getItem("echo_abyss_best") || 0);
  let lastTime = 0;
  let elapsed = 0;
  let heartbeatTimer = 0;

  const sub = {
    x: 80,
    y: H / 2,
    r: 13,
    angle: 0,
    o2: 100,
    pingCd: 0,
  };

  let rocks = [];
  let cores = [];
  let monsters = [];
  let pings = [];
  let exitGate = { x: W - 70, y: H / 2, r: 24, reveal: 0, open: false };
  let toasts = [];

  function addToast(text, x, y, color = "#a5f3fc") {
    toasts.push({ text, x, y, color, life: 1.5 });
  }

  function dist(ax, ay, bx, by) {
    return Math.hypot(ax - bx, ay - by);
  }

  function buildStage(st) {
    stage = st;
    sub.x = 76;
    sub.y = H / 2;
    sub.o2 = 100;
    sub.pingCd = 0;
    pings = [];
    toasts = [];

    exitGate = {
      x: W - 76,
      y: 120 + Math.random() * (H - 240),
      r: 24,
      reveal: 0,
      open: false,
    };

    // Generate rocks (avoid start & exit)
    rocks = [];
    const rockCount = 10 + st * 3;
    let tries = 0;
    while (rocks.length < rockCount && tries < 300) {
      tries++;
      const r = 24 + Math.random() * 26;
      const x = 155 + Math.random() * (W - 310);
      const y = 55 + Math.random() * (H - 110);
      if (dist(x, y, sub.x, sub.y) < r + 70) continue;
      if (dist(x, y, exitGate.x, exitGate.y) < r + 70) continue;
      if (rocks.some((o) => dist(x, y, o.x, o.y) < r + o.r + 36)) continue;
      rocks.push({ x, y, r, reveal: 0 });
    }

    // Generate 3 data cores
    cores = [];
    tries = 0;
    while (cores.length < 3 && tries < 300) {
      tries++;
      const x = 170 + Math.random() * (W - 300);
      const y = 70 + Math.random() * (H - 140);
      if (dist(x, y, sub.x, sub.y) < 120) continue;
      if (rocks.some((o) => dist(x, y, o.x, o.y) < o.r + 28)) continue;
      if (cores.some((c) => dist(x, y, c.x, c.y) < 120)) continue;
      cores.push({ x, y, r: 12, collected: false, reveal: 0 });
    }

    // Generate deep-sea monsters (1 -> 2 -> 3)
    monsters = [];
    for (let i = 0; i < st; i++) {
      let mx = 360 + Math.random() * (W - 440);
      let my = 80 + Math.random() * (H - 160);
      monsters.push({
        x: mx,
        y: my,
        r: 17,
        speed: 62 + st * 14,
        chaseSpeed: 108 + st * 16,
        targetX: mx,
        targetY: my,
        alert: 0, // seconds remaining in active hunt
        patrolAngle: Math.random() * Math.PI * 2,
        reveal: 0,
      });
    }

    // Emit one free initial orientation ping
    emitPing(false);
    updateHud();
  }

  function emitPing(countsAsNoise = true) {
    if (sub.pingCd > 0 && countsAsNoise) return;
    sub.pingCd = 0.65;
    pings.push({ x: sub.x, y: sub.y, r: 10, maxR: 350, speed: 340, alpha: 1 });
    playSonarPing();

    if (countsAsNoise) {
      totalPings++;
      // Alert nearby monsters to last ping position!
      for (const m of monsters) {
        if (dist(m.x, m.y, sub.x, sub.y) < 520) {
          m.targetX = sub.x;
          m.targetY = sub.y;
          m.alert = 5.5;
        }
      }
      updateHud();
    }
  }

  function updateHud() {
    const collected = cores.filter((c) => c.collected).length;
    $("stageVal").textContent = `${stage} / 3 (${DEPTHS[stage - 1]})`;
    $("coreVal").textContent = `${collected} / 3 💎`;
    $("o2Val").textContent = `${Math.max(0, Math.ceil(sub.o2))}%`;
    $("pingVal").textContent = `${totalPings}회`;

    let nearest = Infinity;
    let hunting = false;
    for (const m of monsters) {
      const d = dist(m.x, m.y, sub.x, sub.y);
      if (d < nearest) nearest = d;
      if (m.alert > 0) hunting = true;
    }
    if (nearest < 130) {
      $("threatVal").textContent = "🔴 바로 근처!";
    } else if (hunting) {
      $("threatVal").textContent = "🟠 소리 추적 중";
    } else {
      $("threatVal").textContent = "🟢 조용함";
    }
    $("stageWrap").classList.toggle("danger-pulse", nearest < 145);
    $("bestText").textContent = `최고 점수: ${bestScore.toLocaleString()}점`;
  }

  function startNewGame() {
    running = true;
    elapsed = 0;
    totalPings = 0;
    totalScore = 0;
    $("overlay").classList.add("hidden");
    buildStage(1);
    lastTime = performance.now();
  }

  function finishGame(won, reason) {
    running = false;
    if (won) {
      const bonus = Math.max(200, 1200 - totalPings * 25);
      totalScore += bonus;
    }
    if (totalScore > bestScore) {
      bestScore = totalScore;
      localStorage.setItem("echo_abyss_best", String(bestScore));
    }
    updateHud();

    const grade = !won ? "F" : totalPings <= 12 ? "S (스텔스 마스터)" : totalPings <= 22 ? "A" : "B";
    $("modalContent").innerHTML = `
      <h2>${won ? "🏆 심해 탈출 성공!" : "💀 심해 조난 — 게임 오버"}</h2>
      <p>
        ${reason}<br><br>
        최종 점수: <strong>${totalScore.toLocaleString()}점</strong> · 등급: <strong>${grade}</strong><br>
        총 음파 사용: <strong>${totalPings}회</strong> · 최고 기록: <strong>${bestScore.toLocaleString()}점</strong>
      </p>
      <button id="replayBtn" class="btn-primary" type="button">🔄 다시 잠수하기</button>
    `;
    $("overlay").classList.remove("hidden");
    document.getElementById("replayBtn").addEventListener("click", startNewGame);
    playTone(won ? 880 : 140, 0.35, won ? "triangle" : "sawtooth", 0.1);
  }

  function update(dt) {
    elapsed += dt;
    if (sub.pingCd > 0) sub.pingCd -= dt;

    // Oxygen drain
    sub.o2 -= dt * (1.8 + stage * 0.25);
    if (sub.o2 <= 0) {
      finishGame(false, "산소가 모두 소진되었습니다.");
      return;
    }

    // Submarine movement
    let dx = 0, dy = 0;
    if (keys["ArrowLeft"] || keys["KeyA"]) dx -= 1;
    if (keys["ArrowRight"] || keys["KeyD"]) dx += 1;
    if (keys["ArrowUp"] || keys["KeyW"]) dy -= 1;
    if (keys["ArrowDown"] || keys["KeyS"]) dy += 1;
    const boosting = (keys["ShiftLeft"] || keys["ShiftRight"]) && (dx !== 0 || dy !== 0);
    const spd = boosting ? 205 : 135;

    if (dx !== 0 || dy !== 0) {
      const l = Math.hypot(dx, dy);
      dx /= l; dy /= l;
      sub.angle = Math.atan2(dy, dx);
      const nx = Math.max(sub.r + 6, Math.min(W - sub.r - 6, sub.x + dx * spd * dt));
      const ny = Math.max(sub.r + 6, Math.min(H - sub.r - 6, sub.y + dy * spd * dt));
      // Rock collision
      let blocked = false;
      for (const rk of rocks) {
        if (dist(nx, ny, rk.x, rk.y) < sub.r + rk.r) {
          blocked = true;
          rk.reveal = Math.max(rk.reveal, 0.7);
          break;
        }
      }
      if (!blocked) {
        sub.x = nx;
        sub.y = ny;
      }
      if (boosting) {
        sub.o2 -= dt * 3.0;
        for (const m of monsters) {
          if (dist(m.x, m.y, sub.x, sub.y) < 220) {
            m.targetX = sub.x;
            m.targetY = sub.y;
            m.alert = Math.max(m.alert, 2.5);
          }
        }
      }
    }

    // Expand sonar pings & illuminate objects as wave passes
    for (let i = pings.length - 1; i >= 0; i--) {
      const p = pings[i];
      const prevR = p.r;
      p.r += p.speed * dt;
      p.alpha = Math.max(0, 1 - p.r / p.maxR);

      const checkReveal = (obj, extra = 0) => {
        const d = dist(p.x, p.y, obj.x, obj.y);
        if (d >= prevR - 14 - extra && d <= p.r + 14 + extra) {
          obj.reveal = 1.8;
        }
      };
      rocks.forEach((rk) => checkReveal(rk, rk.r));
      cores.forEach((c) => { if (!c.collected) checkReveal(c, 8); });
      monsters.forEach((m) => checkReveal(m, m.r));
      checkReveal(exitGate, exitGate.r);

      if (p.r >= p.maxR) pings.splice(i, 1);
    }

    // Fade reveal timers
    rocks.forEach((rk) => { rk.reveal = Math.max(0, rk.reveal - dt); });
    cores.forEach((c) => { c.reveal = Math.max(0, c.reveal - dt); });
    monsters.forEach((m) => { m.reveal = Math.max(0, m.reveal - dt); });
    exitGate.reveal = Math.max(0, exitGate.reveal - dt);

    // Collect cores
    for (const c of cores) {
      if (!c.collected && dist(sub.x, sub.y, c.x, c.y) < sub.r + c.r + 4) {
        c.collected = true;
        sub.o2 = Math.min(100, sub.o2 + 24);
        totalScore += 300;
        playTone(780, 0.1, "sine", 0.08);
        setTimeout(() => playTone(1040, 0.14, "sine", 0.08), 80);
        addToast("💎 코어 회수! +300 (산소 +24%)", c.x, c.y - 16, "#fde047");

        if (cores.every((x) => x.collected)) {
          exitGate.open = true;
          exitGate.reveal = 2.6;
          addToast("🌀 탈출 게이트 개방!", exitGate.x - 40, exitGate.y - 30, "#34d399");
        }
      }
    }

    // Check exit gate
    if (exitGate.open && dist(sub.x, sub.y, exitGate.x, exitGate.y) < sub.r + exitGate.r) {
      totalScore += 500;
      playTone(880, 0.12, "triangle", 0.09);
      if (stage < 3) {
        buildStage(stage + 1);
        addToast(`⬇️ 섹터 ${stage} 진입 (${DEPTHS[stage - 1]})`, sub.x + 70, sub.y - 26, "#a5f3fc");
        return;
      } else {
        finishGame(true, "3개 심해 구역의 모든 데이터 코어를 회수하고 탈출했습니다!");
        return;
      }
    }

    // Update monsters
    let nearest = Infinity;
    for (const m of monsters) {
      const dSub = dist(m.x, m.y, sub.x, sub.y);
      if (dSub < nearest) nearest = dSub;

      if (dSub < sub.r + m.r - 3) {
        finishGame(false, "심해 괴물에게 발각되어 잡혔습니다!");
        return;
      }

      if (dSub < 85) {
        // Very close proximity sense
        m.targetX = sub.x;
        m.targetY = sub.y;
        m.alert = 3.0;
      }

      if (m.alert > 0) {
        m.alert -= dt;
        const dT = dist(m.x, m.y, m.targetX, m.targetY);
        if (dT > 8) {
          m.x += ((m.targetX - m.x) / dT) * m.chaseSpeed * dt;
          m.y += ((m.targetY - m.y) / dT) * m.chaseSpeed * dt;
        }
      } else {
        // Silent patrol
        m.patrolAngle += (Math.random() - 0.5) * 1.4 * dt;
        m.x += Math.cos(m.patrolAngle) * m.speed * dt;
        m.y += Math.sin(m.patrolAngle) * m.speed * dt;
        if (m.x < 40 || m.x > W - 40) m.patrolAngle = Math.PI - m.patrolAngle;
        if (m.y < 40 || m.y > H - 40) m.patrolAngle = -m.patrolAngle;
      }
      m.x = Math.max(25, Math.min(W - 25, m.x));
      m.y = Math.max(25, Math.min(H - 25, m.y));
    }

    // Heartbeat sound when monster is close
    if (nearest < 170) {
      heartbeatTimer -= dt;
      if (heartbeatTimer <= 0) {
        playTone(62, 0.09, "sine", 0.12);
        heartbeatTimer = Math.max(0.28, (nearest / 170) * 0.75);
      }
    }

    // Update toasts
    for (let i = toasts.length - 1; i >= 0; i--) {
      toasts[i].y -= 20 * dt;
      toasts[i].life -= dt;
      if (toasts[i].life <= 0) toasts.splice(i, 1);
    }

    updateHud();
  }

  function draw() {
    // Pitch-black abyss background
    ctx.fillStyle = "#01050b";
    ctx.fillRect(0, 0, W, H);

    // Subtle submarine close-range headlamp glow
    const glow = ctx.createRadialGradient(sub.x, sub.y, 4, sub.x, sub.y, 58);
    glow.addColorStop(0, "rgba(34, 211, 238, 0.22)");
    glow.addColorStop(1, "rgba(1, 5, 11, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(sub.x, sub.y, 58, 0, Math.PI * 2);
    ctx.fill();

    // Draw sonar ping rings
    for (const p of pings) {
      ctx.strokeStyle = `rgba(34, 211, 238, ${p.alpha * 0.85})`;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Draw revealed rocks
    for (const rk of rocks) {
      const nearAlpha = dist(sub.x, sub.y, rk.x, rk.y) < rk.r + 48 ? 0.55 : 0;
      const a = Math.max(nearAlpha, Math.min(1, rk.reveal / 1.4));
      if (a <= 0.02) continue;
      ctx.fillStyle = `rgba(14, 42, 64, ${a * 0.6})`;
      ctx.strokeStyle = `rgba(56, 189, 248, ${a * 0.85})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(rk.x, rk.y, rk.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Draw revealed cores
    for (const c of cores) {
      if (c.collected) continue;
      const nearAlpha = dist(sub.x, sub.y, c.x, c.y) < 65 ? 0.9 : 0;
      const a = Math.max(nearAlpha, Math.min(1, c.reveal / 1.2));
      if (a <= 0.02) continue;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = "#fbbf24";
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = "14px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("💎", c.x, c.y + 5);
      ctx.restore();
    }

    // Draw exit gate
    const exitNear = dist(sub.x, sub.y, exitGate.x, exitGate.y) < 75 ? 0.85 : 0;
    const exitA = Math.max(exitGate.open ? 0.25 : 0, exitNear, Math.min(1, exitGate.reveal / 1.4));
    if (exitA > 0.02) {
      ctx.save();
      ctx.globalAlpha = exitA;
      ctx.strokeStyle = exitGate.open ? "#34d399" : "#64748b";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(exitGate.x, exitGate.y, exitGate.r + Math.sin(elapsed * 4) * 2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = "16px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(exitGate.open ? "🌀" : "🔒", exitGate.x, exitGate.y + 6);
      ctx.fillStyle = exitGate.open ? "#6ee7b7" : "#94a3b8";
      ctx.font = "bold 10.5px sans-serif";
      ctx.fillText(exitGate.open ? "탈출구" : "잠김", exitGate.x, exitGate.y + 36);
      ctx.restore();
    }

    // Draw revealed monsters
    for (const m of monsters) {
      const nearA = dist(sub.x, sub.y, m.x, m.y) < 70 ? 0.95 : 0;
      const a = Math.max(nearA, Math.min(1, m.reveal / 1.3));
      if (a <= 0.02) continue;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = "rgba(239, 68, 68, 0.35)";
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.r + Math.sin(elapsed * 8) * 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.font = "18px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("🦑", m.x, m.y + 6);
      ctx.restore();
    }

    // Draw player submarine
    ctx.save();
    ctx.translate(sub.x, sub.y);
    ctx.rotate(sub.angle);
    ctx.fillStyle = "#22d3ee";
    ctx.beginPath();
    ctx.ellipse(0, 0, 16, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ecfeff";
    ctx.lineWidth = 2;
    ctx.stroke();
    // Window
    ctx.fillStyle = "#082f49";
    ctx.beginPath();
    ctx.arc(6, 0, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Draw floating toasts
    ctx.textAlign = "center";
    for (const t of toasts) {
      ctx.globalAlpha = Math.min(1, t.life);
      ctx.font = "bold 13px sans-serif";
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.globalAlpha = 1;
  }

  function loop(now) {
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    if (running) update(dt);
    draw();
    requestAnimationFrame(loop);
  }

  window.addEventListener("keydown", (e) => {
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) {
      e.preventDefault();
    }
    keys[e.code] = true;
    if (e.code === "Space" && running) emitPing(true);
  });
  window.addEventListener("keyup", (e) => {
    keys[e.code] = false;
  });

  canvas.addEventListener("click", () => {
    if (running) emitPing(true);
  });

  $("startBtn").addEventListener("click", startNewGame);
  $("restartBtn").addEventListener("click", startNewGame);
  $("muteBtn").addEventListener("click", () => {
    muted = !muted;
    $("muteBtn").textContent = muted ? "🔇 소리 OFF" : "🔊 소리 ON";
  });

  $("bestText").textContent = `최고 점수: ${bestScore.toLocaleString()}점`;
  lastTime = performance.now();
  requestAnimationFrame(loop);
})();
