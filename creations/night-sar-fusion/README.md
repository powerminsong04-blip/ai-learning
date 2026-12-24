# NightWatch SAR — 야간·악천후 RGB·열화상 익수자 탐지 & 추적 복원 AI

야간·해무·고파고 환경에서 광학(RGB) 카메라의 한계를 극복하기 위해 **RGB·열화상(IR) 센서 융합, 기상별 모델 가중치 자동 전환, 파도 가림 추적 복원(Kalman Predictor), 센서별 신뢰도 산출**을 통합 구현한 해상 수색·구조(SAR) 프로토타입입니다.

## 실행 링크 (GitHub Pages)

- **웹 시연 주소**: https://powerminsong04-blip.github.io/ai-learning/creations/night-sar-fusion/

## 학교 GPU (`NVIDIA RTX 6000 Ada`) 기상별 실측 결과

- **야간 + 강풍/고파고**: RGB 단독 `55.8%` → **기상 적응형 RGB+IR 융합 `100.0%`** (게이트 자동 전환: `RGB 1.5% / IR 98.5%`)
- **시연 기능**: 기상 4종 전환(`주간 / 해무 / 야간 / 야간+고파고`), `🌊 파도 덮침 발생` 버튼으로 가림 중 칼만 추적 복원 및 재포착(Re-ID) 실시간 확인
