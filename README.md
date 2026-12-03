# 자료 전송 점검 (Node.js)

Windows에서 SQL Server 전송 상태를 조회하는 경량 대시보드입니다. 화면은 Node.js 기본 HTTP 서버로 제공하고, 조회는 SQL Server ODBC 드라이버를 통해 실행합니다. Python 버전의 기본 화면과 점검 항목을 유지합니다.

## 실행 준비

- 64-bit Windows와 Node.js 24 LTS
- 64-bit Microsoft ODBC Driver for SQL Server
- SQL Server 조회 전용 계정 또는 Windows 통합 인증
- 승인된 SQL Server 연결 서버 `INFACE` 및 WEBDB 연결 서버 설정

Node.js와 ODBC 드라이버 설치·변경은 사전 승인을 받은 뒤 진행합니다. `.env`에는 실제 서버명과 계정 정보가 들어가므로 소스 관리에 포함하지 않습니다.

## 설치 및 실행

PowerShell에서 이 폴더를 연 뒤 최초 한 번 의존성을 설치합니다. 이 프로젝트는 `npm.ps1` 실행 정책을 바꾸지 않습니다. PowerShell에서는 `.cmd` 실행 파일을 사용합니다.

```powershell
npm.cmd install
npm.cmd start
```

`npm.cmd`를 사용할 수 없는 환경에서는 다음처럼 Node를 직접 실행할 수 있습니다.

```powershell
node --env-file=.env .\server.js
```

종료할 때는 PowerShell 창에서 `Ctrl+C`를 누릅니다. 상시 실행이 필요하면 승인된 Windows 작업 스케줄러 계정과 시작 정책을 정한 뒤 구성합니다.

## 설정

`.env`는 이전 Python 설정에서 복사해 두었습니다. 값을 확인하거나 바꿀 때 이 파일을 대화나 로그에 붙여넣지 마세요. 새 컴퓨터에서는 `.env.example`을 복사해 설정합니다.

- `MSSQL_TRUSTED_CONNECTION=true`이면 현재 Windows 계정의 통합 인증을 사용합니다. 사용자명과 비밀번호는 비워 둡니다.
- SQL 인증을 사용할 경우 전용 조회 계정의 사용자명과 비밀번호를 설정합니다.
- `MSSQL_ENCRYPT=yes`와 `MSSQL_TRUST_SERVER_CERTIFICATE=no`가 기본값입니다.
- `MSSQL_QUERY_TIMEOUT_SECONDS`는 1~300초 범위에서 설정합니다.
- `DASHBOARD_HOST` 기본값은 `127.0.0.1`이며 현재 PC에서만 접속할 수 있습니다. 사내 공유는 네트워크 담당자 승인, 접근 통제, 방화벽 범위를 확인한 뒤에만 설정합니다.
- `DASHBOARD_TEST_DATE`는 화면 동작 확인용 기준일을 `YYYYMMDD` 형식으로 지정합니다. 운영 설정에는 두지 않습니다.

실제 접속에는 DB 권한도 읽기 전용이어야 합니다. 앱에는 고정된 SELECT 쿼리만 포함하며, DB 오류 상세와 접속 정보를 화면이나 로그에 기록하지 않습니다.

## 동작

- 기준일 건수 조회 버튼을 눌렀을 때만 점검을 시작합니다. 자동 새로고침은 하지 않습니다.
- 현재 DB와 WEBDB 전송건수를 비교하고, 지연·누락·미마감·응찰로그 건수를 표시합니다.
- 상세 자료는 건수가 있을 때 요청할 수 있고 10건씩 조회합니다.
- WEBDB 연결 서버가 설정되지 않은 경우 WEBDB 비교와 누락 점검을 생략합니다. WEBDB에 의존하지 않는 상세 항목은 계속 사용할 수 있습니다.
- SQL 조회는 순서대로 실행하고, 페이지 크기와 요청 시간 제한을 적용합니다. `NOLOCK`이나 쓰기 쿼리는 사용하지 않습니다.
- 앱은 Tomcat 안에서 실행되지 않습니다. Node 프로세스로 별도 실행합니다. Tomcat 경유 공개가 필요하면 운영팀의 프록시·네트워크 검토를 별도로 받아야 합니다.

## 프로젝트 구조

- `server.js`: 로컬 HTTP 서버, 설정과 요청 처리
- `checks.js`: 고정된 점검 SQL과 상세 SQL
- `db.js`: SQL Server 연결 풀과 매개변수화 조회
- `public/`: HTML, CSS, 브라우저 동작
