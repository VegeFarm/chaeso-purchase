# 채소팜 매입관리 v1.0

독립형 FastAPI + PostgreSQL 프로그램. 기존 채소팜 서비스/재고 구글시트에는 쓰기 작업을 하지 않습니다. 기존 ZIP의 마켓봄 HTML `input[name=statement]` JSON 형식, 정확 일치 품목환산, 원본 단위 및 배수 규칙을 참고하여 구현했습니다. Python 3.12, SQLAlchemy, psycopg.

## 처음 설치: 수동 방식 (권장)

1. GitHub에서 새 Private 저장소 `chaesofarm-purchase` 생성. ZIP을 풀어 이 README와 app 폴더, requirements.txt 등이 저장소 최상단에 오도록 올립니다. 기존 저장소를 덮어쓰지 않습니다. 실제 DB 비밀번호/매입 엑셀/전표 파일은 올리지 않습니다.
2. Render Dashboard → New → Postgres. 이름 `chaesofarm-db`, Database `chaesofarm`, Region은 기존 채소팜 서비스와 같은 곳. 유료 0.1c-256mb, 1GB로 시작. 무료 Postgres는 사용하지 마세요. 외부 연결 IP 허용 목록을 비워 내부 연결만 사용합니다. 생성 후 Connect → Internal Database URL 복사.
3. Render Dashboard → New → Web Service. GitHub 새 저장소 선택. Name `chaesofarm-purchase`, Region DB와 동일, Runtime Python, Starter, Build `pip install -r requirements.txt`, Start `uvicorn app.main:app --host 0.0.0.0 --port $PORT`, Health Check `/health`. Root Directory는 비웁니다.
4. Environment Variables: DATABASE_URL (복사한 Internal Database URL), APP_USERNAME (예: admin), APP_PASSWORD (본인이 정한 12자 이상 강력한 영문/숫자/기호 비밀번호), APP_SECRET (비밀번호와 다른 긴 임의 문자열 권장), PYTHON_VERSION (3.12.10). LOCAL_TEST는 등록하지 마세요. 배포 후 onrender.com 주소에서 로그인. 첫 시작 때 `purchase_` 접두사 테이블을 생성합니다. 이미 존재하는 다른 프로그램 테이블은 변경하지 않습니다.
5. GitHub Actions 탭의 테스트 결과와 Render 로그를 확인. 먼저 시험용 DB 또는 과거 데이터 없는 상태에서 검증. 실제 데이터 이전 전 아래 절차를 따릅니다.

`render.yaml`은 위 수동 생성 대신 Blueprint 자동 생성에 사용할 수 있습니다. 두 방식을 동시에 사용하지 마세요. 기본 region은 singapore로 지정되어 있으므로 실제 기존 지역이 다르면 두 region을 함께 수정 후 생성합니다. APP_PASSWORD만 직접 입력합니다. 현재 storage autoscaling은 비용 통제를 위해 OFF; 사용량을 확인해 Plan에서 켤 수 있습니다.

공식 안내: https://render.com/docs/deploy-fastapi / https://render.com/docs/postgresql-creating-connecting / https://render.com/docs/postgresql-backups

## 데이터 이전 (한 연도씩)

- 기존 매입 입력 중단 시점을 정하고 기존 자료 최종본을 백업. 기존 구글시트에서 파일 → 다운로드 → Microsoft Excel(.xlsx). 전체 워크북 다운로드 (원물단가표만 복사하지 않기). `매입기록`, `품목환산표`, `전표관리` 시트를 읽습니다. 다른 시트는 참고 원본으로 JSON 감사기록에 저장됩니다. 구글시트 자체 수정 없음.
- 프로그램 → 기존 데이터 이전. 최신 연도 파일 먼저, 출처에 `2026_매입단가`와 같이 고정된 이름 입력. 별도 최신 품목환산표 파일이 있으면 추가 선택. `기존명=기준명` 형식으로 후보 6개를 제공하지만 직접 확인 후 수정. 특히 서로 다른 원물을 섞지 않기. 실제 네이버 상품별매칭규칙 전체는 이 프로그램에 제공되지 않았습니다. 채소팜의 최종 변환품명을 기준으로 연결표를 확인해 주세요. 원본명 또는 수량배수는 통일하지 않습니다.
- 시험 이전 → 매입기록 건수, 품명 연결표, 날짜별/원물별 수량·금액 검증 결과, 총금액 확인. DB에 기록하지 않습니다 (Postgres 자동번호 시퀀스는 건너뛸 수 있음). 동일한 파일·출처·옵션으로 실제 이전, 확인 체크. 기존 수량에는 환산수량을 다시 곱하지 않습니다. 기존 단가를 별도 보존하고 계산 단가도 표시합니다.
- 이전 연도는 `환산표 가져오기` 체크 해제. 기존 DB와 겹치는 날짜 및 전표번호는 차단합니다. 동일 출처 동일 내용은 중복 등록하지 않고, 변경된 파일은 차단합니다. 누락 보완/과거 자료 재이전은 운영 DB에서 임의 삭제하지 말고 별도 검토가 필요합니다.
- 과거 매입기록은 일별/원물별 집계 형태이므로 개별 원본 전표와 일대일 연결을 복구하지 않습니다. 기존 전표번호는 중복 방지용으로 보존, 옛 전표의 재처리/취소는 지원하지 않습니다. 과거 미등록상품/상품명변경 등은 참고용 스냅샷만 보존합니다. 해당 원본에는 단위 열이 없으므로 단위를 추측하지 않습니다. 원물 기준단위는 확인한 것만 표시용으로 입력하세요.
- 시험 이전에서 오류가 나면 기존 자료는 그대로입니다. 실제 이전은 한 트랜잭션으로 완료되거나 전체 취소됩니다. 입력 파일에는 유효한 값이 저장되어 있어야 합니다 (수식 캐시 없는 xlsx는 계산값을 저장한 파일로 다시 다운로드).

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
