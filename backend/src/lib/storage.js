// =====================================================================
//  업로드 파일 저장소 (media 볼륨)
//    backend : STORAGE_DIR(/app/storage) 에 쓰기
//    nginx   : /usr/share/nginx/media 에서 읽기 전용 서빙 → 브라우저는 /media/<key>
//  DB 에는 /media/ 뒤의 상대 경로(key)만 저장한다. 예) documents/<id>/week1.zip
// =====================================================================
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { HttpError } = require('./db');

const STORAGE_DIR = process.env.STORAGE_DIR || path.resolve(__dirname, '../../storage');
const TMP_DIR = path.join(STORAGE_DIR, 'tmp');
for (const dir of ['videos', 'documents', 'images', 'tmp']) {
  fs.mkdirSync(path.join(STORAGE_DIR, dir), { recursive: true });
}

/** key → 디스크 절대경로 (STORAGE_DIR 밖으로 나가지 않도록 확인) */
function absPath(key) {
  const p = path.resolve(STORAGE_DIR, key);
  if (!p.startsWith(STORAGE_DIR + path.sep)) throw new HttpError(400, '잘못된 파일 경로입니다.');
  return p;
}

/** key → 브라우저 URL (/media/...) */
const mediaUrl = (key) => (key ? '/media/' + key.split('/').map(encodeURIComponent).join('/') : null);

/** multer 는 파일명을 latin1 로 읽으므로 한글 파일명을 UTF-8 로 복원 */
function decodeName(name) {
  const decoded = Buffer.from(name || '', 'latin1').toString('utf8');
  return decoded.includes('�') ? name : decoded;
}

/** 경로 구분자·제어문자 제거 (저장용 파일명) */
function safeFileName(name, fallback = 'file') {
  const base = path.basename(String(name || '')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return (base || fallback).slice(0, 150);
}

/** 임시 업로드 파일을 최종 위치(key)로 이동 */
async function moveInto(tmpPath, key) {
  const dest = absPath(key);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.rename(tmpPath, dest);
}

async function removeKey(key) {
  if (!key) return;
  await fsp.rm(absPath(key), { force: true }).catch(() => {});
}

async function removeDirOf(key) {
  if (!key) return;
  const dir = path.dirname(absPath(key));
  if (dir === STORAGE_DIR) return;
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
}

async function removeTmp(file) {
  if (file?.path) await fsp.rm(file.path, { force: true }).catch(() => {});
}

/** 파일 앞부분 바이트(매직 넘버) 읽기 */
async function readHead(filePath, length = 8) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    await fh.read(buf, 0, length, 0);
    return buf;
  } finally {
    await fh.close();
  }
}

/** STORAGE_DIR/tmp 에 받는 multer 인스턴스 */
function uploader({ maxBytes }) {
  return multer({
    storage: multer.diskStorage({
      destination: TMP_DIR,
      filename: (req, file, cb) => cb(null, crypto.randomUUID()),
    }),
    limits: { fileSize: maxBytes, files: 1 },
  });
}

module.exports = {
  STORAGE_DIR,
  absPath,
  mediaUrl,
  decodeName,
  safeFileName,
  moveInto,
  removeKey,
  removeDirOf,
  removeTmp,
  readHead,
  uploader,
};
