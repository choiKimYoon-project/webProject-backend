// =====================================================================
//  세션 기반 권한 체크 (express-session, req.session.user 는 server.js 로그인에서 저장)
// =====================================================================
const { toId } = require('../lib/db');

function requireLogin(req, res, next) {
  if (!req.session.user) return res.status(401).json({ message: '로그인이 필요합니다.' });
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.user) return res.status(401).json({ message: '로그인이 필요합니다.' });
  if (req.session.user.role !== 'ADMIN') return res.status(403).json({ message: '관리자만 사용할 수 있습니다.' });
  next();
}

/** 로그인 사용자의 ObjectId (비로그인이면 null) */
const currentUserId = (req) => (req.session.user ? toId(req.session.user.id) : null);

module.exports = { requireLogin, requireAdmin, currentUserId };
