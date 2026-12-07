// [김성주] 강의 상세 조회
// GET /api/lectures/:lectureId
// 커리큘럼과 내 진도는 기존 viewer.js API를 사용한다.
const express = require("express");
const { col, idParam, HttpError, ah } = require("../lib/db");
const { mediaUrl } = require("../lib/storage");

const router = express.Router();

router.get(
  "/lectures/:lectureId",
  ah(async (req, res) => {
    // URL의 문자열 ID를 MongoDB ObjectId로 변환한다.
    const lectureId = idParam(req.params.lectureId, "강의");

    const lecture = await col("lectures").findOne({
      _id: lectureId,
    });

    if (!lecture) {
      throw new HttpError(404, "강의를 찾을 수 없습니다.");
    }

    // 독립적인 조회는 병렬로 실행한다.
    const [thumbnail, studentCount, reviewCount] = await Promise.all([
      lecture.thumbnailImageId
        ? col("images").findOne(
            {
              _id: lecture.thumbnailImageId,
              purpose: "THUMBNAIL",
            },
            { projection: { key: 1 } },
          )
        : Promise.resolve(null),

      col("enrollments").countDocuments({
        lectureId,
      }),

      col("enrollments").countDocuments({
        lectureId,
        "review.score": { $exists: true },
      }),
    ]);

    // 필요한 데이터만 반환한다.
    // 이 API는 DB를 변경하지 않는다.
    res.json({
      lecture: {
        _id: lecture._id,
        title: lecture.title,
        description: lecture.description ?? null,
        instructorName: lecture.instructorName,
        thumbnailImageId: lecture.thumbnailImageId ?? null,
        thumbnailUrl: mediaUrl(thumbnail?.key),
        avgScore: lecture.avgScore ?? null,
        studentCount,
        reviewCount,
        createdAt: lecture.createdAt,
        updatedAt: lecture.updatedAt ?? null,
      },
    });
  }),
);

module.exports = router;
