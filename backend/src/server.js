// =====================================================================
//  Express 서버 뼈대
//  - MongoDB 연결 (mongoose)
//  - express-session + connect-mongo (세션을 MongoDB sessions 컬렉션에 저장)
//  - 헬스체크, 로그인/로그아웃/내 정보 API (컨테이너 연동 확인용)
//  모든 API는 /api 로 시작 → Nginx 가 /api 요청을 이 컨테이너로 전달한다.
// =====================================================================
const express = require("express");
const session = require("express-session");
const MongoStore = require("connect-mongo");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const multer = require("multer");

const PORT = process.env.PORT || 4000;
const MONGO_URI =
  process.env.MONGO_URI ||
  "mongodb://app:apppass@localhost:27017/video_lecture";
const SESSION_SECRET = process.env.SESSION_SECRET || "dev-session-secret";

const app = express();
app.set("trust proxy", 1); // Nginx 뒤에서 동작
app.use(express.json());

app.use(
  session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: MongoStore.create({
      mongoUrl: MONGO_URI,
      collectionName: "sessions",
      ttl: 60 * 60 * 24, // 1일
    }),
    cookie: { httpOnly: true, sameSite: "lax", maxAge: 1000 * 60 * 60 * 24 },
  }),
);

// ---------- 헬스체크 ----------
app.get("/api/health", async (req, res) => {
  try {
    await mongoose.connection.db.admin().ping();
    res.json({ status: "ok", mongo: "connected" });
  } catch (e) {
    res.status(503).json({ status: "error", mongo: "disconnected" });
  }
});

// ---------- 인증 (예시) ----------
const users = () => mongoose.connection.db.collection("users");

app.post("/api/auth/login", async (req, res) => {
  const { loginId, password } = req.body || {};
  if (!loginId || !password)
    return res.status(400).json({ message: "loginId, password 필요" });

  const user = await users().findOne({ loginId });
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return res
      .status(401)
      .json({ message: "아이디 또는 비밀번호가 올바르지 않습니다." });
  }
  req.session.user = {
    id: user._id.toString(),
    loginId: user.loginId,
    name: user.name,
    role: user.role,
  };
  res.json(req.session.user);
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("connect.sid");
    res.json({ ok: true });
  });
});

app.get("/api/auth/me", (req, res) => {
  if (!req.session.user)
    return res.status(401).json({ message: "로그인 필요" });
  res.json(req.session.user);
});

// [최현준] Nginx auth_request 전용: /media/videos, /media/documents 요청 시 로그인 여부만 확인
//   204 → Nginx 가 파일 전달 / 401 → 차단 (썸네일·팝업 이미지는 검사하지 않음)
app.get("/api/auth/media-check", (req, res) => {
  res.status(req.session.user ? 204 : 401).end();
});

// ---------- [윤나경] 강의보기 · 이전 시청 기록 · Q&A · 파일 관리 · 팝업 ----------
app.use("/api", require("./routes/viewer"));
app.use("/api", require("./routes/qna"));
app.use("/api", require("./routes/documents"));
app.use("/api", require("./routes/popups"));
// ---------- [최현준] 메인 화면 강의 목록 ----------
app.use("/api", require("./routes/lectureList"));
// ---------- [최현준] 동영상 업로드 (HLS 변환) ----------
const videoRoutes = require("./routes/videos");
app.use("/api", videoRoutes);
// ---------- [최현준] 강의 전체 삭제 ----------
app.use("/api", require("./routes/lectureDelete"));
// ---------- [김성주] 강의 상세 ----------
app.use("/api", require("./routes/lectures"));
// [김성주] 관리자 강의 상세 및 챕터 관리
app.use("/api", require("./routes/adminCurriculum"));
// [김성주] 강의 생성 및 정보 수정
app.use("/api", require("./routes/adminLectureForm"));
// [김성주] 수강평 및 점수
app.use("/api", require("./routes/reviews"));

// ---------- 없는 API ----------
app.use("/api", (req, res) =>
  res.status(404).json({ message: "존재하지 않는 API 입니다." }),
);

// ---------- 에러 처리 ----------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const message =
      err.code === "LIMIT_FILE_SIZE"
        ? "파일 용량이 너무 큽니다."
        : `파일 업로드 오류 (${err.code})`;
    return res
      .status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400)
      .json({ message });
  }
  if (err.status) return res.status(err.status).json({ message: err.message });
  if (err.code === 121) {
    // MongoDB $jsonSchema 검증 실패
    console.error("[backend] validation failed:", JSON.stringify(err.errInfo));
    return res
      .status(400)
      .json({ message: "저장할 데이터 형식이 올바르지 않습니다." });
  }
  console.error("[backend] error:", err);
  res
    .status(500)
    .json({ message: "서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요." });
});

// ---------- 시작 ----------
mongoose
  .connect(MONGO_URI)
  .then(() => {
    console.log("[backend] MongoDB connected");
    app.listen(PORT, () => console.log(`[backend] listening on :${PORT}`));
    // 서버 재시작으로 중단된 동영상 변환 이어서 처리
    videoRoutes.resumePendingConversions().catch((e) => console.error("[video] resume", e));
  })
  .catch((err) => {
    console.error("[backend] MongoDB connection failed:", err.message);
    process.exit(1);
  });
