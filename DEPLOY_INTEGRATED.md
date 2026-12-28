## v2.1.5 적용 안내

기존 chaeso-purchase 저장소 루트에 압축을 풀어 올립니다. stock-app 변경 및 DB 마이그레이션은 없습니다.
오늘 재고에서 부족 탭을 누르면 단위 없는 TXT를 받을 수 있습니다. 품목 순서는 전체 사용자 공통입니다.
초기화는 검색 결과와 관계없이 선택한 열 전체에 적용됩니다. 재고와 입고를 함께 초기화하면 남은 실사분도 비웁니다. 차수 수정은 구글시트에도 전송합니다.
확정 전에 현재 작업일의 작업을 되돌릴 수 있습니다. 확정한 기록은 유지됩니다.
구글시트 전송은 최대 세 번 시도합니다. 전송 실패는 오늘 재고 경고 및 확정 제한에서 제외됩니다. 구글시트가 필요한 경우 실제 반영 여부를 확인하세요.
원물관리에서 수정할 때 기존 품목의 재고 단위와 환산은 작업일 첫 거래 전에 변경할 수 있습니다. 이전 날짜의 수량은 기존 단위로 유지합니다. 사용 중지하려면 기초재고와 당일 거래가 없어야 하며 마지막 사용 품목은 유지합니다.

# 채소팜 매입·재고관리 v2.1.0 — 통합 배포 안내

기존 매입관리 v2.0.8 + 재고관리 v1.0.4를 한 Render 웹서비스로 통합했습니다.
기존 FastAPI 아래에서 재고 Node.js 엔진을 내부 포트로 실행합니다. 외부에 노출되는
주소는 기존 매입관리 서비스 하나입니다. 매입관리 로그인은 그대로 사용하며 재고 전용 로그인은 없습니다.
기존 PostgreSQL, 지출 연동, 매입기록·전표, 재고 cf_inventory_* 테이블 및 차수 API를 유지합니다.

## 배포 전
- 기존 매입 GitHub 커밋과 독립 재고 GitHub 커밋을 기록하고 소스 백업.
- 공유 PostgreSQL 전체 백업(매입, 지출, cf_inventory_* 포함). 매입관리 JSON만으로 전체 복원 불가.
- 재고관리 기존 Render 서비스의 환경변수 중 STOCK_API_TOKEN, GOOGLE_SYNC_WEBAPP_URL,
  GOOGLE_SYNC_TOKEN을 안전하게 기록. 비밀값은 GitHub에 올리지 않기.
- 기존 매입관리 Render 자동 배포를 잠시 끄고, 작업이 적은 시간대에 배포.
- 기존 서비스가 Blueprint 관리 중이라면 실제 서비스/DB 식별자를 확인하고 기존 Blueprint를
  별도로 수정해야 합니다. 첨부 render.yaml을 신규 Blueprint로 실행하지 마세요.

## 1. 기존 매입관리 저장소에 업로드
압축을 풀어 app/, inventory/, Dockerfile, requirements.txt, .dockerignore, render.yaml 등을
기존 매입관리 GitHub 저장소 **루트**에 덮어쓰세요. ZIP 자체나 외부 폴더를 올리지 마세요.
Dockerfile, app/, inventory/가 같은 깊이에 있어야 합니다. 숨김 .dockerignore도 포함 권장.
기존 매입관리 레포를 사용하며 독립 재고 레포에는 업로드하지 않습니다.

## 2. 기존 매입관리 Render 환경변수
| 항목 | 내용 |
|---|---|
| DATABASE_URL | 기존 매입·지출 공동 PostgreSQL의 주소 그대로 |
| APP_USERNAME / APP_PASSWORD / APP_SECRET | 기존 매입관리 값 그대로 유지(기존 로그인 방식 유지) |
| STOCK_API_TOKEN | 독립 재고와 stock이 쓰던 동일한 토큰(32자 이상) |
| GOOGLE_SYNC_WEBAPP_URL | 독립 재고 서비스에 있던 Google Apps Script 주소 |
| GOOGLE_SYNC_TOKEN | 독립 재고 서비스에 있던 동일 값 |
| INVENTORY_SHEET_ENABLED | 처음에는 0. 독립 재고 중지 후 1로 설정 |
| INVENTORY_ENABLED | 1 (Docker에서 기본값 1, 기존에 0을 넣었다면 변경) |

기타 기존 매입관리 변수를 삭제하지 않습니다. NODE_VERSION은 Docker가 Node 24를 사용하므로
별도 설정할 필요가 없습니다. 새 PostgreSQL, 새 웹서비스는 만들지 않습니다.

## 3. 기존 매입관리 Render의 Runtime 전환
Settings → Build → Source → Edit에서 기존 Git 저장소/main을 선택하고 Runtime Docker를 지정.
Dockerfile Path ./Dockerfile, Root Directory는 기존 저장소 루트, Docker Command는 비워 두어
Dockerfile CMD를 사용합니다. Health Check Path /health. Save/Deploy 후 Live 확인.
기존 Python Build Command/Start Command는 Docker에서 사용하지 않습니다.
Settings UI에서 런타임 변경 옵션이 없으면 기존 서비스를 삭제하지 말고 화면을 확인하세요.

## 4. 읽기 검증 및 전환
- 기존 URL로 매입관리 접속. 기존 메뉴, 데이터, 지출 연동, 매입단가를 확인.
- 재고 관리 → 오늘 재고 / 품목별 흐름. 원물관리 아래 재고 설정에서 기존 연결·잔량·단위를 확인.
- 이미 재고를 시작했으면 기존 데이터 그대로 표시됩니다. 초기화를 하지 마세요.
- 아직 시작 전이면 기존 설정 확인 후 시작. 고수 30은 30단(단위 단, 재고단위당 수량 1, 박스당 10).
  다른 품목의 시트 잔량 단위와 stock 최종 단위를 일일이 검토하고 필요한 품목만 연결.
- 같은 이름 찾기의 자동값은 제안이며, 시트 실사 단위·stock 단위와 일치하는지 반드시 검토.
  기록 단위·구성에 따라 재고 전용 항목(박스 규격·stock 이름)이 추가로 필요합니다.
- 재고 운영 중 연결된 품목의 단위/미사용 전환은 이력 보호를 위해 잠김.
  매입 표시단위 변경은 감지 및 경고하고 저장된 재고 환산값은 유지합니다.
- 전환 중 차수 등록 및 재고 변경을 잠시 중단. 독립 재고 Render를 Suspend Service.
- 통합 매입관리에서 INVENTORY_SHEET_ENABLED=1로 변경 후 재배포.
- stock 앱의 기존 INVENTORY_API_URL만 통합 매입관리 HTTPS 기본 주소로 변경(끝에 /api 없음).
  STOCK_API_TOKEN은 동일 값, STOCK_STAFF_PASSWORD는 기존 값 유지.
  아직 stock 연동 패치를 설치하지 않은 경우 기존 stock-app-inventory-patch-v1.0.zip을
  적용한 후 환경변수를 설정하세요. 기존 Google Sheets 차수 연동도 유지합니다.
- 실제 등록을 하기 전에 백업/시험 DB에서 차수 등록, 중복 등록 방지, 되돌리기, 구글시트 반영 검증.
  운영 데이터에 임의 시험 수량을 등록하지 않기.
- 512MB 기존 인스턴스는 Python+Node 동시 실행에 메모리 부족할 수 있으므로 Metrics를 확인.
  메모리 여유가 부족하면 통합 서비스 플랜을 올리거나 직전 구성으로 복귀.

## 5. 정리
삭제 대상은 독립 재고 웹서비스 chaesofarm-inventory 및 그 GitHub 저장소
VegeFarm/chaesofarm-inventory 뿐입니다.
통합 운영이 정상임을 확인한 뒤 Render에서 Settings → Delete Service.
GitHub는 Settings → Danger Zone → Archive this repository를 우선 권장.
완전 불필요하고 백업 완료 시 Delete this repository 선택.
현재 매입관리 서비스·저장소·공유 PostgreSQL·지출 프로그램·stock-app·Google Sheets·Apps Script는 유지.
Render 워크스페이스 구독과 DB 결제를 전체 해지하지 마세요.
장애 시 기존 커밋/런타임으로 복구하고 독립 서비스 재개, stock URL 복원.
코드 롤백은 저장된 데이터를 취소하지 않습니다.

## 검증 범위
재고 Node 테스트 29건 통과. Python 문법 검사와 Jinja 템플릿 생성 확인.
실제 Render Docker/운영 PostgreSQL/Google 계정 연결 및 Python 전체 테스트는 이 작업 환경에
필요한 의존성과 운영 접근이 없어 아직 실행하지 못했습니다. 운영 적용 전 검증 절차 필수.

## v2.1.3
기존 chaeso-purchase Docker 서비스에 업로드합니다. stock-app에는 올리지 않습니다.
INVENTORY_AUTO_CLOSE는 생략하면 켜지며 0으로 설정하고 재배포하면 수동 마감만 사용합니다.
서버는 한국 시간 자정부터 1분마다 전날 작업일의 마감을 확인합니다. 재시작 시에도 확인합니다.
저장된 수량만 이월하므로 자정 전에 수정 저장하세요. 자정 이후에는 열어둔 화면을 새로고침하세요.
미처리 전표, 마감 후 변경 등은 해결 후 재확인합니다. 관리 외 매입, 원물 환산 변경, 이틀 이상 지난 작업일은 검토 후 직접 마감하세요.
이월 이력에서 자동/수동과 시각을 확인할 수 있습니다. 음수 잔량은 기존처럼 0으로 이월합니다.
