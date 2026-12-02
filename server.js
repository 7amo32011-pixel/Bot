'use strict';
require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const http = require('http');
const WebSocket = require('ws');
const { Telegraf } = require('telegraf');

const required = ['BOT_TOKEN', 'JWT_SECRET', 'ADMIN_TELEGRAM_IDS'];
for (const key of required) if (!process.env[key]) { console.error(`Missing ${key} in .env`); process.exit(1); }
if (process.env.JWT_SECRET.length < 32) { console.error('JWT_SECRET must be at least 32 characters'); process.exit(1); }
const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_IDS = new Set(process.env.ADMIN_TELEGRAM_IDS.split(',').map(x => x.trim()).filter(Boolean));
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const BOTS_DIR = path.join(DATA_DIR, 'bots');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BYTES = Number(process.env.MAX_UPLOAD_MB || 10) * 1024 * 1024;
fs.mkdirSync(BOTS_DIR, { recursive: true, mode: 0o700 });

const app = express();
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: '1mb' }));
app.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true });
const processes = new Map();
const clients = new Set();

function verifyTelegramInitData(initData) {
  if (!initData || typeof initData !== 'string' || initData.length > 10_000) throw new Error('بيانات تيليجرام غير موجودة');
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) throw new Error('توقيع تيليجرام غير صالح');
  params.delete('hash');
  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate) || Math.abs(Date.now() / 1000 - authDate) > 86400) throw new Error('انتهت صلاحية بيانات الدخول');
  const dataCheckString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calculated = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  const a = Buffer.from(calculated, 'hex'); const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new Error('فشل التحقق من توقيع تيليجرام');
  const user = JSON.parse(params.get('user') || 'null');
  if (!user || !user.id || !ADMIN_IDS.has(String(user.id))) throw new Error('ليس لديك صلاحية الدخول إلى لوحة DARK');
  return user;
}
function signToken(user) { return jwt.sign({ sub: String(user.id), name: user.first_name || 'DARK', username: user.username || '' }, process.env.JWT_SECRET, { expiresIn: '8h', issuer: 'dark-host' }); }
function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  try { req.user = jwt.verify(token, process.env.JWT_SECRET, { issuer: 'dark-host' }); next(); }
  catch { res.status(401).json({ error: 'يلزم تسجيل الدخول مجدداً' }); }
}
function botDir(id) { if (!/^[a-f0-9-]{8,50}$/i.test(id)) throw new Error('معرّف بوت غير صالح'); return path.join(BOTS_DIR, id); }
function readMeta(dir) { return JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); }
function writeMeta(dir, meta) { fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), { mode: 0o600 }); }
function ownedBot(id, userId) { const dir = botDir(id); if (!fs.existsSync(dir)) return null; const meta = readMeta(dir); return meta.owner === String(userId) ? { dir, meta } : null; }
function safeName(name) { if (typeof name !== 'string' || !/^[\p{L}\p{N} _.-]{1,32}$/u.test(name.trim())) throw new Error('اسم البوت غير صالح'); return name.trim(); }
function broadcast(message) { const payload = JSON.stringify(message); for (const ws of clients) if (ws.readyState === WebSocket.OPEN) ws.send(payload); }
function emitLog(id, stream, chunk) { const line = String(chunk).replace(/\u0000/g, '').slice(0, 4000); broadcast({ type: 'log', botId: id, stream, line, at: new Date().toISOString() }); }
function getStatus(id) { const p = processes.get(id); return p && !p.child.killed ? (p.stopping ? 'stopping' : 'online') : 'offline'; }
function stopBot(id) {
  const p = processes.get(id); if (!p) return false;
  p.stopping = true;
  try { if (process.platform === 'win32') p.child.kill(); else process.kill(-p.child.pid, 'SIGTERM'); } catch {}
  const timer = setTimeout(() => { try { if (process.platform === 'win32') p.child.kill('SIGKILL'); else process.kill(-p.child.pid, 'SIGKILL'); } catch {} }, 5000);
  timer.unref();
  return true;
}
function startBot(id, userId) {
  const found = ownedBot(id, userId); if (!found) throw new Error('البوت غير موجود');
  if (processes.has(id)) throw new Error('البوت يعمل بالفعل');
  const { dir, meta } = found;
  const entry = meta.runtime === 'python' ? 'main.py' : 'index.js';
  if (!fs.existsSync(path.join(dir, entry))) throw new Error(`الملف ${entry} غير موجود`);
  const command = meta.runtime === 'python' ? (process.env.PYTHON_BIN || 'python3') : process.execPath;
  const child = spawn(command, [entry], { cwd: dir, env: { ...process.env, ...parseEnv(path.join(dir, '.env')), PORT: process.env.BOT_PORT || '0' }, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], shell: false });
  const proc = { child, stopping: false, startedAt: Date.now() }; processes.set(id, proc);
  child.stdout.on('data', d => emitLog(id, 'stdout', d));
  child.stderr.on('data', d => emitLog(id, 'stderr', d));
  child.on('error', e => { emitLog(id, 'stderr', e.message); processes.delete(id); broadcast({ type: 'status', botId: id, status: 'offline' }); });
  child.on('exit', (code, signal) => { clearTimeout(proc.killTimer); processes.delete(id); emitLog(id, 'system', `انتهت العملية: code=${code} signal=${signal}`); broadcast({ type: 'status', botId: id, status: 'offline' }); });
  broadcast({ type: 'status', botId: id, status: 'online' });
  return { pid: child.pid };
}
function parseEnv(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}
function safeFile(dir, file) {
  if (!['main.py', 'index.js'].includes(file)) throw new Error('يسمح فقط بتعديل main.py أو index.js');
  return path.join(dir, file);
}

app.post('/api/auth/telegram', (req, res) => {
  try { const user = verifyTelegramInitData(req.body?.initData); res.json({ token: signToken(user), user: { id: user.id, first_name: user.first_name, username: user.username, photo_url: user.photo_url || null } }); }
  catch (e) { res.status(403).json({ error: e.message }); }
});
app.post('/api/auth/dev', (req, res) => {
  if (process.env.DEV_AUTH !== 'true' || !process.env.DEV_ADMIN_PASSWORD || req.body?.password !== process.env.DEV_ADMIN_PASSWORD) return res.status(403).json({ error: 'تسجيل الدخول التجريبي معطل أو كلمة المرور غير صحيحة' });
  const id = [...ADMIN_IDS][0]; res.json({ token: signToken({ id, first_name: 'DARK Admin' }), user: { id, first_name: 'DARK Admin' } });
});
app.get('/api/me', auth, (req, res) => res.json({ id: req.user.sub, name: req.user.name, username: req.user.username }));
app.get('/api/bots', auth, (req, res) => {
  const bots = fs.readdirSync(BOTS_DIR, { withFileTypes: true }).filter(x => x.isDirectory()).flatMap(x => { try { const m = readMeta(path.join(BOTS_DIR, x.name)); return m.owner === req.user.sub ? [{ id: x.name, name: m.name, runtime: m.runtime, status: getStatus(x.name), createdAt: m.createdAt }] : []; } catch { return []; } });
  res.json({ bots });
});
app.post('/api/bots', auth, (req, res) => {
  try {
    const name = safeName(req.body?.name); const runtime = req.body?.runtime;
    if (!['python', 'node'].includes(runtime)) throw new Error('اختر Python أو Node.js');
    const id = crypto.randomUUID(); const dir = botDir(id); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const meta = { owner: req.user.sub, name, runtime, createdAt: new Date().toISOString() }; writeMeta(dir, meta);
    fs.writeFileSync(path.join(dir, runtime === 'python' ? 'main.py' : 'index.js'), runtime === 'python' ? 'print("DARK bot started")\n' : 'console.log("DARK bot started");\n', { mode: 0o600 });
    fs.writeFileSync(path.join(dir, '.env'), '', { mode: 0o600 }); res.status(201).json({ id, ...meta, status: 'offline' });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/bots/:id', auth, (req, res) => {
  try { const found = ownedBot(req.params.id, req.user.sub); if (!found) return res.sendStatus(404); stopBot(req.params.id); const p = processes.get(req.params.id); if (p) { p.child.once('exit', () => fs.rmSync(found.dir, { recursive: true, force: true })); } else fs.rmSync(found.dir, { recursive: true, force: true }); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/bots/:id/:action', auth, (req, res) => {
  try {
    const { id, action } = req.params; if (!ownedBot(id, req.user.sub)) return res.sendStatus(404);
    if (action === 'start') { const result = startBot(id, req.user.sub); return res.json({ ok: true, ...result }); }
    if (action === 'stop') { stopBot(id); return res.json({ ok: true }); }
    if (action === 'restart') { stopBot(id); const wait = () => { if (!processes.has(id)) { try { res.json({ ok: true, ...startBot(id, req.user.sub) }); } catch (e) { res.status(400).json({ error: e.message }); } } else setTimeout(wait, 150); }; return setTimeout(wait, 200); }
    res.status(404).json({ error: 'أمر غير معروف' });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/bots/:id/files/:file', auth, (req, res) => {
  try { const f = ownedBot(req.params.id, req.user.sub); if (!f) return res.sendStatus(404); const file = safeFile(f.dir, req.params.file); res.json({ file: req.params.file, content: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.put('/api/bots/:id/files/:file', auth, (req, res) => {
  try { const f = ownedBot(req.params.id, req.user.sub); if (!f) return res.sendStatus(404); const file = safeFile(f.dir, req.params.file); const content = req.body?.content; if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_BYTES) throw new Error('حجم الملف غير صالح'); fs.writeFileSync(file, content, { mode: 0o600 }); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/bots/:id/env', auth, (req, res) => { const f = ownedBot(req.params.id, req.user.sub); if (!f) return res.sendStatus(404); res.json({ content: fs.existsSync(path.join(f.dir, '.env')) ? fs.readFileSync(path.join(f.dir, '.env'), 'utf8') : '' }); });
app.put('/api/bots/:id/env', auth, (req, res) => { try { const f = ownedBot(req.params.id, req.user.sub); if (!f) return res.sendStatus(404); const content = req.body?.content; if (typeof content !== 'string' || Buffer.byteLength(content) > 20_000 || /\0/.test(content)) throw new Error('ملف البيئة غير صالح'); fs.writeFileSync(path.join(f.dir, '.env'), content, { mode: 0o600 }); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.get('/api/stats', auth, (req, res) => {
  const total = os.totalmem(), free = os.freemem(); const cpus = os.cpus(); const load = os.loadavg()[0];
  res.json({ cpu: Math.min(100, Math.round(load / Math.max(1, cpus.length) * 100)), ram: Math.round((total - free) / total * 100), disk: diskUsage(DATA_DIR), uptime: os.uptime(), online: [...processes.keys()].filter(id => { try { return readMeta(botDir(id)).owner === req.user.sub; } catch { return false; } }).length });
});
function diskUsage(dir) { try { let size = 0; const walk = p => { for (const x of fs.readdirSync(p, { withFileTypes: true })) { const q = path.join(p, x.name); if (x.isDirectory()) walk(q); else size += fs.statSync(q).size; } }; walk(dir); return Math.min(100, Math.round(size / (1024 ** 3) * 100)); } catch { return 0; } }

const bot = new Telegraf(BOT_TOKEN);
bot.start(ctx => ctx.reply('مرحباً بك في DARK HOST. افتح لوحة التحكم من زر التطبيق في قائمة البوت.'));
bot.catch(err => console.error('Telegram bot error:', err));
bot.launch().then(() => console.log('Telegram bot polling started')).catch(err => console.error('Telegram bot launch failed:', err.message));

server.on('upgrade', (req, socket, head) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`); if (url.pathname !== '/ws') throw new Error('bad path');
    const token = url.searchParams.get('token'); jwt.verify(token, process.env.JWT_SECRET, { issuer: 'dark-host' });
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  } catch { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); }
});
wss.on('connection', ws => {
  clients.add(ws); ws.send(JSON.stringify({ type: 'hello', at: new Date().toISOString() })); ws.on('close', () => clients.delete(ws));
});
setInterval(() => broadcast({ type: 'stats', at: new Date().toISOString(), cpu: Math.min(100, Math.round(os.loadavg()[0] / Math.max(1, os.cpus().length) * 100)), ram: Math.round((os.totalmem() - os.freemem()) / os.totalmem() * 100), online: processes.size }), 3000).unref();
server.listen(PORT, HOST, () => console.log(`DARK HOST listening on http://${HOST}:${PORT}`));
process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
function shutdown() { for (const id of processes.keys()) stopBot(id); bot.stop('SIGTERM'); server.close(() => process.exit(0)); setTimeout(() => process.exit(1), 7000).unref(); }
