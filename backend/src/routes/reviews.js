// [김성주] TASK 5 - 강의 수강평 조회 및 내 수강평 등록/수정
// enrollments.review 임베딩 사용. 별도 컬렉션이나 스키마 변경 없음.
const express = require("express");
const { col, idParam, HttpError, ah, ObjectId } = require("../lib/db");
const { requireLogin, currentUserId } = require("../middleware/auth");
const router = express.Router();
const base = "/lectures/:lectureId/reviews";
const PAGE_SIZE = 3;
const MAX_CONTENT = 2000;
const reviewFilter = (lectureId) => ({
  lectureId,
  "review.score": { $in: [1, 2, 3, 4, 5] },
});

async function ensureLecture(lectureId) {
  const lecture = await col("lectures").findOne(
    { _id: lectureId },
    { projection: { _id: 1 } },
  );
  if (!lecture) throw new HttpError(404, "강의를 찾을 수 없습니다.");
}

async function summaryOf(lectureId) {
  const [groups, studentCount] = await Promise.all([
    col("enrollments")
      .aggregate([
        { $match: reviewFilter(lectureId) },
        { $group: { _id: "$review.score", count: { $sum: 1 } } },
      ])
      .toArray(),
    col("enrollments").countDocuments({ lectureId }),
  ]);
  const counts = new Map(groups.map((g) => [Number(g._id), g.count]));
  const distribution = [5, 4, 3, 2, 1].map((score) => ({
    score,
    count: counts.get(score) || 0,
  }));
  const reviewCount = distribution.reduce((n, d) => n + d.count, 0);
  const avgScore = reviewCount
    ? distribution.reduce((n, d) => n + d.score * d.count, 0) / reviewCount
    : null;
  return { avgScore, reviewCount, studentCount, distribution };
}

function serialize(review) {
  if (!review) return null;
  return {
    _id: review._id,
    score: review.score,
    content: review.content,
    createdAt: review.createdAt,
    updatedAt: review.updatedAt ?? null,
  };
}

// 동일 강의의 수강평 저장/평점 집계는 단일 Express 프로세스에서 순서대로 실행.
// Docker의 단일 backend 서비스 기준. 다중 프로세스 분산 잠금은 사용하지 않음.
const pending = new Map();
async function inLectureOrder(lectureId, work) {
  const key = String(lectureId);
  const next = (pending.get(key) || Promise.resolve())
    .catch(() => {})
    .then(work);
  pending.set(key, next);
  try {
    return await next;
  } finally {
    if (pending.get(key) === next) pending.delete(key);
  }
}

router.get(
  base,
  ah(async (req, res) => {
    const lectureId = idParam(req.params.lectureId, "강의");
    await ensureLecture(lectureId);
    const rawPage = req.query.page ?? "1";
    if (
      typeof rawPage !== "string" ||
      !/^\d+$/.test(rawPage) ||
      !Number.isSafeInteger(Number(rawPage)) ||
      Number(rawPage) < 1
    ) {
      throw new HttpError(400, "페이지 번호가 올바르지 않습니다.");
    }
    const summary = await summaryOf(lectureId);
    const totalPages = Math.max(1, Math.ceil(summary.reviewCount / PAGE_SIZE));
    const page = Math.min(Number(rawPage), totalPages);
    const userId =
      req.session?.user?.role === "STUDENT" ? currentUserId(req) : null;
    if (
      req.query.expectedUserId !== undefined &&
      (!userId || req.query.expectedUserId !== String(userId))
    ) {
      throw new HttpError(
        409,
        "로그인 계정이 변경되었습니다. 페이지를 새로고침해 주세요.",
      );
    }
    const [rows, own] = await Promise.all([
      // 최근 수정일 기준 정렬 (수정 이력이 없으면 최초 작성일)
      col("enrollments")
        .aggregate([
          { $match: reviewFilter(lectureId) },
          {
            $addFields: {
              reviewActivityAt: {
                $ifNull: ["$review.updatedAt", "$review.createdAt"],
              },
            },
          },
          { $sort: { reviewActivityAt: -1, _id: -1 } },
          { $skip: (page - 1) * PAGE_SIZE },
          { $limit: PAGE_SIZE },
          { $project: { userId: 1, review: 1 } },
        ])
        .toArray(),
      userId
        ? col("enrollments").findOne(
            { userId, lectureId },
            { projection: { review: 1 } },
          )
        : null,
    ]);
    const ids = [...new Set(rows.map((r) => String(r.userId)))].map(
      (id) => new ObjectId(id),
    );
    const users = ids.length
      ? await col("users")
          .find({ _id: { $in: ids } }, { projection: { name: 1, nickname: 1 } })
          .toArray()
      : [];
    const names = new Map(
      users.map((u) => [String(u._id), u.name || u.nickname || "수강자"]),
    );
    res.json({
      summary,
      page,
      totalPages,
      pageSize: PAGE_SIZE,
      myReview: serialize(own?.review),
      reviews: rows.map((r) => ({
        ...serialize(r.review),
        authorName: names.get(String(r.userId)) || "수강자",
      })),
    });
  }),
);

router.put(
  `${base}/me`,
  requireLogin,
  ah(async (req, res) => {
    if (req.session.user.role !== "STUDENT")
      throw new HttpError(403, "수강자만 수강평을 작성할 수 있습니다.");
    const lectureId = idParam(req.params.lectureId, "강의");
    const userId = currentUserId(req);
    if (!userId) throw new HttpError(401, "다시 로그인해 주세요.");
    if (req.body?.expectedUserId !== String(userId)) {
      throw new HttpError(
        409,
        "로그인 계정이 변경되었습니다. 페이지를 새로고침해 주세요.",
      );
    }
    const score = req.body?.score;
    const content =
      typeof req.body?.content === "string" ? req.body.content.trim() : "";
    if (!Number.isInteger(score) || score < 1 || score > 5)
      throw new HttpError(400, "별점을 1~5점으로 선택해 주세요.");
    if (!content || content.length > MAX_CONTENT)
      throw new HttpError(400, `수강평을 1~${MAX_CONTENT}자로 입력해 주세요.`);

    const result = await inLectureOrder(lectureId, async () => {
      await ensureLecture(lectureId);
      const filter = { userId, lectureId };
      const current = await col("enrollments").findOne(filter, {
        projection: { review: 1 },
      });
      const now = new Date();
      const previous = current?.review;
      const review = {
        _id: previous?._id || new ObjectId(),
        score,
        content,
        createdAt: previous?.createdAt || now,
        updatedAt: previous ? now : null,
      };
      // 시청 기록 없이도 작성 가능. 기존 수강/진도 필드는 변경하지 않는다.
      const update = {
        $set: { review },
        $setOnInsert: { completedCount: 0, createdAt: now },
      };
      try {
        await col("enrollments").updateOne(filter, update, { upsert: true });
      } catch (e) {
        // viewer의 최초 수강 등록과 동시에 upsert한 경우에만 재시도.
        if (e.code !== 11000) throw e;
        await col("enrollments").updateOne(filter, update, { upsert: true });
      }
      const summary = await summaryOf(lectureId);
      // 메인 평점순 정렬 및 상세 헤더가 쓰는 비정규화 필드도 갱신.
      // 강의 정보 수정일(updatedAt)은 수강평 때문에 변경하지 않는다.
      await col("lectures").updateOne(
        { _id: lectureId },
        { $set: { avgScore: summary.avgScore } },
      );
      return { myReview: serialize(review), summary };
    });
    res.json(result);
  }),
);

module.exports = router;
