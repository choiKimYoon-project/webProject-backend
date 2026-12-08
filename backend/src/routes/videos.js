// =====================================================================
//  [최현준] 동영상 업로드 - 강의 섹션(챕터)의 "동영상" 항목
//
//  POST   /api/admin/lectures/:lectureId/sections/:sectionId/videos   동영상 항목 추가 (multipart: title, file)
//  PUT    /api/admin/videos/:videoId                                  동영상 항목 수정 (title 및/또는 file 교체)
//  GET    /api/admin/videos/:videoId                                  상태 조회 (변환 진행 확인용)
//  GET    /api/admin/videos/:videoId/delete-impact                    삭제 시 함께 지워질 시청 기록·질문 수
//  DELETE /api/admin/videos/:videoId                                  동영상 + 시청 기록 + Q&A 함께 삭제
//
//  처리 흐름 (uploadStatus)
//    업로드 완료 → 원본 저장 videos/<videoId>/original.mp4  (UPLOADED)
//    → 변환 대기열에 넣음 (PROCESSING)  → ffmpeg 로 HLS 변환 videos/<videoId>/index.m3u8 + seg***.ts
//    → 성공 READY (hlsKey, durationSec 기록) / 실패 FAILED
//  - 변환은 한 번에 하나씩(대기열) 실행해서 시연 PC 에 부담을 줄임
//  - 변환 중에도 원본 MP4 로 재생 가능 (viewer 는 READY 가 아니면 originalUrl 사용)
//  - Nginx 가 /media/videos/... 로 HLS·MP4 를 서빙
// =====================================================================
const express = require('express');
const path = require('path');
const fsp = require('fs/promises');
const { spawn } = require('child_process');
const { col, idParam, HttpError, ah, ObjectId, nextItemOrder } = require('../lib/db');
const storage = require('../lib/storage');
const { requireAdmin } = require('../middleware/auth');

const router = express.Router();

const MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024; // 2GB (nginx client_max_body_size 와 동일)
const upload = storage.uploader({ maxBytes: MAX_VIDEO_BYTES });

const originalKeyOf = (videoId) => `videos/${videoId}/original.mp4`;
const hlsKeyOf = (videoId) => `videos/${videoId}/index.m3u8`;

function serialize(v) {
  return {
    _id: v._id,
    type: 'video',
    lectureId: v.lectureId,
    sectionId: v.sectionId,
    title: v.title,
    order: v.order,
    fileName: v.fileName,
    sizeBytes: v.sizeBytes,
    durationSec: v.durationSec ?? null,
    uploadStatus: v.uploadStatus,
    originalUrl: storage.mediaUrl(v.originalKey),
    hlsUrl: v.uploadStatus === 'READY' ? storage.mediaUrl(v.hlsKey) : null,
    uploadedAt: v.uploadedAt,
    updatedAt: v.updatedAt ?? null,
  };
}

function titleOf(value, required) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v && required) throw new HttpError(400, '항목 제목을 입력해 주세요.');
  if (v.length > 100) throw new HttpError(400, '항목 제목은 100자 이하로 입력해 주세요.');
  return v;
}

/** 업로드 파일이 MP4 인지 확인 (확장자 + 4~8바이트 'ftyp') */
async function assertMp4(file) {
  const name = storage.decodeName(file.originalname);
  const head = await storage.readHead(file.path, 12);
  const isMp4Magic = head.toString('latin1', 4, 8) === 'ftyp';
  if (path.extname(name).toLowerCase() !== '.mp4' || !isMp4Magic) {
    throw new HttpError(400, 'MP4 동영상 파일만 업로드할 수 있습니다.');
  }
  return storage.safeFileName(name, 'video.mp4');
}

async function findSection(lectureId, sectionId) {
  const lecture = await col('lectures').findOne({ _id: lectureId }, { projection: { sections: 1 } });
  if (!lecture) throw new HttpError(404, '강의를 찾을 수 없습니다.');
  const section = (lecture.sections || []).find((s) => String(s._id) === String(sectionId));
  if (!section) throw new HttpError(404, '챕터를 찾을 수 없습니다.');
  return section;
}

async function findVideo(req) {
  const videoId = idParam(req.params.videoId, '동영상');
  const video = await col('videos').findOne({ _id: videoId });
  if (!video) throw new HttpError(404, '동영상을 찾을 수 없습니다.');
  return video;
}

/** 원본만 남기고 이전 변환 결과(m3u8, ts) 삭제 */
async function clearHls(videoId) {
  const dir = path.dirname(storage.absPath(originalKeyOf(videoId)));
  const files = await fsp.readdir(dir).catch(() => []);
  await Promise.all(
    files.filter((f) => f !== 'original.mp4').map((f) => fsp.rm(path.join(dir, f), { force: true, recursive: true }))
  );
}

// =====================================================================
//  HLS 변환 (ffmpeg) - 대기열
// =====================================================================
const running = new Map(); // videoId → { child, cancelled }
let queue = Promise.resolve();

function run(cmd, args, videoId) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const job = { child, cancelled: false };
    if (videoId) running.set(videoId, job);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    child.on('error', reject);
    child.on('close', (code) => {
      if (videoId && running.get(videoId) === job) running.delete(videoId);
      if (job.cancelled) return reject(Object.assign(new Error('cancelled'), { cancelled: true }));
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} 종료 코드 ${code}: ${err.trim().split('\n').pop()}`));
    });
  });
}

/** 진행 중인 변환을 중단 (파일 교체·삭제 시) */
function cancelConversion(videoId) {
  const job = running.get(String(videoId));
  if (job) {
    job.cancelled = true;
    job.child.kill('SIGKILL');
  }
}

async function probeDuration(file) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
  const sec = Number.parseFloat(out);
  return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 100) / 100 : null;
}

async function convert(videoId, expectedKey) {
  const id = String(videoId);
  // 대기하는 동안 파일이 교체/삭제됐으면 건너뜀
  const video = await col('videos').findOne({ _id: videoId });
  if (!video || video.originalKey !== expectedKey || video.uploadStatus !== 'PROCESSING') return;
  const marker = video.uploadedAt;

  const input = storage.absPath(video.originalKey);
  const dir = path.dirname(input);
  try {
    await clearHls(id);
    const durationSec = await probeDuration(input);
    await run(
      'ffmpeg',
      [
        '-y', '-i', input,
        '-map', '0:v:0', '-map', '0:a:0?', // 오디오가 없는 영상도 허용
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
        // 6초마다 키프레임 → 세그먼트가 6초 단위로 잘림 (탐색이 빨라짐)
        '-force_key_frames', 'expr:gte(t,n_forced*6)', '-sc_threshold', '0',
        '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
        '-f', 'hls', '-hls_time', '6', '-hls_playlist_type', 'vod',
        '-hls_segment_filename', path.join(dir, 'seg%03d.ts'),
        path.join(dir, 'index.m3u8'),
      ],
      id
    );
    // 변환하는 동안 다른 파일로 교체되지 않았을 때만 READY 로 기록
    await col('videos').updateOne(
      { _id: videoId, uploadedAt: marker, uploadStatus: 'PROCESSING' },
      { $set: { uploadStatus: 'READY', hlsKey: hlsKeyOf(id), durationSec, updatedAt: new Date() } }
    );
    console.log(`[video] ${id} HLS 변환 완료 (${durationSec ?? '?'}초)`);
  } catch (e) {
    if (e.cancelled) return;
    console.error(`[video] ${id} HLS 변환 실패:`, e.message);
    await col('videos')
      .updateOne(
        { _id: videoId, uploadedAt: marker, uploadStatus: 'PROCESSING' },
        { $set: { uploadStatus: 'FAILED', hlsKey: null, updatedAt: new Date() } }
      )
      .catch(() => {});
  }
}

/** 상태를 PROCESSING 으로 바꾸고 대기열에 추가 */
async function enqueue(videoId, originalKey) {
  await col('videos').updateOne({ _id: videoId, originalKey }, { $set: { uploadStatus: 'PROCESSING' } });
  queue = queue.then(() => convert(videoId, originalKey)).catch((e) => console.error('[video] queue', e));
}

/** 서버 재시작으로 중단된 변환(PROCESSING)을 다시 대기열에 넣음 */
async function resumePendingConversions() {
  const pending = await col('videos').find({ uploadStatus: 'PROCESSING' }, { projection: { originalKey: 1 } }).toArray();
  for (const v of pending) queue = queue.then(() => convert(v._id, v.originalKey));
  if (pending.length) console.log(`[video] 중단된 변환 ${pending.length}건 다시 시작`);
}

// ---------------------------------------------------------------------
// 목록 순서 지정 (등록/수정 시 position: 챕터 안에서 몇 번째에 둘지, 1부터)
//   동영상과 자료는 한 챕터 안에서 order 로 함께 정렬되므로 두 컬렉션을 같이 다시 매긴다.
//   (커리큘럼 화면과 같은 규칙: order 오름차순, 같으면 동영상 먼저)
// ---------------------------------------------------------------------
function positionOf(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, '순서는 1 이상의 숫자여야 합니다.');
  return n;
}

/** videoId 항목을 챕터 안 position 번째로 옮기고 1..N 으로 다시 매김 → 옮겨진 order 반환 */
async function placeVideo(lectureId, sectionId, videoId, position) {
  const filter = { lectureId, sectionId };
  const opts = { projection: { order: 1 } };
  const [vs, ds] = await Promise.all([
    col('videos').find(filter, opts).toArray(),
    col('documents').find(filter, opts).toArray(),
  ]);
  const items = [
    ...vs.map((v) => ({ type: 'video', _id: v._id, order: v.order })),
    ...ds.map((d) => ({ type: 'document', _id: d._id, order: d.order })),
  ].sort((a, b) => a.order - b.order || (a.type === b.type ? 0 : a.type === 'video' ? -1 : 1));

  const from = items.findIndex((i) => i.type === 'video' && i._id.equals(videoId));
  const [me] = items.splice(from, 1);
  items.splice(Math.min(position, items.length + 1) - 1, 0, me);

  const ops = { video: [], document: [] };
  items.forEach((item, index) => {
    if (item.order !== index + 1) {
      ops[item.type].push({ updateOne: { filter: { _id: item._id }, update: { $set: { order: index + 1 } } } });
    }
  });
  if (ops.video.length) await col('videos').bulkWrite(ops.video);
  if (ops.document.length) await col('documents').bulkWrite(ops.document);
  return items.indexOf(me) + 1;
}

// ---------------------------------------------------------------------
// 동영상 항목 추가
// ---------------------------------------------------------------------
router.post(
  '/admin/lectures/:lectureId/sections/:sectionId/videos',
  requireAdmin,
  upload.single('file'),
  ah(async (req, res) => {
    try {
      const lectureId = idParam(req.params.lectureId, '강의');
      const sectionId = idParam(req.params.sectionId, '챕터');
      await findSection(lectureId, sectionId);
      const title = titleOf(req.body?.title, true);
      if (!req.file) throw new HttpError(400, '동영상 파일(MP4)을 선택해 주세요.');
      const fileName = await assertMp4(req.file);
      const position = positionOf(req.body?.position); // 없으면 맨 뒤

      const _id = new ObjectId();
      const key = originalKeyOf(_id);
      await storage.moveInto(req.file.path, key);

      const video = {
        _id,
        lectureId,
        sectionId,
        title,
        order: await nextItemOrder(lectureId, sectionId),
        fileName,
        originalKey: key,
        hlsKey: null,
        sizeBytes: req.file.size,
        durationSec: null,
        uploadStatus: 'UPLOADED',
        uploadedAt: new Date(),
        updatedAt: null,
      };
      try {
        await col('videos').insertOne(video);
      } catch (e) {
        await storage.removeDirOf(key);
        throw e;
      }
      if (position) video.order = await placeVideo(lectureId, sectionId, _id, position);
      await enqueue(_id, key);
      res.status(201).json({ video: serialize({ ...video, uploadStatus: 'PROCESSING' }) });
    } finally {
      await storage.removeTmp(req.file); // 이동했으면 이미 없음
    }
  })
);

// ---------------------------------------------------------------------
// 상태 조회
// ---------------------------------------------------------------------
router.get(
  '/admin/videos/:videoId',
  requireAdmin,
  ah(async (req, res) => {
    res.json({ video: serialize(await findVideo(req)) });
  })
);

// ---------------------------------------------------------------------
// 동영상 항목 수정 (제목 변경 / 다른 파일로 교체 → 다시 변환)
// ---------------------------------------------------------------------
router.put(
  '/admin/videos/:videoId',
  requireAdmin,
  upload.single('file'),
  ah(async (req, res) => {
    try {
      const current = await findVideo(req);
      const now = new Date();
      const $set = { updatedAt: now };
      const title = titleOf(req.body?.title, false);
      if (title) $set.title = title;
      const position = positionOf(req.body?.position);

      if (req.file) {
        const fileName = await assertMp4(req.file);
        cancelConversion(current._id);
        const key = originalKeyOf(current._id);
        await storage.moveInto(req.file.path, key); // 기존 원본 덮어씀
        await clearHls(String(current._id));
        Object.assign($set, {
          fileName,
          originalKey: key,
          hlsKey: null,
          durationSec: null,
          sizeBytes: req.file.size,
          uploadStatus: 'UPLOADED',
          uploadedAt: now,
        });
      } else if (!title && !position) {
        throw new HttpError(400, '변경할 내용이 없습니다.');
      }

      await col('videos').updateOne({ _id: current._id }, { $set });
      let saved = { ...current, ...$set };
      if (position) saved.order = await placeVideo(current.lectureId, current.sectionId, current._id, position);
      if (req.file) {
        await enqueue(current._id, saved.originalKey);
        saved = { ...saved, uploadStatus: 'PROCESSING' };
      }
      res.json({ video: serialize(saved) });
    } finally {
      await storage.removeTmp(req.file);
    }
  })
);

// ---------------------------------------------------------------------
// 삭제 전 확인: 함께 지워질 데이터 수
// ---------------------------------------------------------------------
router.get(
  '/admin/videos/:videoId/delete-impact',
  requireAdmin,
  ah(async (req, res) => {
    const video = await findVideo(req);
    const [questions, watchRecords] = await Promise.all([
      col('questions').countDocuments({ videoId: video._id }),
      col('watch_progress').countDocuments({ videoId: video._id }),
    ]);
    res.json({ questions, watchRecords });
  })
);

// ---------------------------------------------------------------------
// 동영상 항목 삭제 (+ 시청 기록 + Q&A, 수강생 진도 다시 계산)
// ---------------------------------------------------------------------
router.delete(
  '/admin/videos/:videoId',
  requireAdmin,
  ah(async (req, res) => {
    const video = await findVideo(req);
    cancelConversion(video._id);

    // 진도를 다시 계산할 수강생
    const viewers = await col('watch_progress').distinct('userId', { videoId: video._id });

    const [q, p] = await Promise.all([
      col('questions').deleteMany({ videoId: video._id }),
      col('watch_progress').deleteMany({ videoId: video._id }),
    ]);
    await col('videos').deleteOne({ _id: video._id });

    for (const userId of viewers) {
      const completedCount = await col('watch_progress').countDocuments({
        userId,
        lectureId: video.lectureId,
        completed: true,
      });
      await col('enrollments').updateOne({ userId, lectureId: video.lectureId }, { $set: { completedCount } });
    }

    await storage.removeDirOf(video.originalKey);
    res.json({ ok: true, deletedQuestions: q.deletedCount, deletedWatchRecords: p.deletedCount });
  })
);

module.exports = router;
module.exports.resumePendingConversions = resumePendingConversions;
module.exports.cancelConversion = cancelConversion; // 강의 삭제 시 사용
