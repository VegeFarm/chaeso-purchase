# 채소팜 매입관리 v1.3

독립형 FastAPI + PostgreSQL 프로그램. 기존 채소팜 서비스/재고 구글시트에는 쓰기 작업을 하지 않습니다. 기존 ZIP의 마켓봄 HTML `input[name=statement]` JSON 형식, 정확 일치 품목환산, 원본 단위 및 배수 규칙을 참고하여 구현했습니다. Python 3.12, SQLAlchemy, psycopg.

## 처음 설치: 수동 방식 (권장)

1. GitHub에서 새 Private 저장소 `chaesofarm-purchase` 생성. ZIP을 풀어 이 README와 app 폴더, requirements.txt 등이 저장소 최상단에 오도록 올립니다. 기존 저장소를 덮어쓰지 않습니다. 실제 DB 비밀번호/매입 엑셀/전표 파일은 올리지 않습니다.
2. Render Dashboard → New → Postgres. 이름 `chaesofarm-db`, Database `chaesofarm`, Region은 기존 채소팜 서비스와 같은 곳. 유료 0.1c-256mb, 1GB로 시작. 무료 Postgres는 사용하지 마세요. 외부 연결 IP 허용 목록을 비워 내부 연결만 사용합니다. 생성 후 Connect → Internal Database URL 복사.
3. Render Dashboard → New → Web Service. GitHub 새 저장소 선택. Name `chaesofarm-purchase`, Region DB와 동일, Runtime Python, Starter, Build `pip install -r requirements.txt`, Start `uvicorn app.main:app --host 0.0.0.0 --port $PORT`, Health Check `/health`. Root Directory는 비웁니다.
4. Environment Variables: DATABASE_URL (복사한 Internal Database URL), APP_USERNAME (예: admin), APP_PASSWORD (본인이 정한 12자 이상 강력한 영문/숫자/기호 비밀번호), APP_SECRET (비밀번호와 다른 긴 임의 문자열 권장), PYTHON_VERSION (3.12.10). LOCAL_TEST는 등록하지 마세요. 배포 후 onrender.com 주소에서 로그인. 첫 시작 때 `purchase_` 접두사 테이블을 생성합니다. 이미 존재하는 다른 프로그램 테이블은 변경하지 않습니다.
5. GitHub Actions 탭의 테스트 결과와 Render 로그를 확인. 먼저 시험용 DB 또는 과거 데이터 없는 상태에서 검증. 기존 운영 DB에는 변경 없이 재배포합니다.

`render.yaml`은 위 수동 생성 대신 Blueprint 자동 생성에 사용할 수 있습니다. 두 방식을 동시에 사용하지 마세요. 기본 region은 singapore로 지정되어 있으므로 실제 기존 지역이 다르면 두 region을 함께 수정 후 생성합니다. APP_PASSWORD만 직접 입력합니다. 현재 storage autoscaling은 비용 통제를 위해 OFF; 사용량을 확인해 Plan에서 켤 수 있습니다.

공식 안내: https://render.com/docs/deploy-fastapi / https://render.com/docs/postgresql-creating-connecting / https://render.com/docs/postgresql-backups

## v1.1 업데이트

기존 매입자료 이전 기능은 삭제되었습니다. 이미 이전한 매입기록, 전표, 원물, 환산규칙, 이전 감사 이력 및 데이터베이스 테이블은 그대로 유지합니다. `/import` GET/POST 경로와 엑셀 이전 처리 코드를 제거했습니다. 새 데이터베이스에서는 원물과 품목환산표를 등록한 후 거래명세서 입력으로 시작합니다. 기존 설치에서는 환경변수와 데이터베이스를 그대로 사용하세요.

원물 검색은 이름을 타이핑하여 선택 목록을 좁힐 수 있습니다. 원물 및 환산표 목록도 검색할 수 있습니다. 금액 화면 표시는 원 단위 반올림으로 변경했으며 저장값과 API/JSON은 변경하지 않습니다. 엑셀은 숫자 값을 유지하면서 원 단위 표시 서식을 적용합니다.

## v1.2 업데이트

- 원물 선택창은 타이핑과 목록 선택을 한 칸에서 수행합니다. 가나다순 원물명만 표시하며 RM 번호는 내부 식별용으로 유지합니다. 원물관리 목록의 고유번호 열은 유지하되 검색은 이름으로만 합니다. 자바스크립트 미실행 시 일반 선택창으로 사용할 수 있습니다.
- 대시보드의 최근 매입일별 금액 표를 기간·상품별 매입 조회로 교체했습니다. 시작일/종료일과 상품을 선택해 조회하세요. 날짜를 모두 비우면 전체 기간, 같은 날짜를 입력하면 일별 조회입니다. 기본값은 한국 시간 기준 오늘입니다.
- 전체 상품 조회는 원물별 평균단가·매입량·총매입금액을 표시합니다. 단위가 다른 원물의 수량과 단가는 합산하지 않습니다. 개별 상품 조회는 기간 합계와 가중평균, 일별 집계(100일 단위 페이지)를 표시합니다. 가중평균은 총매입금액/총매입량이며 재고 이동평균과 다릅니다.
- 기존 V1.1 운영 서비스에 이 패치의 app/main.py, app/templates/index.html, app/static/search.js, tests/test_app.py, README.md를 덮어쓰면 됩니다. DB 스키마, 데이터, 인증 설정 및 API는 변경하지 않습니다. 신규 DB 생성 및 데이터 이전 불필요.
- SQLite 회귀 테스트 3개 통과 및 JS 문법 검사 통과. 실제 브라우저 탐색은 테스트 환경의 접근 제한으로 미검증이며, Render/PostgreSQL 운영 환경에 대한 직접 검증은 수행하지 않았습니다.

## v1.3 업데이트 (V1.2 설치 이후)

- 원물단가표 메뉴 및 `/prices` 화면·라우트를 제거하고 대시보드에 분석을 집중했습니다. 매입기록, 엑셀/JSON 백업, `/api/v1/daily-prices` 읽기 전용 API는 유지합니다. 대시보드의 거래명세서 등록 바로가기만 삭제했으며 좌측 메뉴는 유지됩니다.
- 대시보드 요약 및 집계표 순서: 총매입량 → 평균단가 → 총매입금액. 전체 상품 조회의 합산 단가·수량은 단위 차이로 표시하지 않습니다.
- 전체 상품 선택: 총매입금액 추이 막대그래프와 매입금액·매입량 TOP 10. 조회 기간의 합계를 기준으로 내림차순 정렬하며 동률은 가나다순으로 정렬합니다. 상품명 클릭 시 기존 날짜 범위를 유지한 채 해당 상품으로 조회합니다. 매입량 순위는 환산 후 수량 기준이며 단위 간 비교에 주의해야 합니다. 미등록 기준단위는 단위 미확인으로 표시합니다.
- 개별 상품 선택: 평균단가 선그래프(조회 기간 가중평균 점선), 매입량·매입금액 막대그래프 전환. 일별·주별(월요일 시작)·월별 선택, 마우스 오버/키보드 포커스로 값 확인. 매입 없는 날짜에 0원 단가를 넣지 않습니다. 주별·월별 평균도 총금액/총수량으로 재계산하며, 그래프는 상세 표의 페이지와 무관하게 전체 조회 기간을 사용합니다. 모든 그래프는 외부 CDN이나 새 라이브러리 없이 자체 SVG/JS로 표시됩니다.
- 기존 V1.2 운영 저장소에 이 패치의 app/main.py, app/templates/index.html, app/static/dashboard.js, tests/test_app.py, README.md를 덮어쓰세요. 기존 app/static/search.js 등 다른 파일은 그대로 유지하세요. DB 구조와 환경변수 변경 및 재이전은 필요 없습니다.
- 로컬 SQLite 자동 테스트 4개와 JS 문법 검사 통과. 브라우저 실제 조작 시험은 로컬 URL 접근 정책에 의해 차단되어 미검증입니다. Render 운영 DB 및 실제 배포는 직접 확인하지 않았습니다.

## 매일 사용

거래명세서 등록 → 마켓봄 링크 또는 HTML → 전표 미리보기 → 규칙/금액 확인 → 확인 체크 → 미처리 품목 매입 반영. 이미 반영한 전표/행은 중복 등록하지 않습니다. 미등록 원물은 원물관리에서 생성 후 품목환산표에 연결, 전표에서 미처리 품목을 다시 반영. 미사용 규칙은 원본만 보존하고 매입 집계 제외. 원본 전표 JSON은 보존합니다. 링크 리디렉션은 보안상 차단; HTML 업로드 사용. 반품·0수량·음수 금액은 확인 필요로 남기며 자동 원가 반영하지 않습니다. 재처리는 현재 규칙으로 전표의 매입 데이터만 교체합니다. 취소는 전표번호/원본을 유지하고 매입기록만 제거합니다.

원물관리에서 이름 변경: RM 번호 고정, 이전 이름을 별칭으로 보존. 원물의 매입 기준단위는 표시용. 환산규칙은 매입 전용이며 기존 주문/입고 규칙과 독립. 기간 가중평균은 총매입금액/총매입량, 실제 재고 이동평균 원가는 아님. 서로 다른 단위/환산 기준의 기록은 비교 전에 확인.

## 백업 및 향후 연동

Render 유료 DB는 지속적 시점 복구(PITR, Hobby 3일, Pro 이상 7일)를 제공합니다. 장기 백업은 DB Recovery → Create export 후 로컬/별도 안전 저장소로 정기 다운로드 (예: 매주, 변경 전). 무료 DB 사용 금지. 프로그램의 엑셀/JSON 다운로드도 활용할 수 있으나 JSON 자동 복원 기능은 없습니다. 별도 S3 백업 자동화와 복원 시험은 향후 설정 필요. Render DB 삭제 전 반드시 외부 백업.

API (현재 관리자 HTTP Basic 인증 필요): GET `/api/v1/materials`, GET `/api/v1/daily-prices?start=2026-01-01&end=2026-12-31&offset=0&limit=1000`. API는 읽기 전용. 향후 주문/재고 시스템 연결 시 별도 읽기 전용 계정 또는 인증을 도입하고, 원물번호만 공유하며 각 업무의 원본명·환산규칙은 유지. 현재 기존 프로그램을 자동 연결/변경하지 않습니다. 향후 구조 변경은 스키마 마이그레이션과 백업 검증 필요 (`create_all`은 기존 테이블 구조를 자동 변경하지 않음).

## 로컬 테스트 (선택)

PowerShell (Python 설치 필요):
```
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt pytest httpx
$env:LOCAL_TEST='1'
$env:APP_PASSWORD='local-only-test-password-123'
.\.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```
브라우저 http://127.0.0.1:8000 (admin / 설정 비밀번호). 로컬 SQLite는 운영용이 아니며 GitHub/Render에 업로드하지 않습니다. 테스트는 `python -m pytest -q`. GitHub Actions가 별도 PostgreSQL 16 테스트도 실행하도록 구성했습니다. 개발 시점에는 로컬 SQLite 기반 테스트만 실행했고 실제 PostgreSQL, 실시간 마켓봄 URL, Render 배포, 전체 운영 데이터 이전은 미검증 상태입니다.
