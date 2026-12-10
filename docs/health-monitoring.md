# 앱 → DB 건강검사

2026-12-10 / 운영 적용 완료. Supabase anon 함수 실행 및 공개 GET/HEAD 200, no-store, 최소 JSON 응답을 확인했다. UptimeRobot 홈페이지/건강검사 각각5분·Up 확인. 실제 이메일 전달은 별도 검증 대상이다.

`GET /api/health`는 기존 공개 Supabase URL/anon key로 PostgREST RPC `public.studio_health()`를 호출한다. PostgreSQL이 boolean `true`를 반환할 때만 HTTP 200 `{"status":"ok"}`, 나머지는 HTTP 503 `{"status":"unavailable"}`다. `HEAD`도 동일하게 검사하지만 본문을 반환하지 않는다. 응답과 내부 fetch는 no-store이며 redirect/retry를 하지 않는다. 상태 외 환경값·오류·DB 정보는 반환하거나 기록하지 않는다. service role 및 로그인 쿠키를 사용하지 않는다.

RPC는 security invoker, 고정 search_path, 인자 없는 `select true`이며 사용자 테이블을 읽거나 쓰지 않는다. 기본 PUBLIC 실행 권한을 회수하고 실제 호출에 필요한 anon에만 실행을 허용한다. 정상 결과는 앱 → Supabase REST → PostgreSQL 연결만 입증한다. 로그인, 결제, 신청, 모든 테이블/RLS, 백업 및 전체 인프라 상태를 보증하지 않는다.

## 배포 순서 (별도 승인 후)
1. 코드·SQL 독립 QA와 대상 Supabase/Vercel 프로젝트 동일성 확인을 완료한다. 기존 환경변수 이름 `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`의 배포 설정 존재 여부만 확인한다. 원문을 문서/채팅에 복사하지 않는다.
2. 운영 DB migration 적용 승인을 받고 `supabase/migrations/20261210064124_add_studio_health.sql`만 검토·적용한다. 전체 미적용 migration을 무심코 일괄 실행하지 않는다. 이미 동명의 함수가 있으면 이 migration은 실패하므로 기존 함수를 덮어쓰지 말고 소유권을 확인한다.
3. 코드 게시/배포 승인을 받은 후 건강검사 경로를 배포한다. RPC 적용 전 배포하면 503이 정상적인 예상 결과다.
4. 공개 최종 서비스 호스트에서 GET/HEAD의 상태·최소 본문·no-store를 확인한다. 별도의 장애 주입은 운영 설정을 훼손하지 않는 검증 환경에서 수행한다.
5. 승인된 UptimeRobot 계정에 HTTPS `/api/health`를 5분 간격으로 추가하고 HTTP200 성공, 지정 이메일 장애/복구 알림을 확인한다. 홈페이지 모니터와 별도 모니터다. 무료 계정의 현재 사용량/지원 조건을 확인하며 유료 업그레이드나 공개 상태페이지는 만들지 않는다.

## 제한과 비용
검사 함수는 fetch 연결과 본문 읽기를 합쳐 3초 후 abort하며 실패 응답을 반환한다. 네트워크·호스팅의 전체 요청 시간 제한과는 다르다. middleware는 정확히 `/api/health`만 인증 갱신 전에 통과시킨다. 다른 경로의 인증 갱신 및 페이지 접근 제어는 유지한다.

공개 endpoint는 인증 없이 호출 가능하며 호출마다 함수/DB 요청이 발생한다. 5분 기준 모니터 하나당 하루 약 288회이나 재확인/외부 호출로 증가할 수 있다. 기존 플랫폼 보호/사용량을 관찰한다. 상시 감시 활성화는 코드 작성과 별개이며 배포와 모니터 생성 확인 전 완료로 기록하지 않는다.

## 복구
먼저 건강검사 모니터를 일시중지해 예상 404/503 알림을 막는다. 앱 배포를 이전 버전으로 되돌린 후 별도 DB 변경 승인 하에 `drop function public.studio_health();`로 이 함수만 제거한다. 사용자 테이블/데이터 및 다른 migration은 되돌리지 않는다. 함수만 먼저 삭제하면 남아 있는 경로는 503을 반환한다.

## 로컬 검증
`node --test tests/health-check.test.mjs`는 모의 fetch/가상 타이머만 사용한다. 실제 네트워크·환경파일·DB 접속을 하지 않고 정상, 잘못된 설정, HTTP/JSON 실패, HEAD, 3초 연결/본문 지연을 확인한다. `npm run typecheck -- --incremental false`는 타입 검사이며 운영 적용 증거가 아니다.

운영 적용 이력: Supabase가 부여한 실제 migration 버전 `20261210064124`에 파일명을 맞췄다. SQL 내용은 검수본과 동일하며 재적용하지 않는다. 최초 코드 배포 커밋은 `05d6558d4ae584bd6cc3d3da013205f6b6c847c4`다.
