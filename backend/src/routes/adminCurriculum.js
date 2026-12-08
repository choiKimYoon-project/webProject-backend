// [김성주] TASK 3 - 관리자 강의 상세 및 챕터 관리
// 영상 업로드/수정/삭제와 자료 관리는 각 담당자 라우터에서 처리한다.
const express = require('express');
const { col, idParam, HttpError, ah, ObjectId } = require('../lib/db');
const { mediaUrl } = require('../lib/storage');
const { requireAdmin } = require('../middleware/auth');
const router = express.Router();
const base = '/admin/lectures/:lectureId';

async function findLecture(req) {
  const lectureId = idParam(req.params.lectureId, '강의');
  const lecture = await col('lectures').findOne({ _id: lectureId });
  if (!lecture) throw new HttpError(404, '강의를 찾을 수 없습니다.');
  return lecture;
}

function sectionTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > 100) throw new HttpError(400, '챕터 제목을 1~100자로 입력해 주세요.');
  return title;
}

function findSection(req, lecture) {
  const id = idParam(req.params.sectionId, '챕터');
  const section = (lecture.sections || []).find(s => String(s._id) === String(id));
  if (!section) throw new HttpError(404, '챕터를 찾을 수 없습니다.');
  return section;
}

// 동시에 다른 관리자가 챕터를 변경했으면 덮어쓰지 않고 재조회하도록 안내한다.
async function saveSections(lecture, sections) {
  const result = await col('lectures').updateOne(
    { _id: lecture._id, sections: lecture.sections ?? null },
    { $set: { sections, updatedAt: new Date() } }
  );
  if (!result.matchedCount) throw new HttpError(409, '챕터가 변경되었습니다. 새로고침 후 다시 시도해 주세요.');
}

router.get(`${base}/curriculum`, requireAdmin, ah(async (req, res) => {
  const lecture = await findLecture(req);
  const lectureId = lecture._id;
  const [thumbnail, studentCount, reviewCount, qnaCount, videos, documents] = await Promise.all([
    lecture.thumbnailImageId ? col('images').findOne({ _id: lecture.thumbnailImageId, purpose: 'THUMBNAIL' }, { projection: { key: 1 } }) : null,
    col('enrollments').countDocuments({ lectureId }),
    col('enrollments').countDocuments({ lectureId, 'review.score': { $exists: true } }),
    col('questions').countDocuments({ lectureId }),
    col('videos').find({ lectureId }).toArray(),
    col('documents').find({ lectureId }).toArray(),
  ]);
  const sections = [...(lecture.sections || [])].sort((a,b) => a.order - b.order).map(section => {
    const inSection = item => String(item.sectionId) === String(section._id);
    const items = [
      ...videos.filter(inSection).map(v => ({ type: 'video', _id: v._id, title: v.title, order: v.order, fileName: v.fileName, sizeBytes: v.sizeBytes, uploadedAt: v.uploadedAt, updatedAt: v.updatedAt ?? null, uploadStatus: v.uploadStatus, originalUrl: mediaUrl(v.originalKey), hlsUrl: v.uploadStatus === 'READY' ? mediaUrl(v.hlsKey) : null })),
      ...documents.filter(inSection).map(d => ({ type: 'document', _id: d._id, title: d.title, order: d.order, fileName: d.fileName, sizeBytes: d.sizeBytes, uploadedAt: d.uploadedAt, updatedAt: d.updatedAt ?? null, downloadUrl: mediaUrl(d.originalKey) })),
    ].sort((a,b) => a.order - b.order || (a.type === b.type ? 0 : a.type === 'video' ? -1 : 1));
    return { _id: section._id, title: section.title, order: section.order, items };
  });
  res.json({ lecture: { _id: lectureId, title: lecture.title, instructorName: lecture.instructorName, thumbnailUrl: mediaUrl(thumbnail?.key), avgScore: lecture.avgScore ?? null, studentCount, reviewCount }, qnaCount, sections });
}));

router.post(`${base}/sections`, requireAdmin, ah(async (req,res) => {
  const lecture = await findLecture(req);
  const sections = lecture.sections || [];
  const title = sectionTitle(req.body?.title);
  const order = Math.max(0, ...sections.map(s => s.order)) + 1;
  const section = { _id: new ObjectId(), lectureId: lecture._id, order, title };
  await saveSections(lecture, [...sections, section]);
  res.status(201).json({ section });
}));

router.patch(`${base}/sections/:sectionId`, requireAdmin, ah(async (req,res) => {
  const lecture = await findLecture(req);
  const current = findSection(req, lecture);
  const section = { ...current, title: sectionTitle(req.body?.title) };
  await saveSections(lecture, lecture.sections.map(s => String(s._id) === String(current._id) ? section : s));
  res.json({ section });
}));

router.delete(`${base}/sections/:sectionId`, requireAdmin, ah(async (req,res) => {
  const lecture = await findLecture(req);
  const section = findSection(req, lecture);
  // 빈 챕터만 삭제. 기존 영상/자료/진도/Q&A를 임의로 연쇄 삭제하지 않는다.
  const filter = { lectureId: lecture._id, sectionId: section._id };
  const [video, document] = await Promise.all([
    col('videos').findOne(filter, { projection: { _id: 1 } }),
    col('documents').findOne(filter, { projection: { _id: 1 } }),
  ]);
  if (video || document) throw new HttpError(409, '챕터 안의 동영상과 자료를 먼저 삭제해 주세요.');
  await saveSections(lecture, lecture.sections.filter(s => String(s._id) !== String(section._id)));
  res.json({ ok: true });
}));

module.exports = router;
