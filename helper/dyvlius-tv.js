// Помічник «Дивлюсь»: міст до телевізорів (LG тут, решта марок — dyvlius-devices.js) і роздача своїх відеофайлів на ТВ.
// Розширення в Chrome не завжди може само з'єднатися з ТВ (Chrome блокує самопідписаний сертифікат телевізора),
// тому надсилає команди сюди, а цей процес говорить з ТВ напряму.
// Команди приймаються ТІЛЬКИ від розширень Chrome (заголовок Origin: chrome-extension://…), сайти сюди не достукаються.
'use strict';
const net = require('net'), tls = require('tls'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const VERSION = '2.1';
let UPD = null;
const DIR = process.env.DYVLIUS_TV_DIR || __dirname;
// ключ доступу до ТВ зберігаємо поруч із програмою, а якщо туди писати не можна — у теці користувача
let FILE = path.join(DIR, 'dyvlius-tv.json');
const FILE2 = path.join(require('os').homedir(), '.dyvlius-tv.json');
let cfg = {};
for (const f of [FILE, FILE2]) { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (j && j.keys) { cfg = j; break; } if (j && !Object.keys(cfg).length) cfg = j; } catch {} }
function save() { const t = JSON.stringify(cfg, null, 1); try { fs.writeFileSync(FILE, t); } catch { try { fs.writeFileSync(FILE2, t); FILE = FILE2; } catch {} } }
// журнал у пам'яті (останні 300 рядків): розширення забирає його в файл діагностики
const LOGBUF = [];
const log = (...a) => {
  const line = new Date().toLocaleTimeString() + ' ' + a.map((x) => (typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })())).join(' ');
  LOGBUF.push(line); if (LOGBUF.length > 300) LOGBUF.shift();
  console.log(line);
};
process.on('uncaughtException', (e) => { try { log('ПОМИЛКА', e && e.stack || String(e)); } catch {} });
// телевізори інших марок (Samsung, Chromecast / Android TV, DLNA, Roku) і свої відеофайли
let DEV = null; try { DEV = require('./dyvlius-devices.js'); DEV.init({ log, cfg, save }); } catch (e) { console.log('пристрої недоступні:', e.message); }

// ---------------------------------------------------------------- мінімальний WebSocket-клієнт
function wsConnect(ip, secure, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const port = secure ? 3001 : 3000;
    const key = crypto.randomBytes(16).toString('base64');
    const sock = secure ? tls.connect({ host: ip, port, rejectUnauthorized: false, servername: '' }) : net.connect({ host: ip, port });
    const t = setTimeout(() => { sock.destroy(); reject(new Error('timeout')); }, timeout);
    let buf = Buffer.alloc(0), open = false;
    const handlers = { message: () => {}, close: () => {} };
    const ws = {
      on(ev, fn) { handlers[ev] = fn; },
      send(text) {
        const data = Buffer.from(text);
        const len = data.length;
        const head = len < 126 ? Buffer.from([0x81, 0x80 | len]) : len < 65536 ? Buffer.from([0x81, 0x80 | 126, len >> 8, len & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 0x80 | 127; b.writeBigUInt64BE(BigInt(len), 2); return b; })();
        const mask = crypto.randomBytes(4);
        const body = Buffer.alloc(len);
        for (let i = 0; i < len; i++) body[i] = data[i] ^ mask[i & 3];
        sock.write(Buffer.concat([head, mask, body]));
      },
      close() { try { sock.end(); sock.destroy(); } catch {} },
    };
    let frag = [];
    function parseFrames() {
      while (buf.length >= 2) {
        const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
        let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        const mk = masked ? buf.slice(off, off + 4) : null; if (masked) off += 4;
        if (buf.length < off + len) return;
        let payload = buf.slice(off, off + len);
        if (mk) payload = Buffer.from(payload.map((b, i) => b ^ mk[i & 3]));
        buf = buf.slice(off + len);
        if (op === 0x8) { ws.close(); return; }
        if (op === 0x9) { // ping -> pong
          const m = crypto.randomBytes(4); const pb = Buffer.from(payload.map((b, i) => b ^ m[i & 3]));
          sock.write(Buffer.concat([Buffer.from([0x8a, 0x80 | pb.length]), m, pb])); continue;
        }
        if (op === 0x1 || op === 0x2 || op === 0x0) {
          frag.push(payload);
          if (fin) { const msg = Buffer.concat(frag).toString(); frag = []; try { handlers.message(msg); } catch {} }
        }
      }
    }
    sock.on(secure ? 'secureConnect' : 'connect', () => {
      sock.write(`GET / HTTP/1.1\r\nHost: ${ip}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!open) {
        const i = buf.indexOf('\r\n\r\n');
        if (i < 0) return;
        const head = buf.slice(0, i).toString();
        buf = buf.slice(i + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) { clearTimeout(t); sock.destroy(); return reject(new Error('handshake ' + head.split('\r\n')[0])); }
        open = true; clearTimeout(t); resolve(ws);
      }
      parseFrames();
    });
    sock.on('error', (e) => { clearTimeout(t); if (!open) reject(e); else handlers.close(e); });
    sock.on('close', () => { clearTimeout(t); if (!open) reject(new Error('closed')); else handlers.close(); });
  });
}

const SIGNATURE = 'eyJhbGdvcml0aG0iOiJSU0EtU0hBMjU2Iiwia2V5SWQiOiJ0ZXN0LXNpZ25pbmctY2VydCIsInNpZ25hdHVyZVZlcnNpb24iOjF9.hrVRgjCwXVvE2OOSpDZ58hR+59aFNwYDyjQgKk3auukd7pcegmE2CzPCa0bJ0ZsRAcKkCTJrWo5iDzNhMBWRyaMOv5zWSrthlf7G128qvIlpMT0YNY+n/FaOHE73uLrS/g7swl3/qH/BGFG2Hu4RlL48eb3lLKqTt2xKHdCs6Cd4RMfJPYnzgvI4BNrFUKsjkcu+WD4OO2A27Pq1n50cMchmcaXadJhGrOqH5YmHdOCj5NSHzJYrsW0HPlpuAx/ECMeIZYDh6RMqaFM2DXzdKX9NmmyqzJ3o/0lkk/N97gfVRLW5hA29yeAwaCViZNCP8iC9aO0q9fQojoa7NQnAtw==';
const PERMS = ['LAUNCH', 'LAUNCH_WEBAPP', 'APP_TO_APP', 'CLOSE', 'TEST_OPEN', 'TEST_PROTECTED', 'CONTROL_AUDIO', 'CONTROL_DISPLAY', 'CONTROL_INPUT_JOYSTICK', 'CONTROL_INPUT_MEDIA_RECORDING', 'CONTROL_INPUT_MEDIA_PLAYBACK', 'CONTROL_INPUT_TV', 'CONTROL_POWER', 'CONTROL_TV_SCREEN', 'READ_APP_STATUS', 'READ_CURRENT_CHANNEL', 'READ_INPUT_DEVICE_LIST', 'READ_NETWORK_STATE', 'READ_RUNNING_APPS', 'READ_TV_CHANNEL_LIST', 'WRITE_NOTIFICATION_TOAST', 'READ_POWER_STATE', 'READ_COUNTRY_INFO', 'CONTROL_INPUT_TEXT', 'CONTROL_MOUSE_AND_KEYBOARD', 'READ_INSTALLED_APPS', 'READ_SETTINGS'];
const SIGNED_PERMS = ['TEST_SECURE', 'CONTROL_INPUT_TEXT', 'CONTROL_MOUSE_AND_KEYBOARD', 'READ_INSTALLED_APPS', 'READ_LGE_SDX', 'READ_NOTIFICATIONS', 'SEARCH', 'WRITE_SETTINGS', 'WRITE_NOTIFICATION_ALERT', 'CONTROL_POWER', 'READ_CURRENT_CHANNEL', 'READ_RUNNING_APPS', 'READ_UPDATE_INFO', 'UPDATE_FROM_REMOTE_APP', 'READ_LGE_TV_INPUT_EVENTS', 'READ_TV_CURRENT_TIME'];
function regPayload(signed, key) {
  const manifest = signed
    ? { manifestVersion: 1, appVersion: '1.1', permissions: PERMS, signatures: [{ signature: SIGNATURE, signatureVersion: 1 }],
      signed: { appId: 'com.lge.test', created: '20140509', localizedAppNames: { '': 'LG Remote App' }, localizedVendorNames: { '': 'LG Electronics' }, permissions: SIGNED_PERMS, serial: '2f930e2d2cfe083771f68e4fe7bb07', vendorId: 'com.lge' } }
    : { manifestVersion: 1, appVersion: '1.1', permissions: [...new Set([...PERMS, ...SIGNED_PERMS])].sort() };
  const p = { forcePairing: false, pairingType: 'PROMPT', manifest };
  if (key) p['client-key'] = key;
  return p;
}

let conn = null;
async function connect(ip) {
  if (conn && conn.ip === ip && !conn.closed) return conn;
  if (conn) { conn.ws.close(); conn = null; }
  let ws = null, lastErr, secure = null;
  for (const s of cfg.secure === false ? [false, true] : [true, false]) {
    try { ws = await wsConnect(ip, s); secure = s; break; } catch (e) { lastErr = e; log(`з'єднання ${s ? 'wss:3001' : 'ws:3000'} не вдалося:`, e.message || e); }
  }
  if (!ws) { const e = new Error('Телевізор не відповідає (' + ((lastErr && (lastErr.code || lastErr.message)) || 'connect') + ')'); e.code = 'UNREACHABLE'; throw e; }
  log(`з'єднано з ${ip} через ${secure ? 'wss:3001' : 'ws:3000'}`);
  cfg.secure = secure;
  const c = { ip, ws, pending: new Map(), n: 0, registered: false, closed: false };
  ws.on('message', (txt) => { let m; try { m = JSON.parse(txt); } catch { return; } const p = c.pending.get(m.id); if (p) p(m); });
  ws.on('close', () => { c.closed = true; if (conn === c) conn = null; for (const p of c.pending.values()) p({ type: 'error', error: 'closed' }); });
  conn = c;
  return c;
}
function send(c, msg, wait = 8000) {
  return new Promise((resolve) => {
    const id = 'm' + (++c.n); msg.id = id;
    let t = setTimeout(() => { c.pending.delete(id); resolve({ type: 'error', error: 'timeout' }); }, wait);
    c.pending.set(id, (m) => {
      if (m.type === 'response' && m.payload && m.payload.pairingType === 'PROMPT') { log('на ТВ показано запит «Дозволити»'); clearTimeout(t); t = setTimeout(() => { c.pending.delete(id); resolve({ type: 'error', error: 'timeout' }); }, 60000); return; }
      clearTimeout(t); c.pending.delete(id); resolve(m);
    });
    try { c.ws.send(JSON.stringify(msg)); } catch { clearTimeout(t); c.pending.delete(id); resolve({ type: 'error', error: 'closed' }); }
  });
}
async function register(c) {
  const key = cfg.keys && cfg.keys[c.ip];
  log(key ? 'реєстрація зі збереженим ключем' : 'перша реєстрація: ТВ спитає «Дозволити»');
  let r = await send(c, { type: 'register', payload: regPayload(true, key) }, 15000);
  if (r.type === 'error' && r.error !== 'closed') r = await send(c, { type: 'register', payload: regPayload(false, key) }, 15000);
  if (r.type !== 'registered') { const e = new Error('Телевізор не дозволив підключення (' + (r.error || r.type) + ')'); e.code = 'PAIR'; throw e; }
  cfg.keys = cfg.keys || {};
  if (r.payload && r.payload['client-key']) cfg.keys[c.ip] = r.payload['client-key'];
  cfg.ip = c.ip; save();
  if (!fs.existsSync(FILE)) log('⚠ не вдалося зберегти ключ у ' + FILE + ' — ТВ питатиме дозвіл щоразу');
  c.registered = true;
}
// кілька команд одночасно (список застосунків + запуск) не повинні реєструватися двічі — інакше ТВ щоразу питає «Дозволити»
let connP = null;
async function ready(ip) {
  while (connP) { try { await connP; } catch {} }
  if (conn && conn.ip === ip && !conn.closed && conn.registered) return conn;
  connP = (async () => { const c = await connect(ip); if (!c.registered) await register(c); return c; })();
  try { return await connP; } finally { connP = null; }
}
async function request(ip, uri, payload = {}) {
  let c = await ready(ip);
  let r = await send(c, { type: 'request', uri: 'ssap://' + uri, payload });
  if (r.type === 'error' && r.error === 'closed') { c = await ready(ip); r = await send(c, { type: 'request', uri: 'ssap://' + uri, payload }); }
  return r;
}


// ---------------------------------------------------------------- HTTP для розширення
const IP_RE = /^(10|127|172|192|169)\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const URI_RE = /^[A-Za-z0-9.\-]+(\/[A-Za-z0-9.\-_]+)+$/;
function allowed(req) { const a = String((req.socket && req.socket.remoteAddress) || ''); if (!/^(127\.|::1$|::ffff:127\.)/.test(a)) return false; return /^chrome-extension:\/\/[a-p]{32}$/.test(String(req.headers.origin || '')); }
function reply(req, res, code, obj) {
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (allowed(req)) { h['Access-Control-Allow-Origin'] = req.headers.origin; h['Access-Control-Allow-Private-Network'] = 'true'; h['Access-Control-Allow-Headers'] = 'Content-Type'; h['Access-Control-Allow-Methods'] = 'GET, POST'; }
  res.writeHead(code, h); res.end(JSON.stringify(obj));
}
// повертає true, якщо запит наш (/dyvlius/...)
function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (!url.pathname.startsWith('/dyvlius/')) return false;
  
  if (DEV && DEV.handle(req, res, url, reply, allowed)) return true;
  // ping безпечний (лише назва й версія); Chrome не додає Origin до GET-запитів розширення, тому тут перевіряємо тільки, що запит із цього ПК
  if (url.pathname === '/dyvlius/ping' && req.method === 'GET') { const a = String(req.socket.remoteAddress || ''); reply(req, res, /^(127\.|::1$|::ffff:127\.)/.test(a) && !req.headers.origin ? 200 : 403, { app: 'dyvlius-tv', v: VERSION }); return true; }
  // сторінка-підказка установщика (file://, Origin: null) питає лише одне: чи вже озвалось розширення
  
  if (!allowed(req)) { reply(req, res, 403, { error: 'forbidden' }); return true; }
  if (req.method === 'OPTIONS') { reply(req, res, 204, {}); return true; }
  
  if (url.pathname === '/dyvlius/log' && req.method === 'POST') { reply(req, res, 200, { v: VERSION, node: process.version, platform: process.platform, uptime: Math.round(process.uptime()), lines: LOGBUF.slice(-300) }); return true; }
  if (url.pathname === '/dyvlius/request' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 65536) req.destroy(); });
    req.on('end', async () => {
      let j = {}; try { j = JSON.parse(body || '{}'); } catch {}
      const ip = String(j.ip || ''), uri = String(j.uri || '');
      if (!IP_RE.test(ip)) return reply(req, res, 400, { error: 'bad ip' });
      if (!URI_RE.test(uri)) return reply(req, res, 400, { error: 'bad uri' });
      try {
        const r = await request(ip, uri, j.payload && typeof j.payload === 'object' ? j.payload : {});
        log(uri, r.type === 'error' ? 'помилка ' + r.error : (r.payload && r.payload.returnValue === false ? 'ТВ відмовив: ' + (r.payload.errorText || '') : 'ok'));
        reply(req, res, 200, { ok: r.type !== 'error', type: r.type, error: r.error, payload: r.payload || {} });
      } catch (e) { log(uri, 'помилка', e.message); reply(req, res, 200, { ok: false, code: e.code || 'ERROR', error: e.message }); }
    });
    return true;
  }
  reply(req, res, 404, { error: 'not found' });
  return true;
}

module.exports = { handle, VERSION };

// окремий запуск: node dyvlius-tv.js
if (require.main === module) {
  const http = require('http');
  const PORT = Number(process.env.DYVLIUS_TV_PORT || 47800);
  const srv = http.createServer((req, res) => { if (!handle(req, res)) { res.writeHead(404); res.end(); } });
  if (DEV) DEV.setPort(() => (srv.address() && srv.address().port) || PORT);
  // після самооновлення стара копія ще кілька секунд тримає порт — нова чекає, а не виходить
  let tries = 0;
  srv.on('error', (e) => {
    if (e.code === 'EADDRINUSE' && process.env.DYV_RESTART && tries++ < 30) { setTimeout(() => srv.listen(PORT, '0.0.0.0'), 1000); return; }
    if (e.code === 'EADDRINUSE') { console.log('Міст «Дивлюсь» уже запущений. Це вікно можна закрити.'); setTimeout(() => process.exit(0), 4000); } else { console.error(e); }
  });
  srv.on('listening', () => {  });
  srv.listen(PORT, '0.0.0.0', () => {
    console.log(`Помічник «Дивлюсь» ${VERSION} працює (порт ${PORT}).`);
    console.log('Не закривай це вікно, поки користуєшся кнопкою 📺. Можна згорнути.');
  });
}
