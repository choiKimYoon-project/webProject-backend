// =====================================================================
//  테스트용 초기 계정 (개발/시연용)
//    관리자: admin   / admin1234
//    수강자: student / student1234
//  passwordHash 는 bcrypt(cost 10) 해시 → bcrypt / bcryptjs 의 compare 로 검증 가능
//  ※ 필요 없으면 이 파일을 삭제하고 이미지를 다시 빌드하면 됨
// =====================================================================

const DB_NAME = process.env.MONGO_INITDB_DATABASE || 'video_lecture';
db = db.getSiblingDB(DB_NAME);

const now = new Date();

db.users.insertMany([
  {
    loginId: 'admin',
    passwordHash: '$2b$10$.ImR17rWMD0zDY0WeGynqOvECiFs7/FJGWvxEo7Vfbn9EYz1hxfwy',
    name: '관리자',
    nickname: 'admin',
    phoneNum: null,
    role: 'ADMIN',
    createdAt: now,
    updatedAt: null,
  },
  {
    loginId: 'student',
    passwordHash: '$2b$10$YFmGsE3vt0U68hU3vVlayekLX4IdcTATDRU3S71edDj/NNFqeMiVK',
    name: '수강생',
    nickname: 'student',
    phoneNum: null,
    role: 'STUDENT',
    createdAt: now,
    updatedAt: null,
  },
]);

print('[seed] test users inserted (admin / student)');
