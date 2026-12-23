"""Train an on-device Osaka urban-canyon GPS + PDR sensor fusion network on GPU.

Solves Google Maps GPS multipath jumping, slow walking updates, and magnetic
compass drift in dense Osaka districts (Umeda, Namba, Dotonbori, Shinsaibashi).
Exports lightweight MLP weights to `osaka_model.js` so iPhone Safari can run
real-time inference 24/7 with zero backend server dependency.
"""

from __future__ import annotations

import json
import math
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn


# Real Osaka high-rise / underground canyon hotspots (lat, lon, radius_m, severity 0..1)
OSAKA_CANYON_ZONES = [
    {"name": "우메다/오사카역 빌딩·지하상가", "lat": 34.702485, "lon": 135.495951, "radius_m": 650, "severity": 0.95},
    {"name": "난바역·난바워크", "lat": 34.665900, "lon": 135.501300, "radius_m": 500, "severity": 0.92},
    {"name": "도톤보리·에비스바시", "lat": 34.668720, "lon": 135.501290, "radius_m": 380, "severity": 0.88},
    {"name": "신사이바시 스지 아케이드", "lat": 34.672500, "lon": 135.501400, "radius_m": 450, "severity": 0.90},
    {"name": "텐노지·하루카스", "lat": 34.646300, "lon": 135.513300, "radius_m": 450, "severity": 0.82},
    {"name": "혼마치 오피스 밀집지", "lat": 34.682000, "lon": 135.499500, "radius_m": 450, "severity": 0.80},
    {"name": "신세카이·츠텐카쿠 아케이드", "lat": 34.652500, "lon": 135.506300, "radius_m": 300, "severity": 0.70},
]


class OsakaGPSFilterNet(nn.Module):
    """Compact MLP predicting optimal GPS trust weight and compass trust weight.

    Inputs (8):
      0: gps_accuracy_norm   = clip(accuracy_m / 60.0, 0, 2)
      1: implied_speed_norm  = clip(implied_speed_mps / 4.0, 0, 3)
      2: jump_dist_norm      = clip(jump_dist_m / 45.0, 0, 3)
      3: canyon_score        = [0..1] Osaka building canyon density
      4: dt_norm             = clip(dt_s / 5.0, 0, 3)
      5: steps_norm          = clip(steps_since_gps / 8.0, 0, 2)
      6: heading_consistency = cos(gps_course - compass_heading) in [-1, 1]
      7: compass_acc_norm    = clip(compass_accuracy_deg / 45.0, 0, 2)

    Outputs (2, sigmoid):
      0: w_gps     in (0, 1) — weight for raw GPS vs PDR prediction
      1: w_compass in (0, 1) — weight for magnetic compass vs movement course
    """

    def __init__(self, in_dim: int = 8, hidden1: int = 32, hidden2: int = 16, out_dim: int = 2):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, hidden1),
            nn.ReLU(),
            nn.Linear(hidden1, hidden2),
            nn.ReLU(),
            nn.Linear(hidden2, out_dim),
            nn.Sigmoid(),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x)


def generate_osaka_urban_dataset(n_samples: int = 40000, seed: int = 42):
    """Synthesize realistic Osaka pedestrian GPS + PDR + compass training samples."""
    rng = np.random.default_rng(seed)

    # True walking step interval & speed
    dt = rng.uniform(0.5, 6.0, size=n_samples)
    true_speed = rng.choice([0.0, 0.9, 1.25, 1.5], size=n_samples, p=[0.18, 0.25, 0.42, 0.15])
    true_move = true_speed * dt
    steps = np.round(true_move / 0.68).astype(np.float32)

    # Urban canyon severity (Osaka mix: open parks ~0.15 to Umeda/Namba ~0.95)
    canyon = rng.beta(1.8, 1.4, size=n_samples).astype(np.float32)

    # PDR prediction error grows gently with steps & drift (1.2m base + 0.18m/step)
    pdr_sigma = 1.2 + 0.18 * steps + 0.35 * np.sqrt(dt)
    pdr_err_x = rng.normal(0.0, pdr_sigma)
    pdr_err_y = rng.normal(0.0, pdr_sigma)

    # Raw GPS error in Osaka: normal base noise + heavy multipath spike probability in canyons
    base_gps_acc = 4.0 + 26.0 * (canyon ** 1.6) + rng.exponential(5.0, size=n_samples)
    multipath_prob = 0.05 + 0.45 * (canyon ** 1.5)
    is_multipath = rng.random(n_samples) < multipath_prob
    spike_mag = np.where(is_multipath, rng.uniform(18.0, 95.0, size=n_samples), 0.0)
    spike_angle = rng.uniform(0, 2 * math.pi, size=n_samples)

    gps_err_x = rng.normal(0.0, base_gps_acc * 0.55) + spike_mag * np.cos(spike_angle)
    gps_err_y = rng.normal(0.0, base_gps_acc * 0.55) + spike_mag * np.sin(spike_angle)

    # Reported accuracy sometimes underestimates multipath spikes!
    reported_acc = np.clip(
        base_gps_acc * rng.uniform(0.75, 1.35, size=n_samples) + np.where(is_multipath, rng.uniform(0, 22, size=n_samples), 0),
        3.0,
        150.0,
    )

    # Observed jump between PDR prediction and raw GPS
    jump_dx = gps_err_x - pdr_err_x
    jump_dy = gps_err_y - pdr_err_y
    jump_dist = np.hypot(jump_dx, jump_dy)
    implied_speed = jump_dist / np.maximum(dt, 0.4)

    # Compass accuracy & magnetic interference (stronger in Osaka stations/canyons)
    mag_interf = rng.random(n_samples) < (0.08 + 0.38 * canyon)
    compass_err_deg = np.abs(rng.normal(0, 8.0, size=n_samples)) + np.where(
        mag_interf, rng.uniform(25.0, 110.0, size=n_samples), 0.0
    )
    reported_compass_acc = np.clip(
        compass_err_deg * rng.uniform(0.65, 1.25, size=n_samples), 3.0, 120.0
    )

    # Heading consistency between GPS movement vector and magnetic compass
    gps_course_err_rad = np.where(
        true_move > 3.5,
        rng.normal(0, 0.25 + 0.5 * is_multipath.astype(np.float32)),
        rng.uniform(-math.pi, math.pi, size=n_samples),
    )
    compass_err_rad = np.deg2rad(compass_err_deg) * rng.choice([-1.0, 1.0], size=n_samples)
    heading_consistency = np.cos(gps_course_err_rad - compass_err_rad)

    # Analytical Bayes-optimal fusion targets:
    # Optimal scalar weight w minimizing E[|| (1-w)*pdr_err + w*gps_err ||^2]
    pdr_var = pdr_err_x ** 2 + pdr_err_y ** 2 + 1.0
    gps_var = gps_err_x ** 2 + gps_err_y ** 2 + 1.0
    w_gps_opt = pdr_var / (pdr_var + gps_var)
    # Clamp slightly so position never permanently diverges from GPS when GPS is clean
    w_gps_opt = np.clip(w_gps_opt, 0.02, 0.96).astype(np.float32)

    # Optimal compass trust vs GPS movement heading
    # When walking slowly/standing still, trust compass more; when walking fast & compass noisy, blend course
    course_var = np.where(true_move > 4.0, (12.0 + 60.0 * is_multipath) ** 2, 180.0 ** 2)
    compass_var = (compass_err_deg + 4.0) ** 2
    w_compass_opt = np.clip(course_var / (course_var + compass_var), 0.15, 0.98).astype(np.float32)

    X = np.stack(
        [
            np.clip(reported_acc / 60.0, 0.0, 2.5),
            np.clip(implied_speed / 4.0, 0.0, 3.0),
            np.clip(jump_dist / 45.0, 0.0, 3.0),
            canyon,
            np.clip(dt / 5.0, 0.0, 3.0),
            np.clip(steps / 8.0, 0.0, 2.5),
            heading_consistency,
            np.clip(reported_compass_acc / 45.0, 0.0, 2.5),
        ],
        axis=1,
    ).astype(np.float32)

    Y = np.stack([w_gps_opt, w_compass_opt], axis=1).astype(np.float32)
    aux = {
        "pdr_err_x": pdr_err_x.astype(np.float32),
        "pdr_err_y": pdr_err_y.astype(np.float32),
        "gps_err_x": gps_err_x.astype(np.float32),
        "gps_err_y": gps_err_y.astype(np.float32),
        "canyon": canyon,
    }
    return X, Y, aux


def export_model_js(
    model: OsakaGPSFilterNet,
    out_path: Path,
    meta: dict,
):
    """Export trained PyTorch weights and fast browser inference code to JS."""
    state = model.cpu().state_dict()
    layers = []
    for idx in (0, 2, 4):
        w = state[f"net.{idx}.weight"].numpy().round(5).tolist()
        b = state[f"net.{idx}.bias"].numpy().round(5).tolist()
        layers.append({"w": w, "b": b})

    payload = {
        "meta": meta,
        "canyonZones": OSAKA_CANYON_ZONES,
        "layers": layers,
    }

    js_code = f"""// Auto-generated by train_osaka_gps_model.py on {meta['device']}
// On-device Neural GPS + PDR + Compass Fusion Model for Osaka Urban Canyons
window.OSAKA_AI_MODEL = {json.dumps(payload, ensure_ascii=False, separators=(",", ":"))};

window.OsakaGPSAI = (function () {{
  const cfg = window.OSAKA_AI_MODEL;

  function haversineMeters(lat1, lon1, lat2, lon2) {{
    const R = 6371000;
    const toRad = Math.PI / 180;
    const dLat = (lat2 - lat1) * toRad;
    const dLon = (lon2 - lon1) * toRad;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }}

  function getCanyonScore(lat, lon) {{
    let score = 0.15;
    let zoneName = "일반 오사카 시가지";
    for (const z of cfg.canyonZones) {{
      const d = haversineMeters(lat, lon, z.lat, z.lon);
      if (d < z.radius_m * 1.4) {{
        const s = z.severity * Math.exp(-0.5 * (d / (z.radius_m * 0.7)) ** 2);
        if (s > score) {{
          score = s;
          zoneName = z.name;
        }}
      }}
    }}
    return {{ score: Math.min(1, Math.max(0.1, score)), zoneName }};
  }}

  function linear(x, w, b, activation) {{
    const out = new Array(b.length);
    for (let i = 0; i < b.length; i++) {{
      let sum = b[i];
      const wi = w[i];
      for (let j = 0; j < x.length; j++) sum += wi[j] * x[j];
      if (activation === "relu") out[i] = sum > 0 ? sum : 0;
      else if (activation === "sigmoid") out[i] = 1 / (1 + Math.exp(-sum));
      else out[i] = sum;
    }}
    return out;
  }}

  function predictWeights(features) {{
    const [l0, l1, l2] = cfg.layers;
    const h1 = linear(features, l0.w, l0.b, "relu");
    const h2 = linear(h1, l1.w, l1.b, "relu");
    const out = linear(h2, l2.w, l2.b, "sigmoid");
    return {{
      gpsWeight: out[0],
      compassWeight: out[1],
    }};
  }}

  return {{
    meta: cfg.meta,
    canyonZones: cfg.canyonZones,
    haversineMeters,
    getCanyonScore,
    predictWeights,
  }};
}})();
"""
    out_path.write_text(js_code, encoding="utf-8")


def main():
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    device_name = torch.cuda.get_device_name(0) if device.type == "cuda" else "CPU"
    print(f"[OsakaGPSFilterNet] Device: {device_name} ({device})")

    X, Y, aux = generate_osaka_urban_dataset(n_samples=48000, seed=2026)
    split = 40000
    X_train = torch.tensor(X[:split], device=device)
    Y_train = torch.tensor(Y[:split], device=device)
    X_val = torch.tensor(X[split:], device=device)
    Y_val = torch.tensor(Y[split:], device=device)

    pdr_vx = torch.tensor(aux["pdr_err_x"][split:], device=device)
    pdr_vy = torch.tensor(aux["pdr_err_y"][split:], device=device)
    gps_vx = torch.tensor(aux["gps_err_x"][split:], device=device)
    gps_vy = torch.tensor(aux["gps_err_y"][split:], device=device)
    canyon_val = aux["canyon"][split:]

    model = OsakaGPSFilterNet().to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=3e-3, weight_decay=1e-4)
    criterion = nn.MSELoss()

    batch_size = 512
    epochs = 60
    t0 = time.perf_counter()

    for epoch in range(epochs):
        model.train()
        perm = torch.randperm(split, device=device)
        for i in range(0, split, batch_size):
            idx = perm[i : i + batch_size]
            pred = model(X_train[idx])
            loss = criterion(pred, Y_train[idx])
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()

    if device.type == "cuda":
        torch.cuda.synchronize()
    train_sec = time.perf_counter() - t0

    model.eval()
    with torch.no_grad():
        val_pred = model(X_val)
        val_mse = criterion(val_pred, Y_val).item()
        w_gps = val_pred[:, 0]
        fused_x = (1.0 - w_gps) * pdr_vx + w_gps * gps_vx
        fused_y = (1.0 - w_gps) * pdr_vy + w_gps * gps_vy

        raw_err = torch.hypot(gps_vx, gps_vy).cpu().numpy()
        pdr_err = torch.hypot(pdr_vx, pdr_vy).cpu().numpy()
        fused_err = torch.hypot(fused_x, fused_y).cpu().numpy()

    canyon_mask = canyon_val >= 0.70
    raw_rmse = float(np.sqrt(np.mean(raw_err ** 2)))
    fused_rmse = float(np.sqrt(np.mean(fused_err ** 2)))
    canyon_raw_rmse = float(np.sqrt(np.mean(raw_err[canyon_mask] ** 2)))
    canyon_fused_rmse = float(np.sqrt(np.mean(fused_err[canyon_mask] ** 2)))
    reduction_pct = (1.0 - canyon_fused_rmse / canyon_raw_rmse) * 100.0

    print(f"Training time ({epochs} epochs, {split} samples): {train_sec:.2f}s")
    print(f"Val MSE: {val_mse:.5f}")
    print(f"Overall RMSE   | Raw GPS: {raw_rmse:.2f}m -> AI Fused: {fused_rmse:.2f}m")
    print(f"Canyon  RMSE   | Raw GPS: {canyon_raw_rmse:.2f}m -> AI Fused: {canyon_fused_rmse:.2f}m (-{reduction_pct:.1f}%)")

    meta = {
        "modelName": "OsakaGPSFilterNet (8->32->16->2)",
        "device": device_name,
        "trainSamples": split,
        "valSamples": len(X) - split,
        "epochs": epochs,
        "trainSeconds": round(train_sec, 2),
        "rawRmseM": round(raw_rmse, 2),
        "fusedRmseM": round(fused_rmse, 2),
        "canyonRawRmseM": round(canyon_raw_rmse, 2),
        "canyonFusedRmseM": round(canyon_fused_rmse, 2),
        "canyonErrorReductionPct": round(reduction_pct, 1),
    }

    out_path = Path(__file__).resolve().parent / "osaka_model.js"
    export_model_js(model, out_path, meta)
    print(f"Exported browser model -> {out_path} ({out_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
