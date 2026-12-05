// =====================================================================
//  DB 헬퍼
//  - mongoose 연결을 그대로 쓰되, 컬렉션은 네이티브 드라이버로 다룬다.
//    (스키마 검증은 MongoDB $jsonSchema 가 담당 → mongo/init/01-init-schema.js)
// =====================================================================
const mongoose = require('mongoose');

const { ObjectId } = mongoose.mongo;

/** 컬렉션 핸들 */
const col = (name) => mongoose.connection.db.collection(name);

/** 문자열 → ObjectId (형식이 틀리면 null) */
function toId(value) {
  if (value instanceof ObjectId) return value;
  if (typeof value !== 'string' || !/^[a-fA-F0-9]{24}$/.test(value)) return null;
  return new ObjectId(value);
}

/** 받침에 맞는 조사 붙이기: josa('질문', '을', '를') → '질문을' */
function josa(word, withFinal, withoutFinal) {
  const code = word.charCodeAt(word.length - 1);
  const hasFinal = code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 !== 0;
  return word + (hasFinal ? withFinal : withoutFinal);
}

/** 라우트 파라미터용: 형식이 틀리면 404 */
function idParam(value, label = '대상') {
  const id = toId(value);
  if (!id) throw new HttpError(404, `${josa(label, '을', '를')} 찾을 수 없습니다.`);
  return id;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** async 라우트 핸들러의 에러를 next() 로 넘김 */
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/**
 * 섹션 안에서 다음 항목 순서.
 * 동영상과 자료는 한 섹션 안에서 같이 정렬되므로 두 컬렉션의 order 최댓값 + 1 을 사용한다.
 * (동영상 업로드 쪽도 같은 규칙을 쓰면 커리큘럼 순서가 섞이지 않음)
 */
async function nextItemOrder(lectureId, sectionId) {
  const filter = { lectureId, sectionId };
  const opts = { sort: { order: -1 }, projection: { order: 1 } };
  const [v, d] = await Promise.all([col('videos').findOne(filter, opts), col('documents').findOne(filter, opts)]);
  return Math.max(v?.order ?? 0, d?.order ?? 0) + 1;
}

module.exports = { ObjectId, col, toId, idParam, josa, HttpError, ah, nextItemOrder };
