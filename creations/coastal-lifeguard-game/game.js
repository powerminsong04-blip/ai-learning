"use strict";

(function () {
  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  const SHORE_Y = 148;

  const $ = (id) => document.getElementById(id);

  // Sound synthesis via WebAudio (no external files)
  let audioCtx = null;
  let muted = false;
  function beep(freq, dur = 0.12, type = "sine", vol = 0.08) {
    if (muted) return;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(vol, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + dur);
    } catch (_) {}
  }

  const TOOLS = {
    tube: { id: "tube", name: "구명튜브", icon: "🛟", color: "#ef4444", x: 150, y: 82 },
    rope: { id: "rope", name: "구조 로프", icon: "🪝", color: "#f59e0b", x: 700, y: 78 },
    boat: { id: "boat", name: "제트스키", icon: "🚤", color: "#38bdf8", x: 785, y: 124 },
  };

  const SAFE_ZONE = { x: 440, y: 62, r: 44 };

  // Static ocean hazards: reefs and rip currents
  const REEFS = [
    { x: 210, y: 310, r: 34 },
    { x: 640, y: 280, r: 38 },
    { x: 460, y: 430, r: 32 },
  ];
  const RIPS = [
    { x: 315, y: 220, w: 68, h: 280, pushY: 58 },
    { x: 725, y: 250, w: 72, h: 270, pushY: 64 },
  ];

  const keys = {};
  let running = false;
  let lastTime = 0;
  let elapsed = 0;
  let timeLeft = 90;
  let score = 0;
  let rescued = 0;
  let lives = 3;
  let spawnTimer = 0;
  let bestScore = Number(localStorage.getItem("coastguard_best") || 0);
  let toasts = [];

  const player = {
    x: 440,
    y: 112,
    r: 15,
    tool: null, // null | 'tube' | 'rope' | 'boat'
    carrying: null, // victim object
    facing: 1,
  };

  let victims = [];

  function addToast(text, x, y, color = "#ffffff") {
    toasts.push({ text, x, y, color, life: 1.5 });
  }

  function spawnVictim() {
    if (victims.length >= 4) return;
    // Choose type: tube (normal), rope (near reef), boat (deep/rip)
    const roll = Math.random();
    let req = "tube";
    let x = 100 + Math.random() * (W - 200);
    let y = SHORE_Y + 70 + Math.random() * 140;
    let label = "익수자";

    if (roll < 0.34) {
      req = "tube";
      label = "일반 익수자";
      x = 90 + Math.random() * (W - 180);
      y = SHORE_Y + 65 + Math.random() * 130;
    } else if (roll < 0.67) {
      req = "rope";
      label = "암초 고립";
      const reef = REEFS[Math.floor(Math.random() * REEFS.length)];
      const ang = Math.random() * Math.PI * 2;
      x = reef.x + Math.cos(ang) * (reef.r + 14);
      y = reef.y + Math.sin(ang) * (reef.r + 14);
    } else {
      req = "boat";
      label = "먼바다/이안류";
      x = 120 + Math.random() * (W - 240);
      y = H - 115 + Math.random() * 75;
    }

    // Avoid spawning right on top of another victim
    for (const v of victims) {
      if (Math.hypot(v.x - x, v.y - y) < 60) return;
    }

    const maxTime = req === "boat" ? 28 : 24;
    victims.push({
      x,
      y,
      r: 14,
      req,
      label,
      hp: maxTime,
      maxHp: maxTime,
      phase: Math.random() * Math.PI * 2,
    });
    beep(520, 0.08, "triangle", 0.05);
  }

  function updateHud() {
    $("rescuedVal").textContent = `${rescued}명`;
    $("scoreVal").textContent = score.toLocaleString();
    $("toolVal").textContent = player.tool ? `${TOOLS[player.tool].icon} ${TOOLS[player.tool].name}` : "없음 (맨몸)";
    $("timeVal").textContent = `${Math.max(0, Math.ceil(timeLeft))}초`;
    $("livesVal").textContent = "❤️".repeat(Math.max(0, lives)) + "🖤".repeat(Math.max(0, 3 - lives));
    $("bestText").textContent = `최고 기록: ${bestScore.toLocaleString()}점`;
  }

  function resetGame() {
    running = true;
    elapsed = 0;
    timeLeft = 90;
    score = 0;
    rescued = 0;
    lives = 3;
    spawnTimer = 1.0;
    victims = [];
    toasts = [];
    player.x = 440;
    player.y = 112;
    player.tool = null;
    player.carrying = null;
    $("overlay").classList.add("hidden");
    spawnVictim();
    spawnVictim();
    updateHud();
    beep(660, 0.1, "sine", 0.08);
    lastTime = performance.now();
  }

  function endGame(victory) {
    running = false;
    if (score > bestScore) {
      bestScore = score;
      localStorage.setItem("coastguard_best", String(bestScore));
    }
    updateHud();
    $("modalContent").innerHTML = `
      <h2>${victory ? "🏆 근무 완료! 멋진 구조였습니다!" : "🚨 구조 실패 — 게임 오버"}</h2>
      <p>
        총 <strong>${rescued}명</strong>을 안전하게 구조했고, 최종 점수는 <strong>${score.toLocaleString()}점</strong>입니다.<br>
        (최고 기록: <strong>${bestScore.toLocaleString()}점</strong>)
      </p>
      <button id="replayBtn" class="btn-primary" type="button">🔄 다시 출동하기</button>
    `;
    $("overlay").classList.remove("hidden");
    document.getElementById("replayBtn").addEventListener("click", resetGame);
    beep(victory ? 880 : 220, 0.28, victory ? "triangle" : "sawtooth", 0.09);
  }

  function tryPickupTool(manual) {
    if (player.carrying) return;
    for (const key of Object.keys(TOOLS)) {
      const t = TOOLS[key];
      const d = Math.hypot(player.x - t.x, player.y - t.y);
      if (d < 34) {
        if (player.tool !== t.id) {
          player.tool = t.id;
          addToast(`${t.icon} ${t.name} 장착!`, t.x, t.y - 22, "#fde047");
          beep(740, 0.09, "sine", 0.07);
          updateHud();
        } else if (manual) {
          addToast(`이미 ${t.name} 보유 중`, t.x, t.y - 22, "#bae6fd");
        }
        return;
      }
    }
  }

  function update(dt) {
    elapsed += dt;
    timeLeft -= dt;
    if (timeLeft <= 0) {
      endGame(true);
      return;
    }

    // Player movement
    let dx = 0, dy = 0;
    if (keys["ArrowLeft"] || keys["KeyA"]) dx -= 1;
    if (keys["ArrowRight"] || keys["KeyD"]) dx += 1;
    if (keys["ArrowUp"] || keys["KeyW"]) dy -= 1;
    if (keys["ArrowDown"] || keys["KeyS"]) dy += 1;
    if (dx !== 0 || dy !== 0) {
      const len = Math.hypot(dx, dy);
      dx /= len;
      dy /= len;
      if (dx !== 0) player.facing = dx > 0 ? 1 : -1;
    }

    const inWater = player.y > SHORE_Y;
    let speed = inWater ? 155 : 215;
    if (inWater && player.tool === "boat") speed = 255;
    if (player.carrying) speed *= 0.85;

    // Rip current push
    let pushY = 0;
    for (const rip of RIPS) {
      if (player.x >= rip.x && player.x <= rip.x + rip.w && player.y >= rip.y && player.y <= rip.y + rip.h) {
        pushY = player.tool === "boat" ? rip.pushY * 0.2 : rip.pushY;
      }
    }

    // Reef slow-down if not carrying rope
    for (const reef of REEFS) {
      if (Math.hypot(player.x - reef.x, player.y - reef.y) < reef.r + 10) {
        if (player.tool !== "rope") speed *= 0.55;
      }
    }

    player.x = Math.max(22, Math.min(W - 22, player.x + dx * speed * dt));
    player.y = Math.max(28, Math.min(H - 22, player.y + (dy * speed + pushY) * dt));

    // Auto pickup tool when touching beach gear
    tryPickupTool(false);

    // Check rescue pickup
    if (!player.carrying) {
      for (let i = victims.length - 1; i >= 0; i--) {
        const v = victims[i];
        const dist = Math.hypot(player.x - v.x, player.y - v.y);
        const reach = player.tool === "rope" && v.req === "rope" ? 68 : 30;
        if (dist <= reach) {
          const canSave =
            (v.req === "tube" && (player.tool === "tube" || player.tool === "boat")) ||
            (v.req === "rope" && player.tool === "rope") ||
            (v.req === "boat" && player.tool === "boat");
          if (canSave) {
            player.carrying = v;
            victims.splice(i, 1);
            addToast(`✅ 구조 확보! 감시탑으로 복귀하세요!`, v.x, v.y - 24, "#4ade80");
            beep(820, 0.12, "triangle", 0.08);
            break;
          } else if (dist < 32 && Math.random() < 0.08) {
            const need = TOOLS[v.req];
            addToast(`${need.icon} ${need.name}가 필요해요!`, v.x, v.y - 26, "#fca5a5");
            beep(260, 0.07, "square", 0.04);
          }
        }
      }
    }

    // Check delivery to Safe Zone (Lifeguard Tower)
    if (player.carrying && Math.hypot(player.x - SAFE_ZONE.x, player.y - SAFE_ZONE.y) < SAFE_ZONE.r + 18) {
      const bonus = player.carrying.req === "boat" ? 200 : player.carrying.req === "rope" ? 160 : 120;
      score += bonus;
      rescued += 1;
      timeLeft = Math.min(99, timeLeft + 5);
      addToast(`🎉 구조 성공! +${bonus}점 (+5초)`, SAFE_ZONE.x, SAFE_ZONE.y + 38, "#4ade80");
      player.carrying = null;
      beep(660, 0.09, "sine", 0.08);
      setTimeout(() => beep(990, 0.14, "sine", 0.08), 80);
      updateHud();
    }

    // Update victims timers
    for (let i = victims.length - 1; i >= 0; i--) {
      const v = victims[i];
      v.hp -= dt;
      if (v.hp <= 0) {
        victims.splice(i, 1);
        lives -= 1;
        addToast("💔 조난자를 놓쳤습니다!", v.x, v.y - 20, "#f87171");
        beep(190, 0.25, "sawtooth", 0.09);
        updateHud();
        if (lives <= 0) {
          endGame(false);
          return;
        }
      }
    }

    // Spawn new victims periodically
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawnVictim();
      spawnTimer = Math.max(4.0, 7.2 - rescued * 0.22);
    }

    // Update floating toasts
    for (let i = toasts.length - 1; i >= 0; i--) {
      toasts[i].y -= 24 * dt;
      toasts[i].life -= dt;
      if (toasts[i].life <= 0) toasts.splice(i, 1);
    }

    updateHud();
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);

    // 1. Beach sand
    const sandGrad = ctx.createLinearGradient(0, 0, 0, SHORE_Y);
    sandGrad.addColorStop(0, "#e9c46a");
    sandGrad.addColorStop(1, "#f4d58d");
    ctx.fillStyle = sandGrad;
    ctx.fillRect(0, 0, W, SHORE_Y);

    // 2. Ocean gradient
    const seaGrad = ctx.createLinearGradient(0, SHORE_Y, 0, H);
    seaGrad.addColorStop(0, "#2ec4b6");
    seaGrad.addColorStop(0.45, "#0077b6");
    seaGrad.addColorStop(1, "#03045e");
    ctx.fillStyle = seaGrad;
    ctx.fillRect(0, SHORE_Y, W, H - SHORE_Y);

    // Animated shoreline wave foam
    ctx.strokeStyle = "rgba(255,255,255,0.75)";
    ctx.lineWidth = 6;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 20) {
      const wy = SHORE_Y + Math.sin(x * 0.03 + elapsed * 3.2) * 5;
      if (x === 0) ctx.moveTo(x, wy); else ctx.lineTo(x, wy);
    }
    ctx.stroke();

    // 3. Rip currents
    for (const rip of RIPS) {
      ctx.fillStyle = "rgba(56, 189, 248, 0.16)";
      ctx.fillRect(rip.x, rip.y, rip.w, rip.h);
      ctx.strokeStyle = "rgba(186, 230, 253, 0.45)";
      ctx.lineWidth = 2;
      for (let k = 0; k < 4; k++) {
        const ay = rip.y + ((elapsed * 55 + k * 70) % rip.h);
        const ax = rip.x + rip.w / 2;
        ctx.beginPath();
        ctx.moveTo(ax - 10, ay - 6);
        ctx.lineTo(ax, ay + 6);
        ctx.lineTo(ax + 10, ay - 6);
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(224, 242, 254, 0.7)";
      ctx.font = "bold 11px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("이안류", rip.x + rip.w / 2, rip.y + 16);
    }

    // 4. Reefs (rocks)
    for (const reef of REEFS) {
      ctx.fillStyle = "rgba(30, 41, 59, 0.72)";
      ctx.beginPath();
      ctx.arc(reef.x, reef.y, reef.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(248, 113, 113, 0.5)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = "#e2e8f0";
      ctx.font = "bold 11px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("🪨 암초", reef.x, reef.y + 4);
    }

    // 5. Safe Zone (Lifeguard Tower)
    ctx.fillStyle = "rgba(34, 197, 94, 0.24)";
    ctx.beginPath();
    ctx.arc(SAFE_ZONE.x, SAFE_ZONE.y, SAFE_ZONE.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#16a34a";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = "#0f172a";
    ctx.font = "bold 12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("🏠 감시탑", SAFE_ZONE.x, SAFE_ZONE.y - 4);
    ctx.font = "bold 10.5px sans-serif";
    ctx.fillText("안전 귀환", SAFE_ZONE.x, SAFE_ZONE.y + 12);

    // 6. Beach rescue tools
    for (const key of Object.keys(TOOLS)) {
      const t = TOOLS[key];
      const pulse = 22 + Math.sin(elapsed * 4) * 3;
      ctx.fillStyle = "rgba(15, 23, 42, 0.75)";
      ctx.beginPath();
      ctx.arc(t.x, t.y, pulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = player.tool === t.id ? "#fde047" : t.color;
      ctx.lineWidth = player.tool === t.id ? 3.5 : 2;
      ctx.stroke();
      ctx.font = "20px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(t.icon, t.x, t.y + 7);
      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 11px sans-serif";
      ctx.fillText(t.name, t.x, t.y + 34);
    }

    // 7. Victims
    for (const v of victims) {
      const bob = Math.sin(elapsed * 5 + v.phase) * 3;
      // Ripple ring
      ctx.strokeStyle = "rgba(255,255,255,0.45)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(v.x, v.y + bob, 18 + ((elapsed * 16 + v.phase * 10) % 12), 0, Math.PI * 2);
      ctx.stroke();

      // Victim body
      ctx.fillStyle = "#f97316";
      ctx.beginPath();
      ctx.arc(v.x, v.y + bob, v.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.stroke();

      // Required tool icon badge
      const need = TOOLS[v.req];
      ctx.font = "15px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("🙋", v.x, v.y + bob + 5);

      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.fillRect(v.x - 36, v.y + bob - 38, 72, 20);
      ctx.fillStyle = "#fef08a";
      ctx.font = "bold 11px sans-serif";
      ctx.fillText(`${need.icon} 필요`, v.x, v.y + bob - 24);

      // HP / Time bar
      const ratio = Math.max(0, v.hp / v.maxHp);
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(v.x - 22, v.y + bob + 18, 44, 6);
      ctx.fillStyle = ratio > 0.5 ? "#22c55e" : ratio > 0.25 ? "#f59e0b" : "#ef4444";
      ctx.fillRect(v.x - 22, v.y + bob + 18, 44 * ratio, 6);
    }

    // 8. Player (Lifeguard)
    ctx.save();
    if (player.tool === "boat" && player.y > SHORE_Y) {
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.ellipse(player.x, player.y + 4, 24, 13, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.fillStyle = "#ef4444";
    ctx.beginPath();
    ctx.arc(player.x, player.y, player.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.font = "17px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("🏊", player.x, player.y + 6);

    if (player.tool) {
      ctx.font = "15px sans-serif";
      ctx.fillText(TOOLS[player.tool].icon, player.x + 18 * player.facing, player.y - 10);
    }
    if (player.carrying) {
      ctx.fillStyle = "#22c55e";
      ctx.beginPath();
      ctx.arc(player.x - 16 * player.facing, player.y - 8, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = "12px sans-serif";
      ctx.fillText("🙋", player.x - 16 * player.facing, player.y - 4);
    }
    ctx.restore();

    // 9. Floating toasts
    ctx.textAlign = "center";
    for (const t of toasts) {
      ctx.globalAlpha = Math.min(1, t.life);
      ctx.font = "bold 13px sans-serif";
      ctx.fillStyle = "#0f172a";
      ctx.fillText(t.text, t.x + 1, t.y + 1);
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

  // Controls
  window.addEventListener("keydown", (e) => {
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) {
      e.preventDefault();
    }
    keys[e.code] = true;
    if (e.code === "Space" && running) tryPickupTool(true);
  });
  window.addEventListener("keyup", (e) => {
    keys[e.code] = false;
  });

  $("startBtn").addEventListener("click", resetGame);
  $("restartBtn").addEventListener("click", resetGame);
  $("muteBtn").addEventListener("click", () => {
    muted = !muted;
    $("muteBtn").textContent = muted ? "🔇 소리 OFF" : "🔊 소리 ON";
  });

  updateHud();
  lastTime = performance.now();
  requestAnimationFrame(loop);
})();
