// =====================================================================
//  [최현준] 강의 전체 삭제 (관리자)
//
//  GET    /api/admin/lectures/:lectureId/delete-impact   함께 지워질 데이터 수 (삭제 확인창 안내용)
//  DELETE /api/admin/lectures/:lectureId                 강의와 안의 모든 내용을 DB · 디스크에서 삭제
//
//  지우는 것
//   DB  : lectures(+임베딩 sections) · videos · documents · questions(+답변) · watch_progress
//         · enrollments(+수강평) · images(썸네일, 다른 강의가 같이 쓰지 않을 때만)
//   디스크(media 볼륨): videos/<videoId>/ (원본 MP4 + HLS) · documents/<documentId>/ · images/thumbnails/<id>.*
//  - 진행 중인 동영상 변환은 먼저 중단한다.
//  - 팝업 이미지는 강의와 무관하므로 건드리지 않는다.
// =====================================================================
const express = require('express');
const { col, idParam, HttpError, ah } = require('../lib/db');
const storage = require('../lib/storage');
const { requireAdmin } = require('../middleware/auth');
const { cancelConversion } = require('./videos');

const router = express.Router();

async function findLecture(req) {
  const lectureId = idParam(req.params.lectureId, '강의');
  const lecture = await col('lectures').findOne({ _id: lectureId });
  if (!lecture) throw new HttpError(404, '강의를 찾을 수 없습니다.');
  return lecture;
}

async function impactOf(lecture) {
  const lectureId = lecture._id;
  const [videos, documents, questions, watchRecords, students, reviews] = await Promise.all([
    col('videos').countDocuments({ lectureId }),
    col('documents').countDocuments({ lectureId }),
    col('questions').countDocuments({ lectureId }),
    col('watch_progress').countDocuments({ lectureId }),
    col('enrollments').countDocuments({ lectureId }),
    col('enrollments').countDocuments({ lectureId, 'review.score': { $exists: true } }),
  ]);
  return { title: lecture.title, sections: (lecture.sections || []).length, videos, documents, questions, watchRecords, students, reviews };
}

router.get(
  '/admin/lectures/:lectureId/delete-impact',
  requireAdmin,
  ah(async (req, res) => {
    res.json(await impactOf(await findLecture(req)));
  })
);

router.delete(
  '/admin/lectures/:lectureId',
  requireAdmin,
  ah(async (req, res) => {
    const lecture = await findLecture(req);
    const lectureId = lecture._id;

    // 디스크에서 지울 경로를 먼저 모아 둠
    const [videos, documents] = await Promise.all([
      col('videos').find({ lectureId }, { projection: { originalKey: 1 } }).toArray(),
      col('documents').find({ lectureId }, { projection: { originalKey: 1 } }).toArray(),
    ]);
    videos.forEach((v) => cancelConversion(v._id));

    // 1) 강의 문서를 먼저 지워서 화면/API 에서 바로 사라지게 함
    const removed = await col('lectures').deleteOne({ _id: lectureId });
    if (!removed.deletedCount) throw new HttpError(404, '강의를 찾을 수 없습니다.');

    // 2) 강의에 딸린 DB 데이터
    const [v, d, q, p, e] = await Promise.all([
      col('videos').deleteMany({ lectureId }),
      col('documents').deleteMany({ lectureId }),
      col('questions').deleteMany({ lectureId }),
      col('watch_progress').deleteMany({ lectureId }),
      col('enrollments').deleteMany({ lectureId }),
    ]);

    // 3) 썸네일: 다른 강의가 같은 이미지를 쓰지 않을 때만 삭제
    let thumbnailRemoved = false;
    if (lecture.thumbnailImageId) {
      const shared = await col('lectures').findOne({ thumbnailImageId: lecture.thumbnailImageId }, { projection: { _id: 1 } });
      if (!shared) {
        const image = await col('images').findOneAndDelete({ _id: lecture.thumbnailImageId, purpose: 'THUMBNAIL' });
        if (image) {
          await storage.removeKey(image.key);
          thumbnailRemoved = true;
        }
      }
    }

    // 4) 디스크(media 볼륨)의 동영상·자료 폴더
    await Promise.all([...videos, ...documents].map((item) => storage.removeDirOf(item.originalKey)));

    console.log(`[lecture] '${lecture.title}' 삭제: 동영상 ${v.deletedCount}, 자료 ${d.deletedCount}, 질문 ${q.deletedCount}, 시청기록 ${p.deletedCount}, 수강 ${e.deletedCount}`);
    res.json({
      ok: true,
      deleted: {
        videos: v.deletedCount,
        documents: d.deletedCount,
        questions: q.deletedCount,
        watchRecords: p.deletedCount,
        enrollments: e.deletedCount,
        thumbnail: thumbnailRemoved,
      },
    });
  })
);

module.exports = router;
