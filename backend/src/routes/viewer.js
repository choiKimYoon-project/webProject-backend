// =====================================================================
//  [윤나경] 강의보기 + 이전 시청 기록(이어보기)
//
//  GET  /api/lectures/:lectureId/viewer      커리큘럼(챕터별 동영상·자료) + 내 진도
//  GET  /api/videos/:videoId/progress        이어보기 위치
//  PUT  /api/videos/:videoId/progress        시청 위치 저장 (POST 도 허용: sendBeacon 용)
//
//  규칙 (교수님 답변 / 11.26 회의)
//   - 이어보기는 "해당 강의에서 가장 최근에 본 동영상" 하나에만 적용한다.
//   - [최현준 수정] 시청 완료 = 끝까지 본 동영상 (진도율에 반영)
//       ① 재생 위치가 끝(마지막 5초 이내)에 도달했고
//       ② 실제로 재생된 누적 시간(watchedSec)이 영상 길이의 90% 이상일 때 (탐색바로 끝까지 건너뛰기 방지)
//       한 번 완료된 동영상은 다시 처음부터 봐도 완료로 유지된다.
//       (이전 규칙: 동영상을 열기만 해도 완료)
//   - 강의보기·동영상 파일은 로그인 사용자만 (화면에서 로그인으로 이동, /media 는 Nginx 가 차단). 진도·이어보기는 수강자만 저장 (관리자는 저장 안 함)
// =====================================================================
const express = require('express');
const { col, idParam, HttpError, ah } = require('../lib/db');
const { mediaUrl } = require('../lib/storage');
const { requireLogin, currentUserId } = require('../middleware/auth');

const router = express.Router();

/** 끝부분(마지막 N초)에서 멈췄으면 처음부터 재생 */
const END_MARGIN_SEC = 5;
/** 너무 앞부분이면 이어보기 안내를 띄우지 않음 */
const MIN_RESUME_SEC = 3;
/** 한 번에 인정하는 누적 시청 시간 상한 (조작 방지) */
const MAX_DELTA_SEC = 60;
/** 시청 완료로 인정하는 실제 재생 시간 비율 */
const COMPLETE_WATCH_RATIO = 0.9;

const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);

function videoItem(v, completedSet) {
  return {
    type: 'video',
    _id: v._id,
    sectionId: v.sectionId,
    title: v.title,
    order: v.order,
    uploadStatus: v.uploadStatus,
    durationSec: v.durationSec ?? null,
    hlsUrl: v.uploadStatus === 'READY' ? mediaUrl(v.hlsKey) : null,
    originalUrl: mediaUrl(v.originalKey),
    completed: completedSet.has(String(v._id)),
  };
}

function documentItem(d) {
  return {
    type: 'document',
    _id: d._id,
    sectionId: d.sectionId,
    title: d.title,
    order: d.order,
    fileName: d.fileName,
    sizeBytes: d.sizeBytes,
    downloadUrl: mediaUrl(d.originalKey),
    uploadedAt: d.uploadedAt,
    updatedAt: d.updatedAt ?? null,
  };
}

// ---------------------------------------------------------------------
// 커리큘럼 + 진도
// ---------------------------------------------------------------------
router.get(
  '/lectures/:lectureId/viewer',
  ah(async (req, res) => {
    const lectureId = idParam(req.params.lectureId, '강의');
    const lecture = await col('lectures').findOne(
      { _id: lectureId },
      { projection: { title: 1, instructorName: 1, sections: 1 } }
    );
    if (!lecture) throw new HttpError(404, '강의를 찾을 수 없습니다.');

    const userId = currentUserId(req);
    const [videos, documents, progress] = await Promise.all([
      col('videos').find({ lectureId }).toArray(),
      col('documents').find({ lectureId }).toArray(),
      userId
        ? col('watch_progress').find({ userId, lectureId }).sort({ updatedAt: -1 }).toArray()
        : Promise.resolve([]),
    ]);

    const completedSet = new Set(progress.filter((p) => p.completed).map((p) => String(p.videoId)));
    const sections = [...(lecture.sections || [])].sort(byOrder).map((s) => {
      const sid = String(s._id);
      const items = [
        ...videos.filter((v) => String(v.sectionId) === sid).map((v) => videoItem(v, completedSet)),
        ...documents.filter((d) => String(d.sectionId) === sid).map(documentItem),
      ].sort((a, b) => byOrder(a, b) || (a.type === 'video' ? -1 : 1));
      return { _id: s._id, title: s.title, order: s.order, items };
    });

    const videoIds = new Set(videos.map((v) => String(v._id)));
    res.json({
      lecture: { _id: lecture._id, title: lecture.title, instructorName: lecture.instructorName },
      sections,
      progress: {
        totalVideos: videos.length,
        completedVideos: [...completedSet].filter((id) => videoIds.has(id)).length,
        lastVideoId: progress[0]?.videoId ?? null,
      },
    });
  })
);

// ---------------------------------------------------------------------
// 이어보기 위치 조회
// ---------------------------------------------------------------------
router.get(
  '/videos/:videoId/progress',
  ah(async (req, res) => {
    const videoId = idParam(req.params.videoId, '동영상');
    const userId = currentUserId(req);
    if (!userId) return res.json({ positionSec: 0, resume: false, completed: false });

    const mine = await col('watch_progress').findOne({ userId, videoId });
    if (!mine) return res.json({ positionSec: 0, resume: false, completed: false });

    // 같은 강의에서 가장 최근에 본 동영상인지 확인 (가장 최신 것만 이어보기)
    const [latest] = await col('watch_progress')
      .find({ userId, lectureId: mine.lectureId })
      .sort({ updatedAt: -1 })
      .limit(1)
      .toArray();
    const video = await col('videos').findOne({ _id: videoId }, { projection: { durationSec: 1 } });

    const pos = mine.positionSec || 0;
    const nearEnd = video?.durationSec ? pos >= video.durationSec - END_MARGIN_SEC : false;
    const resume = String(latest?._id) === String(mine._id) && pos >= MIN_RESUME_SEC && !nearEnd;

    res.json({ positionSec: resume ? pos : 0, resume, completed: !!mine.completed });
  })
);

// ---------------------------------------------------------------------
// 시청 위치 저장
//   body: { positionSec: number, watchedDeltaSec?: number, durationSec?: number }
//   동영상을 열면 바로 1회 호출 → 최근 시청 갱신 (완료는 끝까지 봤을 때만)
//   durationSec: 서버에 길이가 없을 때(변환 전 원본 재생)만 플레이어가 알려준 길이를 사용
// ---------------------------------------------------------------------
const saveProgress = ah(async (req, res) => {
  const videoId = idParam(req.params.videoId, '동영상');
  // 관리자는 미리보기만 함 → 진도·수강 기록을 남기지 않음 (수강생 수가 늘지 않도록)
  if (req.session.user.role === 'ADMIN') return res.json({ ok: true, skipped: true });
  const userId = currentUserId(req);
  const video = await col('videos').findOne({ _id: videoId }, { projection: { lectureId: 1, durationSec: 1 } });
  if (!video) throw new HttpError(404, '동영상을 찾을 수 없습니다.');

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  let positionSec = Math.max(0, num(req.body?.positionSec));
  if (video.durationSec) positionSec = Math.min(positionSec, video.durationSec);
  const delta = Math.min(MAX_DELTA_SEC, Math.max(0, num(req.body?.watchedDeltaSec)));
  const now = new Date();

  // 시청 완료 판정: 끝에 도달 + 실제 재생 시간 90% 이상 (한 번 완료되면 유지)
  const clientDuration = num(req.body?.durationSec);
  const durationSec = video.durationSec || (clientDuration > 0 && clientDuration < 24 * 3600 ? clientDuration : 0);
  const before = await col('watch_progress').findOne({ userId, videoId }, { projection: { watchedSec: 1, completed: 1 } });
  const watchedSec = (before?.watchedSec || 0) + delta;
  const reachedEnd = durationSec > 0 && positionSec >= durationSec - END_MARGIN_SEC;
  const watchedEnough = durationSec > 0 && watchedSec >= durationSec * COMPLETE_WATCH_RATIO;
  const completed = !!before?.completed || (reachedEnd && watchedEnough);

  await col('watch_progress').updateOne(
    { userId, videoId },
    {
      $set: { lectureId: video.lectureId, positionSec, completed, updatedAt: now },
      $inc: { watchedSec: delta },
    },
    { upsert: true }
  );

  // 수강(enrollments) 진도 갱신. 처음 보는 강의면 수강 등록도 같이 된다.
  const completedCount = await col('watch_progress').countDocuments({
    userId,
    lectureId: video.lectureId,
    completed: true,
  });
  const upsertEnrollment = () =>
    col('enrollments').updateOne(
      { userId, lectureId: video.lectureId },
      { $set: { completedCount }, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );
  try {
    await upsertEnrollment();
  } catch (e) {
    if (e.code !== 11000) throw e; // 동시 upsert 경합이면 한 번 더
    await upsertEnrollment();
  }

  res.json({ ok: true, positionSec, completed, completedCount });
});

router.put('/videos/:videoId/progress', requireLogin, saveProgress);
router.post('/videos/:videoId/progress', requireLogin, saveProgress);

module.exports = router;
