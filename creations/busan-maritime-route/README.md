# 부산 해양 통신환경 확장 모델 (경로 최적화 시뮬레이터)

부산 해역(0.25° 격자, 2020-01-01 ~ 2024-12-31)의 NOAA OISST v2.1 일별 수온 자료와 가상 중계소 기반 통신 채널 모델을 결합해 **거리 최단 경로**와 **통신 고려 경로**를 비교하는 정적 웹 시뮬레이터입니다.

## 실행 링크 (GitHub Pages)

- **웹 실행 주소**: https://powerminsong04-blip.github.io/ai-learning/creations/busan-maritime-route/
- **소스 파일**: [index.html](./index.html)

> GitHub 저장소 설정(`Settings → Pages → Build and deployment → Source: Deploy from a branch / main / (root)`)이 활성화되어 있어야 위 웹 주소로 바로 열립니다.

## 파일 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 시뮬레이터 메인 화면 (GitHub Pages 진입점) |
| `style.css` | 레이아웃 및 반응형 스타일 |
| `app.js` | 가상 채널 SINR 추정, Dijkstra 경로 탐색, Canvas 지도/프로파일 렌더링 |
| `ocean_data.js` | NOAA OISST v2.1 일별 수온 격자 데이터 (`12×12`, 1,827일) |

## 주요 기능

- **관측 날짜·출발/목적지 선택**: 지도 클릭 또는 드롭다운으로 출발·도착 격자 지정
- **환경 변수 시나리오 조정**: 풍속, 유의파고, 기온, 상대습도 가정값 및 통신 기준(SINR dB)·가중치 조절
- **경로 비교 시각화**: 거리 최단 경로 vs. 통신 고려 경로의 거리, 이동 시간, 통신 가능 구간 비율, 평균/최저 SINR 프로파일 비교
- **레이어 전환**: SINR, 수온, 풍속, 유의파고, 기온, 상대습도, 표면 굴절도(N)

## 주의사항

- 통신 품질(SINR)은 900 MHz 가상 중계소 3개 기반의 미보정 시뮬레이션 모델이며 실제 통신 측정치가 아닙니다.
- 해도, 수심, 항로 규정 및 실제 통신 커버리지 검증 전에는 실제 항해용으로 사용할 수 없습니다.
