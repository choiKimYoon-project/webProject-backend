// =====================================================================
//  [윤나경] Q&A (수강자 질문 / 관리자 답변)
//
//  GET  /api/videos/:videoId/questions             동영상의 질문 목록 (최신순)
//  POST /api/videos/:videoId/questions             질문 등록 (로그인한 수강자만, 관리자는 403)
//  GET  /api/admin/lectures/:lectureId/qna         관리자: 챕터 → 동영상별 질문 수
//  PUT  /api/admin/questions/:questionId/reply     관리자: 답변 등록/수정 (질문당 1개)
//
//  댓글·대댓글은 지원하지 않는다. 답변은 questions.replies[0] 하나만 사용.
// =====================================================================
const express = require('express');
const { col, idParam, josa, HttpError, ah, ObjectId } = require('../lib/db');
const { mediaUrl } = require('../lib/storage');
const { requireLogin, requireAdmin, currentUserId } = require('../middleware/auth');

const router = express.Router();

const TITLE_MAX = 100;
const CONTENT_MAX = 2000;

function text(value, label, max) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) throw new HttpError(400, `${josa(label, '을', '를')} 입력해 주세요.`);
  if (v.length > max) throw new HttpError(400, `${josa(label, '은', '는')} ${max}자 이하로 입력해 주세요.`);
  return v;
}

/** 질문 문서 → 응답 형태 (작성자 이름 포함) */
async function serializeQuestions(questions, viewerId) {
  const userIds = [...new Set(questions.map((q) => String(q.userId)))].map((id) => new ObjectId(id));
  const users = userIds.length
    ? await col('users').find({ _id: { $in: userIds } }, { projection: { name: 1, nickname: 1 } }).toArray()
    : [];
  const nameOf = new Map(users.map((u) => [String(u._id), u.name || u.nickname]));

  return questions.map((q) => {
    const reply = q.replies?.[0] || null;
    return {
      _id: q._id,
      videoId: q.videoId,
      title: q.title,
      content: q.content,
      createdAt: q.createdAt,
      author: { _id: q.userId, name: nameOf.get(String(q.userId)) || '알 수 없음' },
      isMine: viewerId ? String(q.userId) === String(viewerId) : false,
      answered: !!reply,
      reply: reply ? { content: reply.content, createdAt: reply.createdAt, updatedAt: reply.updatedAt ?? null } : null,
    };
  });
}

// ---------------------------------------------------------------------
// 질문 목록
// ---------------------------------------------------------------------
router.get(
  '/videos/:videoId/questions',
  ah(async (req, res) => {
    const videoId = idParam(req.params.videoId, '동영상');
    const questions = await col('questions').find({ videoId }).sort({ createdAt: -1 }).toArray();
    const list = await serializeQuestions(questions, currentUserId(req));
    res.json({
      questions: list,
      counts: {
        total: list.length,
        pending: list.filter((q) => !q.answered).length,
        answered: list.filter((q) => q.answered).length,
      },
    });
  })
);

// ---------------------------------------------------------------------
// 질문 등록
// ---------------------------------------------------------------------
router.post(
  '/videos/:videoId/questions',
  requireLogin,
  ah(async (req, res) => {
    if (req.session.user.role === 'ADMIN') {
      throw new HttpError(403, '관리자는 질문을 등록할 수 없어요. 질문에 답변을 작성해 주세요.');
    }
    const videoId = idParam(req.params.videoId, '동영상');
    const title = text(req.body?.title, '질문 제목', TITLE_MAX);
    const content = text(req.body?.content, '질문 내용', CONTENT_MAX);

    const video = await col('videos').findOne({ _id: videoId }, { projection: { lectureId: 1 } });
    if (!video) throw new HttpError(404, '동영상을 찾을 수 없습니다.');

    const doc = {
      _id: new ObjectId(),
      videoId,
      lectureId: video.lectureId,
      userId: currentUserId(req),
      title,
      content,
      createdAt: new Date(),
      updatedAt: null,
      replies: [],
    };
    await col('questions').insertOne(doc);
    const [question] = await serializeQuestions([doc], doc.userId);
    res.status(201).json({ question });
  })
);

// ---------------------------------------------------------------------
// 관리자: 챕터 → 동영상별 질문 수 (좌측 트리 + 전체/대기/완료 개수)
// ---------------------------------------------------------------------
router.get(
  '/admin/lectures/:lectureId/qna',
  requireAdmin,
  ah(async (req, res) => {
    const lectureId = idParam(req.params.lectureId, '강의');
    const lecture = await col('lectures').findOne(
      { _id: lectureId },
      { projection: { title: 1, instructorName: 1, sections: 1, avgScore: 1, thumbnailImageId: 1 } }
    );
    if (!lecture) throw new HttpError(404, '강의를 찾을 수 없습니다.');

    // 상단 강의 요약(썸네일 · 수강생 수 · 평점)용
    const [thumbnail, studentCount, reviewCount] = await Promise.all([
      lecture.thumbnailImageId ? col('images').findOne({ _id: lecture.thumbnailImageId }, { projection: { key: 1 } }) : null,
      col('enrollments').countDocuments({ lectureId }),
      col('enrollments').countDocuments({ lectureId, review: { $type: 'object' } }),
    ]);

    const [videos, documents, stats] = await Promise.all([
      col('videos').find({ lectureId }, { projection: { title: 1, order: 1, sectionId: 1 } }).toArray(),
      col('documents').find({ lectureId }, { projection: { order: 1, sectionId: 1 } }).toArray(),
      col('questions')
        .aggregate([
          { $match: { lectureId } },
          {
            $group: {
              _id: '$videoId',
              total: { $sum: 1 },
              pending: { $sum: { $cond: [{ $gt: [{ $size: { $ifNull: ['$replies', []] } }, 0] }, 0, 1] } },
            },
          },
        ])
        .toArray(),
    ]);
    const statOf = new Map(stats.map((s) => [String(s._id), s]));

    // 항목 번호는 수강자 강의보기 화면과 같게: 챕터 순서 → 챕터 안 order (동영상·자료 함께)
    let number = 0;
    const sections = [...(lecture.sections || [])]
      .sort((a, b) => a.order - b.order)
      .map((s) => {
        const inSection = (x) => String(x.sectionId) === String(s._id);
        const items = [
          ...videos.filter(inSection).map((v) => ({ ...v, type: 'video' })),
          ...documents.filter(inSection).map((d) => ({ ...d, type: 'document' })),
        ].sort((a, b) => a.order - b.order || (a.type === 'video' ? -1 : 1));
        const numbered = items.map((item) => ({ ...item, number: ++number }));
        return {
          _id: s._id,
          title: s.title,
          order: s.order,
          videos: numbered
            .filter((item) => item.type === 'video')
            .map((v) => ({
              _id: v._id,
              number: v.number,
              title: v.title,
              order: v.order,
              total: statOf.get(String(v._id))?.total || 0,
              pending: statOf.get(String(v._id))?.pending || 0,
            })),
        };
      });

    const total = stats.reduce((n, s) => n + s.total, 0);
    const pending = stats.reduce((n, s) => n + s.pending, 0);
    res.json({
      lecture: {
        _id: lecture._id,
        title: lecture.title,
        instructorName: lecture.instructorName,
        thumbnailUrl: mediaUrl(thumbnail?.key),
        avgScore: lecture.avgScore ?? null,
        studentCount,
        reviewCount,
      },
      sections,
      counts: { total, pending, answered: total - pending },
    });
  })
);

// ---------------------------------------------------------------------
// 관리자: 답변 등록/수정 (질문당 1개)
// ---------------------------------------------------------------------
router.put(
  '/admin/questions/:questionId/reply',
  requireAdmin,
  ah(async (req, res) => {
    const questionId = idParam(req.params.questionId, '질문');
    const content = text(req.body?.content, '답변', CONTENT_MAX);
    const question = await col('questions').findOne({ _id: questionId });
    if (!question) throw new HttpError(404, '질문을 찾을 수 없습니다.');

    const now = new Date();
    const adminId = currentUserId(req);
    const existing = question.replies?.[0];
    const reply = existing
      ? { ...existing, adminId, content, updatedAt: now }
      : { _id: new ObjectId(), adminId, content, createdAt: now, updatedAt: null };

    await col('questions').updateOne({ _id: questionId }, { $set: { replies: [reply] } });
    const [updated] = await serializeQuestions([{ ...question, replies: [reply] }], null);
    res.json({ question: updated });
  })
);

module.exports = router;
