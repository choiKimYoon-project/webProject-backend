// =====================================================================
//  [윤나경] 팝업 (메인 화면 이미지 팝업, 한 번에 1개)
//
//  GET    /api/popups/active          메인 화면용: 활성 팝업 1개 (없으면 null)
//  GET    /api/admin/popups           관리자: 현재 등록된 팝업 (최신 1개)
//  POST   /api/admin/popups           관리자: 새 팝업 이미지 등록 → 기존 팝업 교체 (multipart: image)
//  PATCH  /api/admin/popups/:id       관리자: 메인 화면 표시 on/off  { isActive: boolean }
//  DELETE /api/admin/popups/:id       관리자: 팝업 삭제
//
//  images 컬렉션(purpose: POPUP)을 사용. isActive:true 는 DB 에서 1개만 허용(partial unique)
//  → 새 팝업을 켜기 전에 기존 활성 팝업을 먼저 끈다.
//  저장 위치: media 볼륨 images/popups/<imageId>.<ext>
// =====================================================================
const express = require('express');
const { col, idParam, HttpError, ah, ObjectId } = require('../lib/db');
const storage = require('../lib/storage');
const { requireAdmin, currentUserId } = require('../middleware/auth');

const router = express.Router();

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB (화면 안내 문구와 동일)
const upload = storage.uploader({ maxBytes: MAX_IMAGE_BYTES });

/** 허용 이미지: JPG · PNG · GIF (매직 넘버로 확인) */
const IMAGE_TYPES = [
  { mime: 'image/jpeg', ext: '.jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: '.png', test: (b) => b.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) },
  { mime: 'image/gif', ext: '.gif', test: (b) => b.slice(0, 4).toString('ascii') === 'GIF8' },
];

const serialize = (img) => ({
  _id: img._id,
  url: storage.mediaUrl(img.key),
  originalName: img.originalName ?? null,
  sizeBytes: img.sizeBytes,
  mimeType: img.mimeType,
  isActive: img.isActive,
  createdAt: img.createdAt,
});

const deactivateAll = () =>
  col('images').updateMany({ purpose: 'POPUP', isActive: true }, { $set: { isActive: false } });

// ---------------------------------------------------------------------
// 메인 화면: 활성 팝업
// ---------------------------------------------------------------------
router.get(
  '/popups/active',
  ah(async (req, res) => {
    const popup = await col('images').findOne({ purpose: 'POPUP', isActive: true });
    res.json({ popup: popup ? serialize(popup) : null });
  })
);

// ---------------------------------------------------------------------
// 관리자: 현재 등록된 팝업
// ---------------------------------------------------------------------
router.get(
  '/admin/popups',
  requireAdmin,
  ah(async (req, res) => {
    const popup = await col('images').find({ purpose: 'POPUP' }).sort({ createdAt: -1 }).limit(1).next();
    res.json({ popup: popup ? serialize(popup) : null });
  })
);

// ---------------------------------------------------------------------
// 관리자: 새 팝업 등록 (기존 팝업 교체)
// ---------------------------------------------------------------------
router.post(
  '/admin/popups',
  requireAdmin,
  upload.single('image'),
  ah(async (req, res) => {
    try {
      if (!req.file) throw new HttpError(400, '팝업 이미지 파일을 선택해 주세요.');
      const head = await storage.readHead(req.file.path, 8);
      const type = IMAGE_TYPES.find((t) => t.test(head));
      if (!type) throw new HttpError(400, 'JPG · PNG · GIF 이미지만 등록할 수 있습니다.');

      const _id = new ObjectId();
      const key = `images/popups/${_id}${type.ext}`;
      await storage.moveInto(req.file.path, key);

      const previous = await col('images').find({ purpose: 'POPUP' }, { projection: { key: 1 } }).toArray();
      const doc = {
        _id,
        key,
        originalName: storage.safeFileName(storage.decodeName(req.file.originalname), `popup${type.ext}`),
        mimeType: type.mime,
        sizeBytes: req.file.size,
        purpose: 'POPUP',
        isActive: true,
        uploadedBy: currentUserId(req),
        createdAt: new Date(),
      };
      try {
        await deactivateAll();
        await col('images').insertOne(doc);
      } catch (e) {
        await storage.removeKey(key);
        throw e;
      }

      // 교체된 이전 팝업 정리 (DB + 파일)
      if (previous.length) {
        await col('images').deleteMany({ _id: { $in: previous.map((p) => p._id) } });
        await Promise.all(previous.map((p) => storage.removeKey(p.key)));
      }
      res.status(201).json({ popup: serialize(doc) });
    } finally {
      await storage.removeTmp(req.file);
    }
  })
);

// ---------------------------------------------------------------------
// 관리자: 메인 화면 표시 on/off
// ---------------------------------------------------------------------
router.patch(
  '/admin/popups/:id',
  requireAdmin,
  ah(async (req, res) => {
    const id = idParam(req.params.id, '팝업');
    if (typeof req.body?.isActive !== 'boolean') throw new HttpError(400, 'isActive(boolean)가 필요합니다.');
    const popup = await col('images').findOne({ _id: id, purpose: 'POPUP' });
    if (!popup) throw new HttpError(404, '팝업을 찾을 수 없습니다.');

    if (req.body.isActive) await deactivateAll();
    await col('images').updateOne({ _id: id }, { $set: { isActive: req.body.isActive } });
    res.json({ popup: serialize({ ...popup, isActive: req.body.isActive }) });
  })
);

// ---------------------------------------------------------------------
// 관리자: 팝업 삭제
// ---------------------------------------------------------------------
router.delete(
  '/admin/popups/:id',
  requireAdmin,
  ah(async (req, res) => {
    const id = idParam(req.params.id, '팝업');
    const popup = await col('images').findOneAndDelete({ _id: id, purpose: 'POPUP' });
    if (!popup) throw new HttpError(404, '팝업을 찾을 수 없습니다.');
    await storage.removeKey(popup.key);
    res.json({ ok: true });
  })
);

module.exports = router;
