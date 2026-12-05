// =====================================================================
//  동영상 강의 시스템 - MongoDB 초기화 스크립트
//  (물리 스키마: RealTimeVideoSite.xlsx / 논리 스키마: ER 다이어그램 기준)
//
//  - 데이터 볼륨이 비어 있을 때 최초 1회만 자동 실행됨
//  - 컬렉션 생성 + $jsonSchema 검증 규칙 + 인덱스 + 앱 전용 계정 생성
//
//  [임베딩(embedded)으로 처리한 것 - 별도 컬렉션 없음]
//    lecture_sections → lectures.sections[]
//    reply            → questions.replies[]
//    reviews          → enrollments.review   (수강 1건당 수강평 1개)
//
//  [숫자 타입 참고]
//    Node 드라이버는 정수를 int32, 소수/큰 수를 double 로 저장하므로
//    시간(초)·파일크기처럼 소수/큰 값이 들어올 수 있는 필드는 "number"
//    (int/long/double 모두 허용)로 검증한다.
// =====================================================================

const DB_NAME = process.env.MONGO_INITDB_DATABASE || 'video_lecture';
const APP_USER = process.env.MONGO_APP_USER || 'app';
const APP_PASSWORD = process.env.MONGO_APP_PASSWORD || 'apppass';

db = db.getSiblingDB(DB_NAME);

// ---------- 공통 타입 ----------
const oid = { bsonType: 'objectId' };
const oidOrNull = { bsonType: ['objectId', 'null'] };
const str = { bsonType: 'string' };
const strOrNull = { bsonType: ['string', 'null'] };
const date = { bsonType: 'date' };
const dateOrNull = { bsonType: ['date', 'null'] };
const int = { bsonType: 'int' };
const num = { bsonType: 'number' };
const numOrNull = { bsonType: ['number', 'null'] };
const bool = { bsonType: 'bool' };

function createWithSchema(name, required, properties) {
  const validator = { $jsonSchema: { bsonType: 'object', required, properties } };
  if (db.getCollectionNames().includes(name)) {
    db.runCommand({ collMod: name, validator, validationLevel: 'strict', validationAction: 'error' });
  } else {
    db.createCollection(name, { validator, validationLevel: 'strict', validationAction: 'error' });
  }
  print(`[init] collection ready: ${name}`);
}

// =====================================================================
// users : 사용자 (관리자/수강자)
// =====================================================================
createWithSchema(
  'users',
  ['loginId', 'passwordHash', 'name', 'nickname', 'role', 'createdAt'],
  {
    _id: oid,
    loginId: { bsonType: 'string', minLength: 1, description: '로그인ID(unique)' },
    passwordHash: { bsonType: 'string', description: '비밀번호(bcrypt)' },
    name: str,
    nickname: str,
    phoneNum: strOrNull,
    role: { enum: ['ADMIN', 'STUDENT'], description: '권한(ADMIN|STUDENT)' },
    createdAt: date,
    updatedAt: dateOrNull,
  }
);
db.users.createIndex({ loginId: 1 }, { unique: true, name: 'uq_loginId' });
db.users.createIndex({ role: 1 }, { name: 'idx_role' });

// =====================================================================
// images : 썸네일 / 팝업 이미지
// =====================================================================
createWithSchema(
  'images',
  ['key', 'mimeType', 'sizeBytes', 'purpose', 'isActive', 'uploadedBy', 'createdAt'],
  {
    _id: oid,
    key: { bsonType: 'string', description: '저장경로(Nginx)' },
    originalName: strOrNull,
    mimeType: str,
    sizeBytes: num,
    purpose: { enum: ['POPUP', 'THUMBNAIL'], description: '용도(POPUP|THUMBNAIL)' },
    isActive: { bsonType: 'bool', description: '팝업 활성 여부(true는 1개만)' },
    uploadedBy: oid,
    createdAt: date,
  }
);
// "한 번에 하나의 팝업만" → isActive:true 인 문서는 DB 차원에서 1개만 허용
db.images.createIndex(
  { isActive: 1 },
  { unique: true, partialFilterExpression: { isActive: true }, name: 'uq_single_active_popup' }
);
db.images.createIndex({ purpose: 1, createdAt: -1 }, { name: 'idx_purpose_createdAt' });

// =====================================================================
// lectures : 강의 (섹션은 임베딩)
// =====================================================================
createWithSchema(
  'lectures',
  ['adminId', 'title', 'instructorName', 'createdAt'],
  {
    _id: oid,
    thumbnailImageId: { bsonType: ['objectId', 'null'], description: '썸네일 이미지ID → images._id (없으면 null)' },
    adminId: { bsonType: 'objectId', description: '강의자(관리자)ID → users._id' },
    title: str,
    description: strOrNull,
    instructorName: { bsonType: 'string', description: '강의자명(비정규화, 검색용)' },
    sections: {
      bsonType: ['array', 'null'],
      description: '섹션목록(embedded lecture_sections), 섹션 등록 전에는 null 가능',
      items: {
        // 섹션 안의 필드는 모두 필수 + null 불가
        bsonType: 'object',
        required: ['_id', 'lectureId', 'order', 'title'],
        properties: {
          _id: oid,
          lectureId: oid,
          order: int,
          title: str,
        },
      },
    },
    avgScore: { bsonType: ['number', 'null'], minimum: 0, maximum: 5, description: '평균평점(비정규화), 수강평이 없으면 null' },
    createdAt: date,
    updatedAt: dateOrNull,
  }
);
db.lectures.createIndex({ createdAt: -1 }, { name: 'idx_latest' });          // 최신순
db.lectures.createIndex({ avgScore: -1, createdAt: -1 }, { name: 'idx_score' }); // 평점순
db.lectures.createIndex({ adminId: 1 }, { name: 'idx_adminId' });
db.lectures.createIndex({ instructorName: 1 }, { name: 'idx_instructorName' });
// 강의 제목/강의자명 검색. (한글은 형태소 분석이 안 되므로 부분검색은 $regex 권장)
db.lectures.createIndex(
  { title: 'text', instructorName: 'text' },
  { name: 'txt_title_instructor', default_language: 'none' }
);

// =====================================================================
// videos : 섹션의 동영상 항목
// =====================================================================
createWithSchema(
  'videos',
  ['lectureId', 'sectionId', 'title', 'order', 'fileName', 'originalKey', 'sizeBytes', 'uploadStatus', 'uploadedAt'],
  {
    _id: oid,
    lectureId: oid,
    sectionId: { bsonType: 'objectId', description: 'lectures.sections._id' },
    title: str,
    order: int,
    fileName: str,
    originalKey: { bsonType: 'string', description: '원본 경로' },
    hlsKey: { bsonType: ['string', 'null'], description: 'HLS 경로(index.m3u8), READY 시 기록' },
    sizeBytes: num,
    // ffmpeg 변환 시 측정되므로 변환 전에는 null. 완강 판정(watchedSec/durationSec) 등에 사용
    durationSec: { bsonType: ['number', 'null'], description: '재생시간(초)' },
    uploadStatus: { enum: ['UPLOADING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED'] },
    uploadedAt: date,
    updatedAt: dateOrNull,
  }
);
db.videos.createIndex({ lectureId: 1, sectionId: 1, order: 1 }, { name: 'idx_lecture_section_order' });
db.videos.createIndex({ uploadStatus: 1 }, { name: 'idx_uploadStatus' });

// =====================================================================
// documents : 섹션의 강의자료(zip) 항목
// =====================================================================
createWithSchema(
  'documents',
  ['lectureId', 'sectionId', 'title', 'order', 'fileName', 'originalKey', 'mimeType', 'sizeBytes', 'uploadedAt'],
  {
    _id: oid,
    lectureId: oid,
    sectionId: { bsonType: 'objectId', description: 'lectures.sections._id' },
    title: str,
    order: int,
    fileName: str,
    originalKey: { bsonType: 'string', description: '저장경로(zip)' },
    mimeType: str,
    sizeBytes: num,
    uploadedAt: date,
    updatedAt: dateOrNull,
  }
);
db.documents.createIndex({ lectureId: 1, sectionId: 1, order: 1 }, { name: 'idx_lecture_section_order' });

// =====================================================================
// enrollments : 수강 (수강평은 임베딩)
// =====================================================================
createWithSchema(
  'enrollments',
  ['userId', 'lectureId', 'completedCount', 'createdAt'],
  {
    _id: oid,
    userId: oid,
    lectureId: oid,
    completedCount: { bsonType: 'int', minimum: 0, description: '완료 영상 수' },
    createdAt: date,
    review: {
      bsonType: ['object', 'null'],
      description: '수강평(embedded reviews) - 수정 가능. 수강평을 안 썼으면 review 자체가 없거나 null',
      required: ['_id', 'score', 'content', 'createdAt'],
      properties: {
        _id: oid,
        score: { bsonType: 'int', minimum: 1, maximum: 5, description: '평점(1~5)' },
        content: str,
        createdAt: date,
        updatedAt: dateOrNull,
      },
    },
  }
);
db.enrollments.createIndex({ userId: 1, lectureId: 1 }, { unique: true, name: 'uq_user_lecture' });
db.enrollments.createIndex({ lectureId: 1, 'review.createdAt': -1 }, { name: 'idx_lecture_reviews' });

// =====================================================================
// watch_progress : 시청 기록 (이어보기)
// =====================================================================
createWithSchema(
  'watch_progress',
  ['userId', 'videoId', 'lectureId', 'positionSec', 'watchedSec', 'completed'],
  {
    _id: oid,
    userId: oid,
    videoId: oid,
    lectureId: oid,
    positionSec: { bsonType: 'number', minimum: 0, description: '마지막 위치(초)' },
    watchedSec: { bsonType: 'number', minimum: 0, description: '누적 시청(초)' },
    completed: bool,
    updatedAt: dateOrNull,
  }
);
db.watch_progress.createIndex({ userId: 1, videoId: 1 }, { unique: true, name: 'uq_user_video' });
db.watch_progress.createIndex({ userId: 1, lectureId: 1 }, { name: 'idx_user_lecture' });

// =====================================================================
// questions : Q&A 질문 (관리자 답변은 임베딩, 대댓글 없음)
// =====================================================================
createWithSchema(
  'questions',
  ['videoId', 'lectureId', 'userId', 'title', 'content', 'createdAt'],
  {
    _id: oid,
    videoId: oid,
    lectureId: oid,
    userId: { bsonType: 'objectId', description: '작성자(수강자)ID' },
    title: str,
    content: str,
    createdAt: date,
    updatedAt: dateOrNull,
    replies: {
      bsonType: ['array', 'null'],
      description: '관리자 답변(embedded reply)',
      items: {
        bsonType: 'object',
        required: ['_id', 'adminId', 'content', 'createdAt'],
        properties: {
          _id: oid,
          adminId: oid,
          content: str,
          createdAt: date,
          updatedAt: dateOrNull,
        },
      },
    },
  }
);
db.questions.createIndex({ videoId: 1, createdAt: -1 }, { name: 'idx_video_latest' });
db.questions.createIndex({ lectureId: 1 }, { name: 'idx_lectureId' });
db.questions.createIndex({ userId: 1 }, { name: 'idx_userId' });

// =====================================================================
// sessions : express-session 저장소 (connect-mongo 가 사용)
//  connect-mongo 는 session 을 문자열로 저장하므로 검증 규칙은 두지 않음
// =====================================================================
if (!db.getCollectionNames().includes('sessions')) db.createCollection('sessions');
// 이름은 기본값(expires_1) 유지: connect-mongo 가 같은 인덱스를 기본 이름으로 생성하므로
// 다른 이름을 주면 IndexOptionsConflict 로 backend 가 시작되지 않음
db.sessions.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
print('[init] collection ready: sessions');

// =====================================================================
// 앱 전용 계정 (Express 가 이 계정으로 접속)
// =====================================================================
if (!db.getUser(APP_USER)) {
  db.createUser({ user: APP_USER, pwd: APP_PASSWORD, roles: [{ role: 'readWrite', db: DB_NAME }] });
  print(`[init] app user created: ${APP_USER}@${DB_NAME}`);
}

print('[init] schema initialization complete');
