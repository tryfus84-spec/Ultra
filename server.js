"use strict";
// «ультра» — сервер: Express + Socket.IO + bcryptjs. Всё лежит в корне проекта.
const express = require("express"), http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const bcrypt = require("bcryptjs"), { Server } = require("socket.io");
const PORT = process.env.PORT || 3000;
// Админ-код. По умолчанию qwerty; на Render задайте свой в Environment: ADMIN_CODE
const CODE = String(process.env.ADMIN_CODE || "qwerty");
const sha = x => crypto.createHash("sha256").update(String(x)).digest(), TAG = sha(CODE).toString("hex").slice(0, 8);
const FILE = path.join(__dirname, "data.json"), UP = path.join(__dirname, "uploads");
fs.mkdirSync(UP, { recursive: true });
let DB = { users: {}, chats: {}, tokens: {}, files: {} };
try { Object.assign(DB, JSON.parse(fs.readFileSync(FILE, "utf8"))); } catch (e) { }
let tm; const save = () => { clearTimeout(tm); tm = setTimeout(() => { try { fs.writeFileSync(FILE + ".tmp", JSON.stringify(DB)); fs.renameSync(FILE + ".tmp", FILE); } catch (e) { console.error("save", e.message); } }, 1500); };
const id = () => crypto.randomBytes(8).toString("hex"), now = () => Date.now(), usr = x => DB.users[x];
const H = {}; const lim = (k, n, ms) => { const a = (H[k] = (H[k] || []).filter(t => t > now() - ms)); a.push(now()); return a.length > n; };
setInterval(() => { for (const k in H) if (!H[k].some(t => t > now() - 36e5)) delete H[k]; }, 6e5);
// Каталог подарков (цена в рубинах). 5-й элемент = эксклюзив только для админа
const GL = [["rose", "🌹", "Роза", 25], ["bear", "🧸", "Мишка", 50], ["cake", "🎂", "Торт", 100], ["tree", "🎄", "Ёлка", 100], ["snow", "⛄", "Снеговик", 150], ["rocket", "🚀", "Ракета", 250], ["santa", "🎅", "Дед Мороз", 300], ["pig", "🐷", "Свинка-модница", 400], ["uni", "🦄", "Единорог", 400], ["crown", "👑", "Корона", 800], ["suit", "🤵", "Костюм", 1200], ["car", "🏎️", "Суперкар", 1500], ["ring", "💍", "Кольцо", 3000], ["dragon", "🐉", "Дракон", 5000], ["planet", "🪐", "Планета", 8000], ["hat", "🎩", "Шапка админа", 0, 1], ["cup", "🏆", "Кубок владельца", 0, 1], ["ghost", "👻", "Призрачный рубин", 0, 1]];
const isAdm = n => !!usr(n) && usr(n).adm === TAG;
const pub = x => ({ u: x.u, name: x.name, prem: x.prem || 0, ver: x.ver || 0, fr: x.fr || 0, es: x.es || "", av: x.av || "", gifts: (x.gifts || []).slice(-24) });
const mine = x => ({ ...pub(x), rub: x.rub | 0, adm: isAdm(x.u), stk: x.stk || [], gifts: x.gifts || [] });
const FREE_FR = 10; // рамки с номером ниже — бесплатные, остальные нужен Premium

const app = express(), srv = http.createServer(app), io = new Server(srv, { maxHttpBufferSize: 1e6 });
app.disable("x-powered-by"); app.set("trust proxy", 1);
app.use((q, r, n) => { r.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "Permissions-Policy": "camera=(self), microphone=(self)" }); n(); });
app.get("/", (q, r) => r.sendFile(path.join(__dirname, "index.html")));
app.get("/health", (q, r) => r.send("ok"));

const tkUser = t => { const k = DB.tokens[t]; if (!k) return null; if (now() - k.ts > 30 * 864e5) { delete DB.tokens[t]; return null; } return usr(k.u) ? k.u : null; };
const DUMMY = bcrypt.hashSync("dummy-password", 10); // одинаковое время ответа для несуществующего логина
app.post("/api/auth", express.json({ limit: "10kb" }), async (q, r) => {
  try {
    if (lim("ip" + q.ip, 30, 6e5)) return r.status(429).json({ e: "Слишком много попыток, подождите несколько минут" });
    const b = q.body || {}, uu = String(b.u || "").toLowerCase(), p = b.p;
    if (!/^(?!.*__)[a-z0-9][a-z0-9_]{1,18}[a-z0-9]$/.test(uu) || typeof p !== "string" || p.length < 6 || p.length > 72)
      return r.status(400).json({ e: "Логин: 3–20 символов (латиница, цифры, _), пароль от 6 символов" });
    if (b.mode === "up") {
      const hash = await bcrypt.hash(p, 10);
      if (usr(uu)) return r.status(409).json({ e: "Этот логин уже занят" });
      DB.users[uu] = { u: uu, name: String(b.name || uu).trim().slice(0, 40) || uu, hash, ts: now(), rub: 500, prem: 0, ver: 0, fr: 0, es: "", av: "", gifts: [], stk: [] };
    } else {
      const X = usr(uu), ok = await bcrypt.compare(p, X ? X.hash : DUMMY);
      if (!X || !ok) return r.status(401).json({ e: "Неверный логин или пароль" });
    }
    const t = crypto.randomBytes(24).toString("hex"); DB.tokens[t] = { u: uu, ts: now() }; save(); r.json({ t, u: uu });
  } catch (e) { console.error(e); r.status(500).json({ e: "Ошибка сервера" }); }
});

const OK = /^(image\/(png|jpeg|gif|webp)|audio\/(webm|mp4|mpeg|ogg)|video\/(mp4|webm|quicktime))$/;
app.post("/upload", express.raw({ type: () => true, limit: "30mb" }), (q, r) => {
  const x = tkUser(q.headers["x-token"]), ty = String(q.headers["content-type"] || "").split(";")[0].trim();
  if (!x) return r.sendStatus(401);
  if (lim("up" + x, 30, 6e4)) return r.status(429).json({ e: "Слишком часто" });
  if (!OK.test(ty) || !Buffer.isBuffer(q.body) || !q.body.length) return r.status(415).json({ e: "Этот тип файла не поддерживается" });
  const k = id(); fs.writeFile(path.join(UP, k), q.body, err => { if (err) return r.sendStatus(500); DB.files[k] = { ty, u: x }; save(); r.json({ k }); });
});
app.get("/f/:k", (q, r) => {
  const k = q.params.k, f = /^[0-9a-f]{16}$/.test(k) && DB.files[k]; if (!f) return r.sendStatus(404);
  r.set({ "Content-Type": f.ty, "Cache-Control": "public,max-age=31536000,immutable" }); r.sendFile(path.join(UP, k));
});

io.use((s, n) => { const x = tkUser(s.handshake.auth && s.handshake.auth.t); if (!x) return n(new Error("auth")); s.data.u = x; n(); });
const on = new Map(), emitU = (x, ev, d) => (on.get(x) || []).forEach(i => io.to(i).emit(ev, d));
const mem = c => (c === "all" || c === "community") ? null : c.startsWith("fav_") ? [c.slice(4)] : c.split("__");
const can = (x, c) => { if (typeof c !== "string") return false; if (c === "all" || c === "community" || c === "fav_" + x) return true; const p = c.split("__"); return p.length === 2 && p[0] < p[1] && !!usr(p[0]) && !!usr(p[1]) && p.includes(x); };
const toChat = (c, ev, d) => { const m = mem(c); m ? m.forEach(x => emitU(x, ev, d)) : io.emit(ev, d); };
const dm = (a, b) => [a, b].sort().join("__");
const sync = x => { const X = usr(x); if (!X) return; emitU(x, "me", mine(X)); io.emit("user", pub(X)); };
const push = m => { const a = (DB.chats[m.c] = DB.chats[m.c] || []); a.push(m); if (a.length > 1000) a.shift(); save(); toChat(m.c, "msg", m); };
const fn = f => typeof f === "function" ? f : () => { };

io.on("connection", s => {
  const me = s.data.u; if (!on.has(me)) on.set(me, new Set()); on.get(me).add(s.id); io.emit("online", [...on.keys()]);
  s.emit("hello", { me: mine(usr(me)), users: Object.values(DB.users).map(pub), online: [...on.keys()], gl: GL });
  const rl = () => lim("s" + s.id, 40, 1e4);

  s.on("hist", (c, cb) => { if (typeof cb === "function" && can(me, c)) cb((DB.chats[c] || []).slice(-120)); });
  s.on("msg", (d, cb) => {
    cb = fn(cb); if (!d || !can(me, d.c) || rl()) return cb({ e: "Не отправлено" });
    if (d.c === "community" && !isAdm(me)) return cb({ e: "В Ультра Комьюнити пишет только админ" });
    const t = ["text", "stk", "img", "voice"].includes(d.t) ? d.t : "text", k = /^[0-9a-f]{16}$/.test(d.k || "") && DB.files[d.k] ? d.k : "";
    const x = String(d.x || "").slice(0, 4000); if (t === "text" && !x.trim()) return cb({ e: "Пусто" });
    push({ id: id(), c: d.c, u: me, n: usr(me).name, t, x, k, e: String(d.e || "").slice(0, 8), ts: now(), tm: [10, 60, 3600, 86400].includes(d.tm) ? d.tm : 0, rx: {}, seen: [] }); cb({ ok: 1 });
  });
  s.on("del", d => { // удалить может автор или админ
    if (!d || !can(me, d.c)) return; const m = (DB.chats[d.c] || []).find(x => x.id === d.id);
    if (!m || m.del || (m.u !== me && !isAdm(me))) return; m.del = 1; m.x = ""; m.k = ""; save(); toChat(d.c, "del", { c: d.c, id: d.id });
  });
  s.on("seen", c => { // «прочитано»
    if (!can(me, c)) return; let ch = 0;
    (DB.chats[c] || []).forEach(m => { if (m.u !== me && !m.del && !m.seen.includes(me)) { m.seen.push(me); ch = 1; } });
    if (ch) { save(); toChat(c, "seen", { c, u: me }); }
  });
  s.on("react", d => {
    if (!d || !can(me, d.c) || rl()) return; const m = (DB.chats[d.c] || []).find(x => x.id === d.id), e = String(d.e || "");
    if (!m || m.del || !/^\S{1,12}$/.test(e)) return; const a = new Set(m.rx[e] || []); a.has(me) ? a.delete(me) : a.add(me);
    if (a.size) m.rx[e] = [...a]; else delete m.rx[e]; save(); toChat(d.c, "rx", { c: d.c, id: d.id, rx: m.rx });
  });
  s.on("typing", c => { if (can(me, c) && !lim("t" + s.id, 6, 1e4)) toChat(c, "typing", { c, u: me }); });
  s.on("profile", d => {
    const X = usr(me); if (!d || typeof d !== "object") return; const pr = X.prem > now();
    if (typeof d.name === "string" && d.name.trim()) X.name = d.name.trim().slice(0, 40);
    if (typeof d.av === "string") X.av = d.av.slice(0, 8);
    if (Number.isInteger(d.fr) && d.fr >= 0 && d.fr < 64 && (d.fr < FREE_FR || pr)) X.fr = d.fr;
    if (typeof d.es === "string" && (pr || !d.es)) X.es = d.es.slice(0, 12);
    save(); sync(me);
  });
  s.on("stk", d => { // свои стикеры (PNG/JPG/GIF/WebP, анимированные тоже)
    const X = usr(me); if (!d) return; const f = DB.files[d.add];
    if (d.add && f && f.u === me && /^image\//.test(f.ty) && X.stk.length < 60 && !X.stk.includes(d.add)) X.stk.push(d.add);
    if (d.del) X.stk = X.stk.filter(x => x !== d.del); save(); sync(me);
  });
  s.on("buy", (d, cb) => { // купить подарок: другу или себе
    cb = fn(cb); const g = GL.find(x => x[0] === (d && d.g)), to = String((d && d.to) || me).toLowerCase(), T = usr(to), X = usr(me);
    if (!g || !T) return cb({ e: "Подарок или получатель не найден" }); if (g[4] && !isAdm(me)) return cb({ e: "Этот подарок только для админа" });
    if (X.rub < g[3]) return cb({ e: "Не хватает рубинов" });
    X.rub -= g[3]; T.gifts.push({ g: g[0], e: g[1], n: g[2], f: me, ts: now() }); if (T.gifts.length > 200) T.gifts.shift();
    if (to !== me) push({ id: id(), c: dm(me, to), u: me, n: X.name, t: "gift", x: g[2] + " · " + g[3], e: g[1], ts: now(), tm: 0, rx: {}, seen: [] });
    save(); sync(me); sync(to); cb({ ok: 1 });
  });
  s.on("prem", cb => { cb = fn(cb); const X = usr(me); if (X.rub < 1000) return cb({ e: "Нужно 1000 рубинов" }); X.rub -= 1000; X.prem = Math.max(now(), X.prem || 0) + 30 * 864e5; save(); sync(me); cb({ ok: 1 }); });
  s.on("bonus", cb => { cb = fn(cb); const X = usr(me); if (now() - (X.bn || 0) < 864e5) return cb({ e: "Бонус уже получен, приходите завтра" }); X.bn = now(); X.rub += 100; save(); sync(me); cb({ ok: 1 }); });

  s.on("admin", (code, cb) => { // ввод админ-кода в профиле
    cb = fn(cb); if (lim("adm" + me, 5, 6e4)) return cb({ e: "Слишком много попыток, подождите минуту" });
    const ok = typeof code === "string" && code.length < 200 && crypto.timingSafeEqual(sha(code), sha(CODE));
    if (ok) { usr(me).adm = TAG; save(); sync(me); } cb(ok ? { ok: 1 } : { e: "Неверный код" });
  });
  s.on("adm", (d, cb) => { // все админ-операции проверяются тут, на сервере
    cb = fn(cb); if (!isAdm(me) || !d) return cb({ e: "Нет доступа" });
    const T = usr(String(d.u || me).toLowerCase()); if (!T) return cb({ e: "Пользователь не найден" });
    if (d.op === "del") {
      if (T.u === me) return cb({ e: "Себя удалить нельзя" });
      delete DB.users[T.u]; for (const k in DB.tokens) if (DB.tokens[k].u === T.u) delete DB.tokens[k];
      Object.values(DB.chats).forEach(a => a.forEach(m => { if (m.u === T.u) { m.del = 1; m.x = ""; m.k = ""; } }));
      emitU(T.u, "kicked"); (on.get(T.u) || []).forEach(i => { const x = io.sockets.sockets.get(i); x && x.disconnect(true); });
      io.emit("gone", T.u); save(); return cb({ ok: 1 });
    }
    if (d.op === "prem") T.prem = Math.max(now(), T.prem || 0) + Math.max(1, Math.min(3650, Math.trunc(+d.v) || 30)) * 864e5;
    else if (d.op === "rub") T.rub = Math.max(0, Math.min(1e12, (T.rub | 0) + Math.trunc(+d.v || 0)));
    else if (d.op === "gift") { const g = GL.find(x => x[0] === d.g); if (!g) return cb({ e: "Нет такого подарка" }); T.gifts.push({ g: g[0], e: g[1], n: g[2], f: me, ts: now() }); }
    else if (d.op === "ver") T.ver = d.v ? 1 : 0;
    else return cb({ e: "Неизвестная операция" });
    save(); sync(T.u); cb({ ok: 1 });
  });

  ["call-user", "make-answer", "ice-candidate", "reject-call", "end-call"].forEach(ev => s.on(ev, d => { // сигналинг WebRTC
    if (!d || typeof d.to !== "string" || d.to === me || !usr(d.to) || JSON.stringify(d).length > 30000) return;
    if (ev === "call-user" && !(on.get(d.to) || []).size) return s.emit("reject-call", { from: d.to, why: "offline" });
    emitU(d.to, ev, { ...d, from: me, name: usr(me).name });
  }));

  s.on("disconnect", () => { const a = on.get(me); if (a) { a.delete(s.id); if (!a.size) on.delete(me); } io.emit("online", [...on.keys()]); });
});

// самоудаляющиеся сообщения (таймер)
setInterval(() => {
  const t = now(); let ch = 0;
  for (const [c, a] of Object.entries(DB.chats)) a.forEach(m => { if (!m.del && m.tm && t > m.ts + m.tm * 1000) { m.del = 1; m.x = ""; m.k = ""; ch = 1; toChat(c, "del", { c, id: m.id }); } });
  if (ch) save();
}, 5000);
process.on("unhandledRejection", e => console.error("unhandled", e));
srv.listen(PORT, () => console.log("ultra messenger: порт " + PORT));
