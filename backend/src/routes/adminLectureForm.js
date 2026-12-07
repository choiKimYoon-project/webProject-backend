// [김성주] TASK 4 - 강의 생성 및 강의 정보 수정
const express = require('express');
const { col, idParam, HttpError, ah, ObjectId } = require('../lib/db');
const storage = require('../lib/storage');
const { requireAdmin, currentUserId } = require('../middleware/auth');
const router = express.Router();
const base = '/admin/lectures';
const upload = storage.uploader({ maxBytes: 5 * 1024 * 1024 });

function field(value, label, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) throw new HttpError(400, `${label}: 1~${max}자로 입력해 주세요.`);
  return text;
}
function fields(body) {
  return { title: field(body?.title, '강의 제목', 100), instructorName: field(body?.instructorName, '강의자명', 50), description: field(body?.description, '강좌 소개', 5000) };
}
async function findLecture(req) {
  const lecture = await col('lectures').findOne({ _id: idParam(req.params.lectureId, '강의') });
  if (!lecture) throw new HttpError(404, '강의를 찾을 수 없습니다.');
  return lecture;
}
async function thumbnail(id) {
  return id ? col('images').findOne({ _id: id, purpose: 'THUMBNAIL' }) : null;
}
function serialize(lecture, image) {
  return { _id: lecture._id, title: lecture.title, instructorName: lecture.instructorName, description: lecture.description ?? '', thumbnailImageId: lecture.thumbnailImageId ?? null, thumbnailUrl: storage.mediaUrl(image?.key), thumbnailName: image?.originalName ?? null };
}
async function storeImage(req) {
  const file = req.file;
  if (!file || !file.size) throw new HttpError(400, '썸네일 이미지 파일을 선택해 주세요.');
  const head = await storage.readHead(file.path, 8);
  const png = head.equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpg = head[0] === 255 && head[1] === 216 && head[2] === 255;
  if (!png && !jpg) throw new HttpError(400, 'JPG 또는 PNG 이미지만 등록할 수 있습니다.');
  const _id = new ObjectId();
  const ext = png ? '.png' : '.jpg';
  const key = `images/thumbnails/${_id}${ext}`;
  const image = { _id, key, originalName: storage.safeFileName(storage.decodeName(file.originalname), `thumbnail${ext}`), mimeType: png ? 'image/png' : 'image/jpeg', sizeBytes: file.size, purpose: 'THUMBNAIL', isActive: false, uploadedBy: currentUserId(req), createdAt: new Date() };
  await storage.moveInto(file.path, key);
  try { await col('images').insertOne(image); }
  catch (e) { await storage.removeKey(key); throw e; }
  return image;
}
// 새 이미지가 실제로 참조되지 않을 때만 정리한다. 공유된 기존 이미지는 보존한다.
async function cleanupUnused(image) {
  if (!image || !/^images\/thumbnails\/[a-f0-9]{24}\.(png|jpg)$/.test(image.key)) return;
  try {
    if (await col('lectures').findOne({ thumbnailImageId: image._id }, { projection: { _id: 1 } })) return;
    await col('images').deleteOne({ _id: image._id, purpose: 'THUMBNAIL' });
    await storage.removeKey(image.key);
  } catch (e) { console.error('[thumbnail cleanup]', e.message); }
}

router.get(`${base}/:lectureId/edit`, requireAdmin, ah(async (req, res) => {
  const lecture = await findLecture(req);
  res.json({ lecture: serialize(lecture, await thumbnail(lecture.thumbnailImageId)) });
}));

router.post(base, requireAdmin, upload.single('image'), ah(async (req,res) => {
  let image;
  try {
    const values = fields(req.body);
    image = await storeImage(req);
    const lecture = { _id: new ObjectId(), adminId: currentUserId(req), ...values, thumbnailImageId: image._id, sections: [], avgScore: null, createdAt: new Date(), updatedAt: null };
    await col('lectures').insertOne(lecture);
    res.status(201).json({ lecture: serialize(lecture, image) });
  } catch (e) { await cleanupUnused(image); throw e; }
  finally { await storage.removeTmp(req.file); }
}));

router.put(`${base}/:lectureId`, requireAdmin, upload.single('image'), ah(async (req,res) => {
  let image;
  try {
    const lecture = await findLecture(req);
    const values = fields(req.body);
    const previous = await thumbnail(lecture.thumbnailImageId);
    if (req.file) image = await storeImage(req);
    if (!image && !previous) throw new HttpError(400, '썸네일 이미지 파일을 선택해 주세요.');
    // 챕터/평점/등록일/관리자 ID 등 다른 기능의 필드는 건드리지 않는다.
    const changes = { ...values, ...(image ? { thumbnailImageId: image._id } : {}), updatedAt: new Date() };
    const result = await col('lectures').updateOne({ _id: lecture._id, thumbnailImageId: lecture.thumbnailImageId ?? null, title: lecture.title, instructorName: lecture.instructorName, description: lecture.description ?? null }, { $set: changes });
    if (!result.matchedCount) throw new HttpError(409, '강의 정보가 변경되었습니다. 새로고침 후 다시 시도해 주세요.');
    if (image) await cleanupUnused(previous);
    res.json({ lecture: serialize({ ...lecture, ...changes }, image || previous) });
  } catch (e) { await cleanupUnused(image); throw e; }
  finally { await storage.removeTmp(req.file); }
}));
module.exports = router;
