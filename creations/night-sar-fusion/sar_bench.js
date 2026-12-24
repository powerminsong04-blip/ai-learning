window.NIGHT_SAR_BENCH = {
  "meta": {
    "gpu": "NVIDIA RTX 6000 Ada Generation",
    "train_samples": 8000,
    "test_samples": 2000,
    "train_seconds": 12.65,
    "models": "Single-RGB CNN vs Single-IR CNN vs Weather-Gated RGB+IR Fusion CNN"
  },
  "benchmarks": [
    {
      "key": "day",
      "name": "주간 맑음",
      "rgb_acc": 100.0,
      "ir_acc": 100.0,
      "fusion_acc": 100.0,
      "gate_rgb_pct": 16.4,
      "gate_ir_pct": 83.6
    },
    {
      "key": "fog",
      "name": "짙은 해무",
      "rgb_acc": 100.0,
      "ir_acc": 100.0,
      "fusion_acc": 100.0,
      "gate_rgb_pct": 11.4,
      "gate_ir_pct": 88.6
    },
    {
      "key": "night",
      "name": "야간 암흑",
      "rgb_acc": 89.6,
      "ir_acc": 100.0,
      "fusion_acc": 100.0,
      "gate_rgb_pct": 17.2,
      "gate_ir_pct": 82.8
    },
    {
      "key": "storm",
      "name": "야간+강풍/고파고",
      "rgb_acc": 55.8,
      "ir_acc": 100.0,
      "fusion_acc": 100.0,
      "gate_rgb_pct": 1.5,
      "gate_ir_pct": 98.5
    }
  ]
};
