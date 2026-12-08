// =====================================================================
//  [최현준] 메인 화면 - 강의 목록
//  GET /api/lectures?page=1&field=title&q=웹&sort=latest
//    - 한 페이지 8개 (큰 화면 2x4 · 중간 4x2 · 작은 화면 8x1 모두 8개)
//    - [검색] field = title(강의 제목, 기본) | instructor(강의자명), q = 검색어(부분 일치, 대소문자 무시)
//    - [정렬] sort  = latest(최신순, 기본) | rating(평점 높은순) | rating_asc(평점 낮은순)
//                     평점 없는 강의는 두 방향 모두 맨 뒤, 같은 평점이면 최신순
//  응답: { items: [...], page, pageSize, total, totalPages, field, q, sort }
// =====================================================================
const express = require('express');
const { col, ah } = require('../lib/db');
const { mediaUrl } = require('../lib/storage');

const router = express.Router();

const PAGE_SIZE = 8;

const SORTS = {
  latest: { createdAt: -1, _id: -1 },
  // 내림차순에서 null(평점 없음)은 숫자보다 뒤로 감
  rating: { avgScore: -1, createdAt: -1, _id: -1 },
  // 오름차순에서는 null 이 맨 앞으로 오므로 noScore(평점 없음=1) 로 먼저 뒤로 보냄
  rating_asc: { noScore: 1, avgScore: 1, createdAt: -1, _id: -1 },
};
const FIELDS = { title: 'title', instructor: 'instructorName' };

/** 정규식 특수문자를 글자 그대로 검색하도록 이스케이프 */
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** ?page= 를 1 이상의 정수로 */
function pageParam(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

router.get(
  '/lectures',
  ah(async (req, res) => {
    const field = FIELDS[req.query.field] ? req.query.field : 'title';
    const sort = SORTS[req.query.sort] ? req.query.sort : 'latest';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 50) : '';

    const filter = q ? { [FIELDS[field]]: { $regex: escapeRegex(q), $options: 'i' } } : {};
    const total = await col('lectures').countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(pageParam(req.query.page), totalPages);

    const items = await col('lectures')
      .aggregate([
        { $match: filter },
        ...(sort === 'rating_asc' ? [{ $addFields: { noScore: { $cond: [{ $eq: [{ $ifNull: ['$avgScore', null] }, null] }, 1, 0] } } }] : []),
        { $sort: SORTS[sort] },
        { $skip: (page - 1) * PAGE_SIZE },
        { $limit: PAGE_SIZE },
        // 썸네일 경로
        {
          $lookup: {
            from: 'images',
            localField: 'thumbnailImageId',
            foreignField: '_id',
            pipeline: [{ $project: { key: 1 } }],
            as: 'thumb',
          },
        },
        // 수강평 개수
        {
          $lookup: {
            from: 'enrollments',
            let: { lid: '$_id' },
            pipeline: [
              { $match: { $expr: { $eq: ['$lectureId', '$$lid'] }, 'review.score': { $exists: true } } },
              { $count: 'n' },
            ],
            as: 'reviews',
          },
        },
        {
          $project: {
            title: 1,
            instructorName: 1,
            avgScore: 1,
            createdAt: 1,
            thumbKey: { $first: '$thumb.key' },
            reviewCount: { $ifNull: [{ $first: '$reviews.n' }, 0] },
          },
        },
      ])
      .toArray();

    res.json({
      items: items.map(({ thumbKey, ...l }) => ({
        ...l,
        avgScore: l.avgScore ?? null,
        thumbnailUrl: mediaUrl(thumbKey),
      })),
      page,
      pageSize: PAGE_SIZE,
      total,
      totalPages,
      field,
      q,
      sort,
    });
  }),
);

module.exports = router;
