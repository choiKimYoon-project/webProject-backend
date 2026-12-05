# [윤나경] 강의보기 · 이전 시청 기록 · Q&A · 파일 관리 · 팝업 API

모든 경로는 `/api` 로 시작합니다. 세션(express-session) 쿠키로 로그인 여부를 판단합니다.
DB 는 `mongo/init/01-init-schema.js` 스키마를 그대로 사용합니다. (컬렉션 추가/변경 없음)

| 파일 | 내용 |
|---|---|
| `backend/src/routes/viewer.js` | 강의보기 커리큘럼, 이어보기(이전 시청 기록), 진도 |
| `backend/src/routes/qna.js` | Q&A 질문 목록/등록, 관리자 답변 |
| `backend/src/routes/documents.js` | 챕터 자료(ZIP) 추가/수정/교체/삭제 |
| `backend/src/routes/popups.js` | 메인 팝업 조회, 관리자 팝업 등록/교체/표시 on·off/삭제 |
| `backend/src/lib/db.js`, `lib/storage.js`, `middleware/auth.js` | 공통 헬퍼 (컬렉션 핸들, 업로드 저장소, 권한 체크) |

`server.js` 에는 라우터 4개 등록과 공통 에러 처리만 추가했습니다.

## 1. 강의보기 / 이전 시청 기록

| 메서드 | 경로 | 권한 | 설명 |
|---|---|---|---|
| GET | `/lectures/:lectureId/viewer` | 누구나 | 챕터별 항목(동영상·자료, order 순) + 내 진도 |
| GET | `/videos/:videoId/progress` | 누구나(비로그인은 0) | 이어보기 위치 `{ positionSec, resume, completed }` |
| PUT · POST | `/videos/:videoId/progress` | 로그인 | `{ positionSec, watchedDeltaSec }` 저장 (POST 는 탭을 닫을 때 sendBeacon 용) |

- 이어보기는 **해당 강의에서 가장 최근에 본 동영상 1개**에만 적용됩니다. (교수님 답변: "가장 최신 것만")
- 동영상을 **열기만 해도 시청 완료**로 처리합니다. (11.26 회의) → `watch_progress.completed=true`, `enrollments.completedCount` 갱신
- 처음 보는 강의면 `enrollments` 문서가 자동으로 생깁니다(upsert). 수강평은 건드리지 않습니다.
- 동영상 재생 주소: `uploadStatus === 'READY'` 이면 `hlsUrl`(/media/videos/<id>/index.m3u8), 아니면 `originalUrl`.

## 2. Q&A

| 메서드 | 경로 | 권한 | 설명 |
|---|---|---|---|
| GET | `/videos/:videoId/questions` | 누구나 | 최신 등록순 질문 + 작성자 이름 + 답변 |
| POST | `/videos/:videoId/questions` | 로그인 | `{ title, content }` 질문 등록 |
| GET | `/admin/lectures/:lectureId/qna` | 관리자 | 챕터 → 동영상별 질문 수(전체/대기) + 강의 요약 |
| PUT | `/admin/questions/:questionId/reply` | 관리자 | `{ content }` 답변 등록/수정 (질문당 1개, `replies[0]`) |

댓글·대댓글은 없습니다.

## 3. 파일 관리 (챕터 자료 항목)

| 메서드 | 경로 | 권한 | 설명 |
|---|---|---|---|
| GET | `/admin/lectures/:lectureId/documents` | 관리자 | 챕터 목록 + 챕터별 자료 |
| POST | `/admin/lectures/:lectureId/sections/:sectionId/documents` | 관리자 | multipart `title`, `file`(ZIP) |
| PUT | `/admin/documents/:documentId` | 관리자 | multipart `title` 및/또는 `file` (다른 파일로 교체) |
| DELETE | `/admin/documents/:documentId` | 관리자 | 항목 + 파일 삭제 |

- 한 챕터에 자료 항목 1개 (이미 있으면 409)
- ZIP 확인: 확장자 `.zip` + 파일 시작 바이트 `PK`. 최대 500MB
- 저장: `documents/<documentId>/<원본파일명>` → 다운로드는 Nginx `/media/documents/...` (attachment)
- **항목 순서(order)는 동영상과 자료가 한 챕터 안에서 같이 씁니다.** `lib/db.js` 의 `nextItemOrder(lectureId, sectionId)` 를
  동영상 업로드 쪽에서도 쓰면 커리큘럼 순서가 섞이지 않습니다.

## 4. 팝업

| 메서드 | 경로 | 권한 | 설명 |
|---|---|---|---|
| GET | `/popups/active` | 누구나 | 메인 화면용 활성 팝업 1개 (없으면 `null`) |
| GET | `/admin/popups` | 관리자 | 현재 등록된 팝업 |
| POST | `/admin/popups` | 관리자 | multipart `image` (JPG·PNG·GIF, 5MB) → 기존 팝업 교체 |
| PATCH | `/admin/popups/:id` | 관리자 | `{ isActive: boolean }` 메인 표시 on/off |
| DELETE | `/admin/popups/:id` | 관리자 | 팝업 + 파일 삭제 |

- `images` 컬렉션 `purpose: 'POPUP'`. `isActive:true` 는 DB 에서 1개만 허용되므로 켜기 전에 기존 것을 먼저 끕니다.
- 저장: `images/popups/<imageId>.<ext>`

## 에러 응답

모든 에러는 `{ "message": "..." }` 형태입니다. 400(입력 오류) · 401(로그인 필요) · 403(관리자 아님) · 404 · 409 · 413(파일 용량 초과).
