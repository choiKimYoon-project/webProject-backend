# 동영상 강의 시스템 - Docker 환경

> 이 레포의 Docker 구성(mongo · nginx · backend 뼈대)은 노션의 `도커 컨테이너 생성(mongo, nginx, express).zip` 을 그대로 옮긴 것입니다.
> 윤나경 담당 API(강의보기 · 이전 시청 기록 · Q&A · 파일 관리 · 팝업)는 [`docs/윤나경-API.md`](docs/윤나경-API.md) 를 보세요.

## 구성 (컨테이너 3개)

```
[브라우저] → nginx(:80) ─┬─ /api/*   → backend (Express :4000) → mongo (:27017)
                         ├─ /media/* → media 볼륨 (동영상 HLS·강의자료·이미지)
                         └─ /*       → React 정적 파일
```

| 컨테이너 | 폴더 | 역할 | 외부 포트 |
|---|---|---|---|
| `video-lecture-nginx` | `nginx/` | 진입점: 리버스 프록시, 동영상/파일 서빙, 프론트 정적 파일 | `80` |
| `video-lecture-backend` | `backend/` | Express API, express-session(세션은 MongoDB에 저장), ffmpeg 포함 | 없음 (Nginx를 통해서만 접근) |
| `video-lecture-mongo` | `mongo/` | MongoDB 8.0, 최초 실행 시 스키마 자동 생성 | `27017` (Compass용) |

- 업로드 파일은 `media` 볼륨에 저장됩니다. backend는 `/app/storage`에 **쓰고**, nginx는 `/usr/share/nginx/media`에서 **읽기 전용으로** 서빙합니다.
- DB의 `hlsKey`, `originalKey`, `images.key`에는 `videos/<videoId>/index.m3u8`처럼 **`/media/` 뒤의 상대 경로**를 저장합니다.

## 실행 방법

```powershell
Copy-Item .env.example .env      # (선택) 없으면 기본값
docker compose up -d --build
docker compose ps                # 세 컨테이너 모두 Up 이면 준비 완료
```

브라우저에서 http://localhost (80 포트가 사용 중이면 `.env`의 `HTTP_PORT=8080`).

backend 코드 수정 후: `docker compose up -d --build backend` · 로그: `docker compose logs -f backend`

> 초기화 스크립트(`mongo/init/*.js`)는 **데이터 볼륨이 비어 있을 때 최초 1회만** 실행됩니다.
> 처음 상태로 되돌리기(DB·업로드 파일 모두 삭제): `docker compose down -v` → `docker compose up -d --build`

## 접속 정보 (기본값)

| 용도 | 연결 문자열 |
|---|---|
| Express (compose 네트워크 안) | `mongodb://app:apppass@mongo:27017/video_lecture` |
| PC에서 직접 / MongoDB Compass | `mongodb://app:apppass@localhost:27017/video_lecture` |

테스트 계정(`02-seed.js`): 관리자 `admin` / `admin1234`, 수강자 `student` / `student1234`

## 컬렉션

`users`, `images`(POPUP/THUMBNAIL), `lectures`(+`sections[]`), `videos`, `documents`, `enrollments`(+`review`),
`watch_progress`, `questions`(+`replies[]`), `sessions` — 자세한 규칙은 `mongo/init/01-init-schema.js` 참고.
