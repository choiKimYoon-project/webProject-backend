// =====================================================================
//  [윤나경] 파일 관리 - 강의 섹션(챕터)의 "자료" 항목 (ZIP 압축파일 1개)
//
//  GET    /api/admin/lectures/:lectureId/documents                       챕터 목록 + 챕터별 자료
//  POST   /api/admin/lectures/:lectureId/sections/:sectionId/documents   자료 항목 추가 (multipart: title, file)
//  PUT    /api/admin/documents/:documentId                               자료 항목 수정 (title 및/또는 file 교체)
//  DELETE /api/admin/documents/:documentId                               자료 항목 삭제
//
//  - 한 챕터에는 자료 항목 1개 (화면 구성 요소 문서 기준)
//  - 저장 위치: media 볼륨 documents/<documentId>/<원본파일명>
//    → 다운로드는 Nginx 가 /media/documents/... 로 서빙 (Content-Disposition: attachment)
// =====================================================================
const express = require('express');
const path = require('path');
const { col, idParam, HttpError, ah, ObjectId, nextItemOrder } = require('../lib/db');
const storage = require('../lib/storage');
const { requireAdmin } = require('../middleware/auth');

const router = express.Router();

const MAX_ZIP_BYTES = 500 * 1024 * 1024; // 500MB
const upload = storage.uploader({ maxBytes: MAX_ZIP_BYTES });

function serialize(d) {
  return {
    _id: d._id,
    lectureId: d.lectureId,
    sectionId: d.sectionId,
    title: d.title,
    order: d.order,
    fileName: d.fileName,
    sizeBytes: d.sizeBytes,
    mimeType: d.mimeType,
    downloadUrl: storage.mediaUrl(d.originalKey),
    uploadedAt: d.uploadedAt,
    updatedAt: d.updatedAt ?? null,
  };
}

function titleOf(value, required) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v && required) throw new HttpError(400, '항목 제목을 입력해 주세요.');
  if (v.length > 100) throw new HttpError(400, '항목 제목은 100자 이하로 입력해 주세요.');
  return v;
}

/** 업로드 파일이 ZIP 인지 확인 (확장자 + 매직 넘버 PK..) */
async function assertZip(file) {
  const name = storage.decodeName(file.originalname);
  const head = await storage.readHead(file.path, 4);
  const isZipMagic = head[0] === 0x50 && head[1] === 0x4b && [0x03, 0x05, 0x07].includes(head[2]);
  if (path.extname(name).toLowerCase() !== '.zip' || !isZipMagic) {
    throw new HttpError(400, 'ZIP 압축파일만 업로드할 수 있습니다.');
  }
  return storage.safeFileName(name, 'materials.zip');
}

async function findSection(lectureId, sectionId) {
  const lecture = await col('lectures').findOne({ _id: lectureId }, { projection: { sections: 1 } });
  if (!lecture) throw new HttpError(404, '강의를 찾을 수 없습니다.');
  const section = (lecture.sections || []).find((s) => String(s._id) === String(sectionId));
  if (!section) throw new HttpError(404, '챕터를 찾을 수 없습니다.');
  return section;
}

// ---------------------------------------------------------------------
// 챕터별 자료 목록 (관리자 화면용)
// ---------------------------------------------------------------------
router.get(
  '/admin/lectures/:lectureId/documents',
  requireAdmin,
  ah(async (req, res) => {
    const lectureId = idParam(req.params.lectureId, '강의');
    const lecture = await col('lectures').findOne(
      { _id: lectureId },
      { projection: { title: 1, instructorName: 1, sections: 1 } }
    );
    if (!lecture) throw new HttpError(404, '강의를 찾을 수 없습니다.');
    const docs = await col('documents').find({ lectureId }).sort({ order: 1 }).toArray();

    res.json({
      lecture: { _id: lecture._id, title: lecture.title, instructorName: lecture.instructorName },
      sections: [...(lecture.sections || [])]
        .sort((a, b) => a.order - b.order)
        .map((s) => ({
          _id: s._id,
          title: s.title,
          order: s.order,
          documents: docs.filter((d) => String(d.sectionId) === String(s._id)).map(serialize),
        })),
    });
  })
);

// ---------------------------------------------------------------------
// 자료 항목 추가
// ---------------------------------------------------------------------
router.post(
  '/admin/lectures/:lectureId/sections/:sectionId/documents',
  requireAdmin,
  upload.single('file'),
  ah(async (req, res) => {
    try {
      const lectureId = idParam(req.params.lectureId, '강의');
      const sectionId = idParam(req.params.sectionId, '챕터');
      await findSection(lectureId, sectionId);
      const title = titleOf(req.body?.title, true);
      if (!req.file) throw new HttpError(400, '자료 파일(ZIP)을 선택해 주세요.');
      const fileName = await assertZip(req.file);

      if (await col('documents').findOne({ lectureId, sectionId }, { projection: { _id: 1 } })) {
        throw new HttpError(409, '이 챕터에는 이미 자료가 있습니다. 기존 자료 항목을 수정해 주세요.');
      }

      const _id = new ObjectId();
      const key = `documents/${_id}/${fileName}`;
      await storage.moveInto(req.file.path, key);

      const doc = {
        _id,
        lectureId,
        sectionId,
        title,
        order: await nextItemOrder(lectureId, sectionId),
        fileName,
        originalKey: key,
        mimeType: 'application/zip',
        sizeBytes: req.file.size,
        uploadedAt: new Date(),
        updatedAt: null,
      };
      try {
        await col('documents').insertOne(doc);
      } catch (e) {
        await storage.removeDirOf(key);
        throw e;
      }
      res.status(201).json({ document: serialize(doc) });
    } finally {
      await storage.removeTmp(req.file); // 이동했으면 이미 없음
    }
  })
);

// ---------------------------------------------------------------------
// 자료 항목 수정 (제목 변경 / 다른 파일로 교체)
// ---------------------------------------------------------------------
router.put(
  '/admin/documents/:documentId',
  requireAdmin,
  upload.single('file'),
  ah(async (req, res) => {
    try {
      const documentId = idParam(req.params.documentId, '자료');
      const current = await col('documents').findOne({ _id: documentId });
      if (!current) throw new HttpError(404, '자료를 찾을 수 없습니다.');

      const now = new Date();
      const $set = { updatedAt: now };
      const title = titleOf(req.body?.title, false);
      if (title) $set.title = title;

      if (req.file) {
        const fileName = await assertZip(req.file);
        const key = `documents/${documentId}/${fileName}`;
        await storage.moveInto(req.file.path, key); // 같은 이름이면 덮어씀
        if (key !== current.originalKey) await storage.removeKey(current.originalKey);
        Object.assign($set, {
          fileName,
          originalKey: key,
          mimeType: 'application/zip',
          sizeBytes: req.file.size,
          uploadedAt: now,
        });
      } else if (!title) {
        throw new HttpError(400, '변경할 내용이 없습니다.');
      }

      await col('documents').updateOne({ _id: documentId }, { $set });
      res.json({ document: serialize({ ...current, ...$set }) });
    } finally {
      await storage.removeTmp(req.file);
    }
  })
);

// ---------------------------------------------------------------------
// 자료 항목 삭제
// ---------------------------------------------------------------------
router.delete(
  '/admin/documents/:documentId',
  requireAdmin,
  ah(async (req, res) => {
    const documentId = idParam(req.params.documentId, '자료');
    const doc = await col('documents').findOneAndDelete({ _id: documentId });
    if (!doc) throw new HttpError(404, '자료를 찾을 수 없습니다.');
    await storage.removeDirOf(doc.originalKey);
    res.json({ ok: true });
  })
);

module.exports = router;
