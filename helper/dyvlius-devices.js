// Телевізори всіх марок у домашній мережі: пошук і керування з Помічника «Дивлюсь».
//   Chromecast / Android TV / Google TV ...... протокол Cast (TLS :8009)
//   Samsung (Tizen, 2016+) ................... WebSocket :8002 / :8001, запуск застосунків і браузера
//   Sony, Philips, Hisense, TCL, Panasonic …  DLNA/UPnP (AVTransport): свої відеофайли
//   Будь-які ТВ із DIAL ...................... запуск YouTube (і Netflix) на ТВ
//   Roku ..................................... ECP :8060
//   LG webOS ................................. окремо (SSAP, dyvlius-tv.js і розширення); тут лише знаходимо
// Свої відеофайли ТВ забирає з цього ПК за посиланням з випадковим токеном (живе 12 год).
'use strict';
const dgram = require('dgram'), http = require('http'), https = require('https'), net = require('net'), tls = require('tls');
const crypto = require('crypto'), fs = require('fs'), path = require('path'), os = require('os');

let log = () => {}, cfg = {}, save = () => {};
function init(o) { log = o.log || log; cfg = o.cfg || cfg; save = o.save || save; cfg.devices = cfg.devices || {}; cfg.samsung = cfg.samsung || {}; }

// ---------------------------------------------------------------- дрібниці
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const xmlEsc = (s) => String(s == null ? '' : s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const xmlUnesc = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&');
const tag = (xml, name) => { const m = new RegExp(`<(?:[\\w-]+:)?${name}[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i').exec(xml || ''); return m ? xmlUnesc(m[1].trim()) : ''; };
function localIPv4() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) for (const a of list || []) {
    if ((a.family === 'IPv4' || a.family === 4) && !a.internal && !/^169\.254\./.test(a.address)) out.push({ name, address: a.address, netmask: a.netmask });
  }
  return out;
}
// адреса цього ПК, яку бачить телевізор (та сама підмережа)
function lanIp(tvIp) {
  const ips = localIPv4();
  const sub = String(tvIp || '').split('.').slice(0, 3).join('.');
  return (ips.find((a) => sub && a.address.startsWith(sub + '.')) || ips.find((a) => /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(a.address)) || ips[0] || {}).address || null;
}
function request(url, o = {}) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch (e) { return reject(e); }
    const mod = u.protocol === 'https:' ? https : http;
    const body = o.body == null ? null : Buffer.isBuffer(o.body) ? o.body : Buffer.from(String(o.body));
    const headers = { 'User-Agent': 'Dyvlius/2.1', ...(o.headers || {}) };
    if (body) headers['Content-Length'] = body.length;
    const req = mod.request(u, { method: o.method || (body ? 'POST' : 'GET'), headers, timeout: o.timeout || 5000, rejectUnauthorized: o.insecure ? false : undefined }, (res) => {
      const chunks = []; let n = 0;
      res.on('data', (d) => { n += d.length; if (n < 4e6) chunks.push(d); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// ---------------------------------------------------------------- пошук: SSDP (UPnP / DLNA / DIAL / Samsung / Roku / LG)
const SSDP_ST = ['urn:schemas-upnp-org:device:MediaRenderer:1', 'urn:dial-multiscreen-org:service:dial:1', 'urn:samsung.com:device:RemoteControlReceiver:1', 'roku:ecp', 'urn:lge-com:service:webos-second-screen:1', 'ssdp:all'];
function ssdpSearch(ms = 2600) {
  return new Promise((resolve) => {
    const hits = new Map(); // location -> {ip, st:Set, server}
    const socks = [];
    const onMsg = (msg, rinfo) => {
      const txt = msg.toString();
      if (!/^HTTP\/1\.[01] 200|^NOTIFY/i.test(txt)) return;
      const h = {};
      for (const line of txt.split('\r\n').slice(1)) { const i = line.indexOf(':'); if (i > 0) h[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim(); }
      const loc = h.location; if (!loc || !/^https?:\/\//.test(loc)) return;
      const x = hits.get(loc) || { ip: rinfo.address, st: new Set(), server: h.server || '' };
      x.st.add(h.st || h.nt || ''); hits.set(loc, x);
    };
    const addrs = localIPv4().map((a) => a.address);
    for (const addr of addrs.length ? addrs : ['0.0.0.0']) {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('message', onMsg); s.on('error', () => {});
      s.bind(0, addr === '0.0.0.0' ? undefined : addr, () => {
        try { s.setMulticastTTL(4); if (addr !== '0.0.0.0') s.setMulticastInterface(addr); } catch {}
        const send = () => { for (const st of SSDP_ST) { const m = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\nUSER-AGENT: Dyvlius/2.1 UPnP/1.1\r\n\r\n`); s.send(m, 1900, '239.255.255.250', () => {}); } };
        send(); setTimeout(send, 700);
      });
      socks.push(s);
    }
    setTimeout(() => { for (const s of socks) try { s.close(); } catch {} resolve(hits); }, ms);
  });
}
// опис пристрою (XML за адресою LOCATION): назва, виробник, модель, служби; заголовок Application-URL = DIAL
async function describe(loc) {
  const r = await request(loc, { timeout: 3000 });
  if (r.status !== 200) throw new Error('HTTP ' + r.status);
  const x = r.body;
  const out = { name: tag(x, 'friendlyName'), maker: tag(x, 'manufacturer'), model: tag(x, 'modelName'), udn: tag(x, 'UDN'), dial: r.headers['application-url'] || '', services: [] };
  for (const m of x.matchAll(/<(?:\w+:)?service>([\s\S]*?)<\/(?:\w+:)?service>/gi)) {
    const type = tag(m[1], 'serviceType'), ctl = tag(m[1], 'controlURL');
    if (type && ctl) out.services.push({ type, control: new URL(ctl, loc).href });
  }
  return out;
}

// ---------------------------------------------------------------- пошук: mDNS (Chromecast, Android TV / Google TV з Chromecast built-in)
function dnsName(name) { return Buffer.concat([...name.split('.').filter(Boolean).map((p) => { const b = Buffer.from(p); return Buffer.concat([Buffer.from([b.length]), b]); }), Buffer.from([0])]); }
function readName(buf, off) {
  const parts = []; let jumped = false, end = off, guard = 0;
  while (guard++ < 128) {
    const len = buf[off];
    if (len === undefined) throw new Error('bad name');
    if (len === 0) { if (!jumped) end = off + 1; break; }
    if ((len & 0xc0) === 0xc0) { if (!jumped) end = off + 2; off = ((len & 0x3f) << 8) | buf[off + 1]; jumped = true; continue; }
    parts.push(buf.slice(off + 1, off + 1 + len).toString('utf8')); off += 1 + len;
  }
  return { name: parts.join('.'), end };
}
function parseDns(buf) {
  const qd = buf.readUInt16BE(4), an = buf.readUInt16BE(6), ns = buf.readUInt16BE(8), ar = buf.readUInt16BE(10);
  let off = 12;
  for (let i = 0; i < qd; i++) { off = readName(buf, off).end + 4; }
  const recs = [];
  for (let i = 0; i < an + ns + ar; i++) {
    const n = readName(buf, off); off = n.end;
    const type = buf.readUInt16BE(off), len = buf.readUInt16BE(off + 8); const d = off + 10; off = d + len;
    const r = { name: n.name, type };
    if (type === 12) r.ptr = readName(buf, d).name;
    else if (type === 33) { r.port = buf.readUInt16BE(d + 4); r.target = readName(buf, d + 6).name; }
    else if (type === 1) r.ip = [...buf.slice(d, d + 4)].join('.');
    else if (type === 16) { r.txt = {}; let p = d; while (p < d + len) { const l = buf[p]; const s = buf.slice(p + 1, p + 1 + l).toString('utf8'); const i = s.indexOf('='); if (i > 0) r.txt[s.slice(0, i)] = s.slice(i + 1); p += 1 + l; } }
    recs.push(r);
  }
  return recs;
}
function mdnsCast(ms = 2600) {
  return new Promise((resolve) => {
    const found = new Map(); // instance -> {ip, port, txt}
    const q = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), dnsName('_googlecast._tcp.local'), Buffer.from([0, 12, 0x80, 1])]);
    const socks = [];
    const onMsg = (msg, rinfo) => {
      let recs; try { recs = parseDns(msg); } catch { return; }
      const ips = {}; for (const r of recs) if (r.type === 1) ips[r.name] = r.ip;
      for (const r of recs) {
        if (r.type === 12 && /_googlecast/.test(r.name)) { if (!found.has(r.ptr)) found.set(r.ptr, { ip: rinfo.address, port: 8009, txt: {} }); }
      }
      for (const r of recs) {
        const x = found.get(r.name) || (/_googlecast/.test(r.name) && r.type !== 12 ? (found.set(r.name, { ip: rinfo.address, port: 8009, txt: {} }), found.get(r.name)) : null);
        if (!x) continue;
        if (r.type === 33) { x.port = r.port; if (ips[r.target]) x.ip = ips[r.target]; }
        if (r.type === 16) Object.assign(x.txt, r.txt);
      }
    };
    const addrs = localIPv4().map((a) => a.address);
    for (const addr of addrs.length ? addrs : ['0.0.0.0']) {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('message', onMsg); s.on('error', () => {});
      s.bind(0, addr === '0.0.0.0' ? undefined : addr, () => {
        try { if (addr !== '0.0.0.0') s.setMulticastInterface(addr); } catch {}
        s.send(q, 5353, '224.0.0.251', () => {}); setTimeout(() => s.send(q, 5353, '224.0.0.251', () => {}), 800);
      });
      socks.push(s);
    }
    setTimeout(() => { for (const s of socks) try { s.close(); } catch {} resolve(found); }, ms);
  });
}

// ---------------------------------------------------------------- що це за телевізор і що він уміє
function brandOf(d) {
  const s = `${d.maker} ${d.model} ${d.name} ${d.server || ''}`;
  if (/samsung/i.test(s)) return 'samsung';
  if (/\bLG\b|lge|webos/i.test(s)) return 'lg';
  if (/sony|bravia/i.test(s)) return 'sony';
  if (/philips|tp ?vision/i.test(s)) return 'philips';
  if (/hisense|vidaa/i.test(s)) return 'hisense';
  if (/tcl/i.test(s)) return 'tcl';
  if (/panasonic/i.test(s)) return 'panasonic';
  if (/xiaomi|\bmi tv|mibox|redmi/i.test(s)) return 'xiaomi';
  if (/roku/i.test(s)) return 'roku';
  if (/amazon|fire ?tv|aft/i.test(s)) return 'firetv';
  if (/google|chromecast|nvidia|shield/i.test(s)) return 'google';
  return 'other';
}
const NOT_TV = /sonos|speaker|soundbar|audio|amplifier|receiver av|router|printer|nas|synology|qnap|hue|playstation|xbox|windows media|kodi\b/i;
// можливості: media — свої відеофайли, youtube — відео YouTube, browser — сторінка в браузері ТВ, apps — застосунки кінотеатрів
function capsOf(d) {
  const c = new Set();
  if (d.cast) { c.add('media'); c.add('youtube'); c.add('apps'); }
  if (d.dlna) c.add('media');
  if (d.dial && d.dialApps && d.dialApps.includes('YouTube')) c.add('youtube');
  if (d.dial) c.add('apps');
  if (d.samsung) { c.add('youtube'); c.add('browser'); c.add('apps'); }
  if (d.roku) { c.add('media'); c.add('youtube'); c.add('apps'); }
  if (d.brand === 'lg') { c.add('media'); c.add('youtube'); c.add('browser'); c.add('apps'); }
  return [...c];
}

let scanning = null;
async function scan() {
  if (scanning) return scanning;
  scanning = (async () => {
    const [ssdp, cast] = await Promise.all([ssdpSearch(), mdnsCast()]);
    const byIp = new Map();
    const dev = (ip) => { if (!byIp.has(ip)) byIp.set(ip, { ip, name: '', maker: '', model: '', server: '' }); return byIp.get(ip); };
    await Promise.all([...ssdp.entries()].map(async ([loc, h]) => {
      const d = dev(h.ip);
      d.server = d.server || h.server;
      const st = [...h.st].join(' ');
      if (/samsung\.com:device:RemoteControlReceiver/i.test(st)) d.samsung = true;
      if (/roku:ecp/i.test(st)) d.roku = new URL(loc).origin;
      if (/lge-com:service:webos-second-screen/i.test(st)) d.lgSecond = true;
      try {
        const x = await describe(loc);
        if (x.name && (!d.name || /MediaRenderer|dial/i.test(st))) d.name = x.name;
        d.maker = d.maker || x.maker; d.model = d.model || x.model; d.udn = d.udn || x.udn;
        const av = x.services.find((s) => /AVTransport/i.test(s.type));
        if (av) d.dlna = { control: av.control };
        const rc = x.services.find((s) => /RenderingControl/i.test(s.type));
        if (rc && d.dlna) d.dlna.rendering = rc.control;
        if (x.dial) d.dial = x.dial.replace(/\/?$/, '/');
      } catch (e) { log('опис пристрою', loc, e.message); }
    }));
    for (const [inst, c] of cast.entries()) {
      const d = dev(c.ip);
      d.cast = { port: c.port || 8009 };
      d.castId = c.txt.id || inst;
      if (c.txt.fn) d.name = c.txt.fn;
      if (c.txt.md) d.model = d.model || c.txt.md;
      d.maker = d.maker || (/(chromecast|google)/i.test(c.txt.md || '') ? 'Google' : '');
    }
    // які застосунки є на ТВ за DIAL (YouTube / Netflix)
    await Promise.all([...byIp.values()].filter((d) => d.dial).map(async (d) => {
      d.dialApps = [];
      for (const app of ['YouTube', 'Netflix']) { try { const r = await request(d.dial + app, { timeout: 2000 }); if (r.status === 200) d.dialApps.push(app); } catch {} }
    }));
    // Samsung без SSDP-відповіді Remote Control: перевіряємо REST :8001
    await Promise.all([...byIp.values()].filter((d) => !d.samsung && /samsung/i.test(`${d.maker} ${d.name}`)).map(async (d) => {
      try { const r = await request(`http://${d.ip}:8001/api/v2/`, { timeout: 2000 }); if (r.status === 200) { d.samsung = true; const j = JSON.parse(r.body); if (j.device && j.device.name) d.name = d.name || j.device.name; } } catch {}
    }));
    const out = [];
    for (const d of byIp.values()) {
      d.brand = brandOf(d);
      if (!d.cast && !d.dlna && !d.dial && !d.samsung && !d.roku && d.brand !== 'lg') continue;
      if (NOT_TV.test(`${d.name} ${d.model} ${d.maker}`) && !d.cast) continue;
      d.id = d.castId || d.udn || 'ip:' + d.ip;
      d.caps = capsOf(d);
      d.name = d.name || [d.maker, d.model].filter(Boolean).join(' ') || d.ip;
      out.push(d);
    }
    const now = Date.now();
    for (const d of out) cfg.devices[d.id] = { ...d, seen: now };
    for (const [id, d] of Object.entries(cfg.devices)) if (now - (d.seen || 0) > 30 * 864e5) delete cfg.devices[id];
    save();
    log('пошук ТВ:', out.map((d) => `${d.name} [${d.brand}; ${d.caps.join(',')}] ${d.ip}`).join(' | ') || 'нічого');
    return out;
  })().finally(() => { scanning = null; });
  return scanning;
}
const pub = (d) => ({ id: d.id, name: d.name, ip: d.ip, brand: d.brand, model: d.model, maker: d.maker, caps: d.caps, paired: d.samsung ? !!cfg.samsung[d.ip] : undefined, via: [d.cast && 'cast', d.dlna && 'dlna', d.dial && 'dial', d.samsung && 'samsung', d.roku && 'roku', d.brand === 'lg' && 'lg'].filter(Boolean) });
async function getDev(id, ip) {
  if (!id && ip) { const k = Object.values(cfg.devices).find((x) => x.ip === ip); if (k) return k; if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return { id: 'ip:' + ip, ip, brand: 'lg', name: 'LG' }; }
  let d = cfg.devices[id];
  if (d) return d;
  await scan();
  d = cfg.devices[id];
  if (!d) { const e = new Error('Телевізор не знайдено в мережі. Він увімкнений?'); e.code = 'NO_DEVICE'; throw e; }
  return d;
}

// ---------------------------------------------------------------- свої відеофайли: перегляд папок і роздача телевізору
const VIDEO_EXT = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.mov': 'video/quicktime', '.avi': 'video/x-msvideo', '.ts': 'video/mp2t', '.m2ts': 'video/mp2t', '.wmv': 'video/x-ms-wmv', '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg', '.3gp': 'video/3gpp' };
const SUB_EXT = ['.srt', '.vtt'];
function fileRoots() {
  const h = os.homedir();
  const cand = [['🎬 Відео', path.join(h, 'Videos')], ['🎬 Фільми', path.join(h, 'Movies')], ['⬇️ Завантаження', path.join(h, 'Downloads')], ['🖥 Робочий стіл', path.join(h, 'Desktop')], ['📁 Документи', path.join(h, 'Documents')], ['🏠 Домашня папка', h]];
  const out = cand.filter(([, p]) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } }).map(([name, p]) => ({ name, path: p }));
  if (process.platform === 'win32') for (const l of 'CDEFGHIJKLMNOPQRSTUVWXYZ') { const p = l + ':\\'; try { fs.accessSync(p); out.push({ name: '💽 Диск ' + l + ':', path: p }); } catch {} }
  if (process.platform === 'darwin') { try { for (const v of fs.readdirSync('/Volumes')) out.push({ name: '💽 ' + v, path: path.join('/Volumes', v) }); } catch {} }
  return out;
}
function listDir(p) {
  p = path.resolve(String(p || ''));
  const st = fs.statSync(p); if (!st.isDirectory()) throw new Error('Це не папка');
  const dirs = [], files = [];
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name.startsWith('$')) continue;
    const full = path.join(p, e.name);
    if (e.isDirectory()) dirs.push({ name: e.name, path: full });
    else if (e.isFile() && VIDEO_EXT[path.extname(e.name).toLowerCase()]) {
      let size = 0, mtime = 0; try { const s = fs.statSync(full); size = s.size; mtime = s.mtimeMs; } catch {}
      files.push({ name: e.name, path: full, size, mtime, subs: SUB_EXT.some((x) => fs.existsSync(full.replace(/\.[^.]+$/, x))) });
    }
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, 'uk')); files.sort((a, b) => a.name.localeCompare(b.name, 'uk', { numeric: true }));
  const parent = path.dirname(p);
  return { path: p, parent: parent !== p ? parent : null, dirs: dirs.slice(0, 400), files: files.slice(0, 1000) };
}
const shares = new Map(); // tok -> {file, exp, mime}
function share(file) {
  const st = fs.statSync(file); if (!st.isFile()) throw new Error('Файл не знайдено');
  const mime = VIDEO_EXT[path.extname(file).toLowerCase()];
  if (!mime) throw new Error('Це не відеофайл');
  for (const [k, v] of shares) if (v.exp < Date.now()) shares.delete(k);
  const tok = crypto.randomBytes(12).toString('hex');
  shares.set(tok, { file, mime, exp: Date.now() + 12 * 3600e3 });
  let subs = null;
  for (const x of SUB_EXT) { const s = file.replace(/\.[^.]+$/, x); if (fs.existsSync(s)) { subs = s; break; } }
  return { tok, mime, name: path.basename(file), subs };
}
// субтитри .srt → WebVTT (Chromecast розуміє лише VTT)
function srtToVtt(t) { return 'WEBVTT\n\n' + String(t).replace(/^\uFEFF/, '').replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2'); }
function readSubs(file) {
  const raw = fs.readFileSync(file);
  let t = raw.toString('utf8');
  if (t.includes('\uFFFD')) { try { t = new TextDecoder('windows-1251').decode(raw); } catch {} }
  return /\.srt$/i.test(file) ? srtToVtt(t) : t;
}
// /dyvlius/f/<tok>/<назва> — сам файл для ТВ (з підтримкою перемотки, Range); /dyvlius/f/<tok>/sub.vtt — субтитри
function serveFile(req, res, url) {
  const m = url.pathname.match(/^\/dyvlius\/f\/([0-9a-f]{24})\/(.*)$/);
  const sh = m && shares.get(m[1]);
  const cors = { 'Access-Control-Allow-Origin': '*' };
  if (!sh || sh.exp < Date.now()) { res.writeHead(404, cors); res.end(); return true; }
  if (m[2] === 'sub.vtt') {
    let s = null; for (const x of SUB_EXT) { const f = sh.file.replace(/\.[^.]+$/, x); if (fs.existsSync(f)) { s = f; break; } }
    if (!s) { res.writeHead(404, cors); res.end(); return true; }
    res.writeHead(200, { ...cors, 'Content-Type': 'text/vtt; charset=utf-8' }); res.end(readSubs(s)); return true;
  }
  let st; try { st = fs.statSync(sh.file); } catch { res.writeHead(404, cors); res.end(); return true; }
  const size = st.size;
  const dlna = { 'transferMode.dlna.org': 'Streaming', 'contentFeatures.dlna.org': 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000', 'Accept-Ranges': 'bytes' };
  const rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0, end = size - 1, code = 200;
  if (rg) { if (rg[1] === '' && rg[2]) { start = Math.max(0, size - +rg[2]); } else { start = +rg[1] || 0; if (rg[2]) end = Math.min(size - 1, +rg[2]); } code = 206; }
  if (start > end || start >= size) { res.writeHead(416, { ...cors, 'Content-Range': `bytes */${size}` }); res.end(); return true; }
  const h = { ...cors, ...dlna, 'Content-Type': sh.mime, 'Content-Length': end - start + 1 };
  if (code === 206) h['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(code, h);
  if (req.method === 'HEAD') { res.end(); return true; }
  const s = fs.createReadStream(sh.file, { start, end });
  s.pipe(res); s.on('error', () => res.destroy()); res.on('close', () => s.destroy());
  return true;
}

// ---------------------------------------------------------------- DLNA / UPnP AVTransport
async function soap(control, service, action, args) {
  const body = `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="urn:schemas-upnp-org:service:${service}:1">${Object.entries(args).map(([k, v]) => `<${k}>${xmlEsc(v)}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`;
  const r = await request(control, { method: 'POST', body, timeout: 8000, headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"urn:schemas-upnp-org:service:${service}:1#${action}"` } });
  if (r.status !== 200) { const code = tag(r.body, 'errorCode'), desc = tag(r.body, 'errorDescription'); throw new Error(`ТВ відмовив (${action}: ${r.status}${code ? ' ' + code : ''}${desc ? ' ' + desc : ''})`); }
  return r.body;
}
function didl(url, mime, title, sub) {
  const pi = `http-get:*:${mime}:DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000`;
  return `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:sec="http://www.sec.co.kr/"><item id="0" parentID="-1" restricted="1"><dc:title>${xmlEsc(title || 'Дивлюсь')}</dc:title><upnp:class>object.item.videoItem.movie</upnp:class>${sub ? `<sec:CaptionInfoEx sec:type="srt">${xmlEsc(sub)}</sec:CaptionInfoEx>` : ''}<res protocolInfo="${pi}">${xmlEsc(url)}</res></item></DIDL-Lite>`;
}
async function dlnaPlay(d, url, mime, title, sub) {
  const c = d.dlna.control;
  try { await soap(c, 'AVTransport', 'Stop', { InstanceID: 0 }); } catch {}
  await soap(c, 'AVTransport', 'SetAVTransportURI', { InstanceID: 0, CurrentURI: url, CurrentURIMetaData: didl(url, mime, title, sub) });
  await sleep(400);
  await soap(c, 'AVTransport', 'Play', { InstanceID: 0, Speed: 1 });
}
async function dlnaCtl(d, cmd) {
  const c = d.dlna.control;
  if (cmd === 'pause') return soap(c, 'AVTransport', 'Pause', { InstanceID: 0 });
  if (cmd === 'play') return soap(c, 'AVTransport', 'Play', { InstanceID: 0, Speed: 1 });
  if (cmd === 'stop') return soap(c, 'AVTransport', 'Stop', { InstanceID: 0 });
}

// ---------------------------------------------------------------- Cast (Chromecast, Android TV / Google TV)
const NS = { conn: 'urn:x-cast:com.google.cast.tp.connection', beat: 'urn:x-cast:com.google.cast.tp.heartbeat', recv: 'urn:x-cast:com.google.cast.receiver', media: 'urn:x-cast:com.google.cast.media', yt: 'urn:x-cast:com.google.youtube.mdx' };
const APP = { media: 'CC1AD845', youtube: '233637DE', netflix: 'CA5E8412' };
function varint(n) { const out = []; do { let b = n & 0x7f; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); }
function pbStr(f, s) { const b = Buffer.from(s, 'utf8'); return Buffer.concat([varint((f << 3) | 2), varint(b.length), b]); }
function pbInt(f, v) { return Buffer.concat([varint(f << 3), varint(v)]); }
function castEncode(src, dst, ns, payload) {
  const msg = Buffer.concat([pbInt(1, 0), pbStr(2, src), pbStr(3, dst), pbStr(4, ns), pbInt(5, 0), pbStr(6, JSON.stringify(payload))]);
  const len = Buffer.alloc(4); len.writeUInt32BE(msg.length); return Buffer.concat([len, msg]);
}
function castDecode(buf) {
  const o = {}; let i = 0;
  const rv = () => { let r = 0, s = 1, b; do { b = buf[i++]; r += (b & 0x7f) * s; s *= 128; } while (b & 0x80); return r; };
  while (i < buf.length) {
    const key = rv(), f = key >> 3, w = key & 7;
    if (w === 0) o[f] = rv();
    else if (w === 2) { const l = rv(); o[f] = buf.slice(i, i + l); i += l; }
    else break;
  }
  return { src: o[2] ? o[2].toString() : '', dst: o[3] ? o[3].toString() : '', ns: o[4] ? o[4].toString() : '', data: o[6] ? o[6].toString() : '' };
}
const castConns = new Map(); // ip -> conn
function castConnect(ip, port = 8009) {
  const old = castConns.get(ip);
  if (old && !old.closed) return Promise.resolve(old);
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: ip, port, rejectUnauthorized: false, timeout: 6000 });
    const c = { ip, sock, closed: false, waiters: [], rid: 1, last: Date.now(), joined: new Set(), listeners: [] };
    let buf = Buffer.alloc(0);
    c.send = (dst, ns, payload, src = 'sender-0') => { c.last = Date.now(); sock.write(castEncode(src, dst, ns, payload)); };
    c.req = (dst, ns, payload, match, ms = 10000) => new Promise((ok, no) => {
      const requestId = c.rid++;
      const w = { match: (m) => (m.requestId === requestId || (match && match(m))), ok, no };
      w.t = setTimeout(() => { c.waiters = c.waiters.filter((x) => x !== w); no(new Error('ТВ не відповів (' + (payload.type || '') + ')')); }, ms);
      c.waiters.push(w);
      c.send(dst, ns, { ...payload, requestId });
    });
    c.wait = (match, ms = 10000) => new Promise((ok, no) => { const w = { match, ok, no }; w.t = setTimeout(() => { c.waiters = c.waiters.filter((x) => x !== w); no(new Error('ТВ не відповів')); }, ms); c.waiters.push(w); });
    c.join = (dst) => { if (!c.joined.has(dst)) { c.send(dst, NS.conn, { type: 'CONNECT', userAgent: 'Dyvlius' }); c.joined.add(dst); } };
    c.close = () => { if (c.closed) return; c.closed = true; clearInterval(c.beat); try { sock.end(); sock.destroy(); } catch {} castConns.delete(ip); for (const w of c.waiters) { clearTimeout(w.t); w.no(new Error('з’єднання закрито')); } c.waiters = []; };
    sock.on('secureConnect', () => {
      sock.setTimeout(0);
      c.join('receiver-0');
      c.beat = setInterval(() => { try { c.send('receiver-0', NS.beat, { type: 'PING' }); } catch {} if (Date.now() - c.last > 30 * 60e3) c.close(); }, 5000);
      castConns.set(ip, c); resolve(c);
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0); if (buf.length < 4 + len) break;
        const m = castDecode(buf.slice(4, 4 + len)); buf = buf.slice(4 + len);
        let j = {}; try { j = JSON.parse(m.data); } catch {}
        if (m.ns === NS.beat && j.type === 'PING') { c.send(m.src, NS.beat, { type: 'PONG' }, m.dst); continue; }
        for (const fn of c.listeners) try { fn(m, j); } catch {}
        for (const w of [...c.waiters]) if (w.match(j, m)) { clearTimeout(w.t); c.waiters = c.waiters.filter((x) => x !== w); w.ok(j); }
      }
    });
    sock.on('timeout', () => { if (!castConns.has(ip)) { sock.destroy(); reject(new Error('Chromecast не відповідає')); } });
    sock.on('error', (e) => { if (!castConns.has(ip)) reject(e); c.close(); });
    sock.on('close', () => c.close());
  });
}
// запустити застосунок на Cast-пристрої (або взяти вже запущений) → transportId, sessionId
async function castApp(c, appId) {
  const st = await c.req('receiver-0', NS.recv, { type: 'GET_STATUS' }, null, 6000);
  let app = ((st.status && st.status.applications) || []).find((a) => a.appId === appId);
  if (!app) {
    const r = await c.req('receiver-0', NS.recv, { type: 'LAUNCH', appId }, (j) => j.type === 'RECEIVER_STATUS' && ((j.status && j.status.applications) || []).some((a) => a.appId === appId), 20000);
    if (r.type === 'LAUNCH_ERROR') throw new Error('ТВ не запустив застосунок: ' + (r.reason || ''));
    app = r.status.applications.find((a) => a.appId === appId);
  }
  if (!app || !app.transportId) throw new Error('ТВ не запустив застосунок');
  c.join(app.transportId);
  return app;
}
async function castPlay(d, url, mime, title, subUrl) {
  const c = await castConnect(d.ip, d.cast.port);
  const app = await castApp(c, APP.media);
  const media = { contentId: url, contentUrl: url, streamType: 'BUFFERED', contentType: mime === 'video/x-matroska' ? 'video/mp4' : mime, metadata: { metadataType: 0, title: title || 'Дивлюсь' } };
  if (subUrl) media.tracks = [{ trackId: 1, type: 'TEXT', trackContentId: subUrl, trackContentType: 'text/vtt', name: 'Субтитри', subtype: 'SUBTITLES', language: 'uk' }];
  const r = await c.req(app.transportId, NS.media, { type: 'LOAD', sessionId: app.sessionId, media, autoplay: true, currentTime: 0, ...(subUrl ? { activeTrackIds: [1] } : {}) }, null, 20000);
  if (r.type === 'LOAD_FAILED' || r.type === 'INVALID_REQUEST') throw new Error('Телевізор не зміг відкрити відео (формат не підтримується?)');
  const ms = (r.status || [])[0];
  c.media = { transportId: app.transportId, mediaSessionId: ms && ms.mediaSessionId };
}
async function castCtl(d, cmd) {
  const c = await castConnect(d.ip, d.cast.port);
  if (cmd === 'stop' && !c.media) { await c.req('receiver-0', NS.recv, { type: 'STOP' }, null, 6000).catch(() => {}); return; }
  if (!c.media) { const app = await castApp(c, APP.media); const st = await c.req(app.transportId, NS.media, { type: 'GET_STATUS' }, null, 6000); const ms = (st.status || [])[0]; c.media = { transportId: app.transportId, mediaSessionId: ms && ms.mediaSessionId }; }
  const type = { pause: 'PAUSE', play: 'PLAY', stop: 'STOP' }[cmd];
  await c.req(c.media.transportId, NS.media, { type, mediaSessionId: c.media.mediaSessionId }, (j) => j.type === 'MEDIA_STATUS', 8000);
  if (cmd === 'stop') c.media = null;
}
// YouTube на Cast: запускаємо застосунок YouTube, беремо screenId і ставимо відео через YouTube Lounge
async function castYoutube(d, videoId, t = 0) {
  const c = await castConnect(d.ip, d.cast.port);
  const app = await castApp(c, APP.youtube);
  try { await castLounge(c, app, videoId, t); } catch (e) { e.launched = true; throw e; }
}
async function castLounge(c, app, videoId, t) {
  let screenId = '';
  for (let i = 0; i < 3 && !screenId; i++) {
    c.send(app.transportId, NS.yt, { type: 'getMdxSessionStatus' });
    const j = await c.wait((x) => x.type === 'mdxSessionStatus', 6000).catch(() => null);
    screenId = j && j.data && j.data.screenId;
  }
  if (!screenId) throw new Error('YouTube на ТВ не відповів');
  const tk = await request('https://www.youtube.com/api/lounge/pairing/get_lounge_token_batch', { method: 'POST', body: 'screen_ids=' + encodeURIComponent(screenId), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 8000 });
  const token = ((JSON.parse(tk.body).screens || [])[0] || {}).loungeToken;
  if (!token) throw new Error('YouTube не дав доступу до ТВ');
  const id = crypto.randomUUID();
  const H = { 'Content-Type': 'application/x-www-form-urlencoded', 'X-YouTube-LoungeId-Token': token, Origin: 'https://www.youtube.com' };
  const base = 'https://www.youtube.com/api/lounge/bc/bind';
  const form = (o) => Object.entries(o).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
  const b1 = await request(`${base}?RID=1&VER=8&CVER=1`, { method: 'POST', headers: H, timeout: 8000, body: form({ device: 'REMOTE_CONTROL', id, name: 'Дивлюсь', 'mdx-version': 3, pairing_type: 'cast', app: 'android-phone-13.14.55' }) });
  const sid = (b1.body.match(/"c","(.*?)",/) || [])[1], gs = (b1.body.match(/"S","(.*?)"]/) || [])[1];
  if (!sid || !gs) throw new Error('YouTube не прийняв підключення до ТВ');
  const r = await request(`${base}?SID=${encodeURIComponent(sid)}&gsessionid=${encodeURIComponent(gs)}&RID=2&VER=8&CVER=1`, { method: 'POST', headers: H, timeout: 8000, body: form({ count: 1, req0__sc: 'setPlaylist', req0__videoId: videoId, req0__currentTime: t || 0, req0__currentIndex: -1, req0__audioOnly: 'false', req0__listId: '' }) });
  if (r.status !== 200) throw new Error('YouTube відповів ' + r.status);
}

// ---------------------------------------------------------------- DIAL (YouTube / Netflix на більшості Smart TV і Android TV)
async function dialLaunch(d, app, body) {
  const r = await request(d.dial + app, { method: 'POST', body: body || '', timeout: 8000, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  if (r.status !== 201 && r.status !== 200) throw new Error(`ТВ не запустив ${app} (${r.status})`);
}

// ---------------------------------------------------------------- Samsung Tizen (2016+)
const SAMSUNG_APPS = { youtube: '111299001912', netflix: '11101200001', primevideo: '3201512006785', disneyplus: '3201901017640', appletv: '3201807016597', megogo: '3201506003071', browser: 'org.tizen.browser' };
function wsOpen(host, port, pathq, secure, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = secure ? tls.connect({ host, port, rejectUnauthorized: false, servername: '' }) : net.connect({ host, port });
    const t = setTimeout(() => { sock.destroy(); reject(new Error('timeout')); }, timeout);
    let buf = Buffer.alloc(0), open = false; const h = { message: () => {}, close: () => {} };
    const ws = {
      on(ev, fn) { h[ev] = fn; },
      send(text) { const data = Buffer.from(text); const len = data.length; const head = len < 126 ? Buffer.from([0x81, 0x80 | len]) : len < 65536 ? Buffer.from([0x81, 0xfe, len >> 8, len & 255]) : null; if (!head) return; const mask = crypto.randomBytes(4); sock.write(Buffer.concat([head, mask, Buffer.from(data.map((b, i) => b ^ mask[i & 3]))])); },
      close() { try { sock.end(); sock.destroy(); } catch {} },
    };
    const frames = () => {
      while (buf.length >= 2) {
        const op = buf[0] & 0x0f; let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + len) return;
        const p = buf.slice(off, off + len); buf = buf.slice(off + len);
        if (op === 0x8) { ws.close(); return; }
        if (op === 0x1) try { h.message(p.toString()); } catch {}
      }
    };
    sock.on(secure ? 'secureConnect' : 'connect', () => sock.write(`GET ${pathq} HTTP/1.1\r\nHost: ${host}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!open) { const i = buf.indexOf('\r\n\r\n'); if (i < 0) return; const head = buf.slice(0, i).toString(); buf = buf.slice(i + 4); if (!/^HTTP\/1\.1 101/.test(head)) { clearTimeout(t); sock.destroy(); return reject(new Error(head.split('\r\n')[0])); } open = true; clearTimeout(t); resolve(ws); }
      frames();
    });
    sock.on('error', (e) => { clearTimeout(t); if (!open) reject(e); else h.close(e); });
    sock.on('close', () => { clearTimeout(t); if (!open) reject(new Error('closed')); else h.close(); });
  });
}
// з'єднання з Samsung: на ТВ з'являється запит «Дозволити» (один раз), ключ запам'ятовуємо
async function samsungSession(d, wait = 30000) {
  const name = Buffer.from('Дивлюсь').toString('base64');
  const tok = cfg.samsung[d.ip] || '';
  let ws = null, secure = true;
  try { ws = await wsOpen(d.ip, 8002, `/api/v2/channels/samsung.remote.control?name=${encodeURIComponent(name)}${tok ? '&token=' + tok : ''}`, true); }
  catch (e) { log('samsung wss:8002', e.message); secure = false; ws = await wsOpen(d.ip, 8001, `/api/v2/channels/samsung.remote.control?name=${encodeURIComponent(name)}`, false); }
  const ready = await new Promise((ok) => {
    const t = setTimeout(() => ok({ err: 'На телевізорі не натиснули «Дозволити»' }), wait);
    ws.on('message', (m) => { let j = {}; try { j = JSON.parse(m); } catch {} if (j.event === 'ms.channel.connect') { clearTimeout(t); ok(j); } else if (j.event === 'ms.channel.unauthorized') { clearTimeout(t); ok({ err: 'Телевізор відхилив підключення. Дозволь «Дивлюсь» у налаштуваннях ТВ: Загальні → Диспетчер зовнішніх пристроїв → Диспетчер підключення пристроїв.' }); } });
    ws.on('close', () => { clearTimeout(t); ok({ err: 'Телевізор закрив з’єднання' }); });
  });
  if (ready.err) { ws.close(); const e = new Error(ready.err); e.code = 'SAMSUNG_AUTH'; throw e; }
  const nt = ready.data && ready.data.token;
  if (nt && nt !== tok) { cfg.samsung[d.ip] = nt; save(); }
  else if (!tok && secure === false) { cfg.samsung[d.ip] = 'ws8001'; save(); }
  return ws;
}
async function samsungLaunch(d, appId, meta, type) {
  // спершу WebSocket (передає посилання / відео), а якщо ТВ старий чи не пустив — REST :8001 (лише запуск)
  try {
    const ws = await samsungSession(d);
    ws.send(JSON.stringify({ method: 'ms.channel.emit', params: { event: 'ed.apps.launch', to: 'host', data: { appId, action_type: type || (appId === SAMSUNG_APPS.browser ? 'NATIVE_LAUNCH' : 'DEEP_LINK'), metaTag: meta || '' } } }));
    await sleep(700); ws.close();
    return;
  } catch (e) {
    if (e.code === 'SAMSUNG_AUTH') throw e;
    log('samsung ws', e.message, '→ REST');
  }
  const r = await request(`http://${d.ip}:8001/api/v2/applications/${appId}`, { method: 'POST', body: '', timeout: 6000 });
  if (r.status !== 200) throw new Error('Samsung не запустив застосунок (' + r.status + ')');
}

// ---------------------------------------------------------------- Roku (ECP)
async function rokuPost(d, p) { const r = await request(d.roku + p, { method: 'POST', body: '', timeout: 6000 }); if (r.status >= 300) throw new Error('Roku відповів ' + r.status); }

// ---------------------------------------------------------------- дії
// свій відеофайл на ТВ
async function playFile(d, file, title) {
  const sh = share(file);
  const ip = lanIp(d.ip);
  if (!ip) throw new Error('Цей комп’ютер не в мережі');
  const port = PORT();
  const base = `http://${ip}:${port}/dyvlius/f/${sh.tok}/`;
  const url = base + encodeURIComponent(sh.name.replace(/[^\w.\- ]+/g, '_'));
  const subUrl = sh.subs ? base + 'sub.vtt' : null;
  title = title || sh.name.replace(/\.[^.]+$/, '');
  log('файл на ТВ:', d.name, sh.name, sh.mime);
  return playUrl(d, url, sh.mime, title, subUrl);
}
async function playUrl(d, url, mime, title, subUrl) {
  const errs = [];
  if (d.cast) { try { await castPlay(d, url, mime, title, subUrl); return { ok: true, via: 'cast' }; } catch (e) { errs.push('Cast: ' + e.message); } }
  if (d.dlna) { try { await dlnaPlay(d, url, mime, title, subUrl); return { ok: true, via: 'dlna' }; } catch (e) { errs.push('DLNA: ' + e.message); } }
  if (d.roku) { try { await rokuPost(d, `/input/15985?t=v&u=${encodeURIComponent(url)}&videoName=${encodeURIComponent(title || '')}&videoFormat=${/mp4/.test(mime) ? 'mp4' : 'mkv'}`); return { ok: true, via: 'roku' }; } catch (e) { errs.push('Roku: ' + e.message); } }
  if (d.brand === 'lg') return { ok: false, lg: true, url, mime, title };
  throw new Error(errs.join(' · ') || 'Цей телевізор не вміє грати відео з комп’ютера');
}
async function youtube(d, v, t) {
  const errs = [];
  if (d.samsung) { try { await samsungLaunch(d, SAMSUNG_APPS.youtube, `v=${v}${t ? '&t=' + t : ''}`); return { ok: true, via: 'samsung' }; } catch (e) { errs.push('Samsung: ' + e.message); if (e.code === 'SAMSUNG_AUTH') throw e; } }
  if (d.dial && (d.dialApps || []).includes('YouTube')) { try { await dialLaunch(d, 'YouTube', `v=${v}${t ? '&t=' + t : ''}`); return { ok: true, via: 'dial' }; } catch (e) { errs.push('DIAL: ' + e.message); } }
  if (d.cast) {
    try { await castYoutube(d, v, t); return { ok: true, via: 'cast' }; }
    catch (e) { errs.push('Cast: ' + e.message); if (e.launched) return { ok: true, via: 'cast', partial: true, note: 'YouTube відкрито на ТВ, але саме відео вибрати не вдалося: знайди його пошуком на ТВ.' }; }
  }
  if (d.roku) { try { await rokuPost(d, `/launch/837?contentId=${encodeURIComponent(v)}&mediaType=movie`); return { ok: true, via: 'roku' }; } catch (e) { errs.push('Roku: ' + e.message); } }
  if (d.brand === 'lg') return { ok: false, lg: true };
  throw new Error(errs.join(' · ') || 'Цей телевізор не вміє відкривати YouTube з комп’ютера');
}
// застосунок кінотеатру (без конкретного фільму, крім YouTube і браузера)
async function launchApp(d, app, url) {
  if (d.samsung && SAMSUNG_APPS[app]) { await samsungLaunch(d, SAMSUNG_APPS[app], app === 'browser' ? url : ''); return { ok: true, via: 'samsung' }; }
  const dialName = { netflix: 'Netflix', youtube: 'YouTube' }[app];
  if (d.dial && dialName) { await dialLaunch(d, dialName, ''); return { ok: true, via: 'dial' }; }
  if (d.cast && APP[app]) { const c = await castConnect(d.ip, d.cast.port); await castApp(c, APP[app]); return { ok: true, via: 'cast' }; }
  if (d.roku) { const R = { netflix: 12, youtube: 837, primevideo: 13, disneyplus: 291097 }[app]; if (R) { await rokuPost(d, '/launch/' + R); return { ok: true, via: 'roku' }; } }
  if (d.brand === 'lg') return { ok: false, lg: true };
  const e = new Error('На цьому телевізорі «Дивлюсь» не вміє відкрити цей застосунок. Відкрий його пультом.'); e.code = 'NO_APP'; throw e;
}
async function ctl(d, cmd) {
  if (d.cast) return castCtl(d, cmd);
  if (d.dlna) return dlnaCtl(d, cmd);
  if (d.roku) return rokuPost(d, '/keypress/' + ({ pause: 'Play', play: 'Play', stop: 'Back' }[cmd] || 'Play'));
  throw new Error('Цим телевізором керуй пультом');
}

// ---------------------------------------------------------------- HTTP: /dyvlius/dev/* і /dyvlius/files/* (лише від розширення), /dyvlius/f/* (для ТВ)
let PORT = () => 47800;
function handle(req, res, url, reply, allowed) {
  if (url.pathname.startsWith('/dyvlius/f/')) return serveFile(req, res, url);
  if (!/^\/dyvlius\/(dev|files)\//.test(url.pathname)) return false;
  if (!allowed(req)) { reply(req, res, 403, { error: 'forbidden' }); return true; }
  if (req.method === 'OPTIONS') { reply(req, res, 204, {}); return true; }
  let body = '';
  req.on('data', (d) => { body += d; if (body.length > 65536) req.destroy(); });
  req.on('end', async () => {
    let j = {}; try { j = JSON.parse(body || '{}'); } catch {}
    try {
      const p = url.pathname.replace(/^\/dyvlius\//, '');
      let r;
      if (p === 'dev/scan') r = { devices: (await scan()).map(pub) };
      else if (p === 'dev/known') r = { devices: Object.values(cfg.devices).map(pub) };
      else if (p === 'files/roots') r = { roots: fileRoots(), sep: path.sep };
      else if (p === 'files/list') r = listDir(j.path || os.homedir());
      else {
        const d = await getDev(String(j.id || ''), String(j.ip || ''));
        if (p === 'dev/pair') { if (!d.samsung) throw new Error('Цей телевізор не потребує підтвердження'); const ws = await samsungSession(d, 45000); ws.close(); r = { ok: true, paired: true }; }
        else if (p === 'dev/play') r = j.file ? await playFile(d, String(j.file), j.title) : await playUrl(d, String(j.url || ''), String(j.mime || 'video/mp4'), j.title);
        else if (p === 'dev/youtube') { if (!/^[\w-]{6,20}$/.test(String(j.v || ''))) throw new Error('Погане посилання YouTube'); r = await youtube(d, String(j.v), Math.max(0, Math.floor(+j.t || 0))); }
        else if (p === 'dev/app') r = await launchApp(d, String(j.app || ''), String(j.url || ''));
        else if (p === 'dev/open') { if (!d.samsung) { const e = new Error('Браузер на цьому телевізорі відкрити не можна'); e.code = 'NO_BROWSER'; throw e; } if (!/^https?:\/\//.test(String(j.url || ''))) throw new Error('bad url'); await samsungLaunch(d, SAMSUNG_APPS.browser, String(j.url)); r = { ok: true, via: 'samsung' }; }
        else if (p === 'dev/ctl') { await ctl(d, String(j.cmd || '')); r = { ok: true }; }
        else if (p === 'dev/share') { const sh = share(String(j.file || '')); const ip = lanIp(d.ip); r = { ok: true, url: `http://${ip}:${PORT()}/dyvlius/f/${sh.tok}/${encodeURIComponent(sh.name.replace(/[^\w.\- ]+/g, '_'))}`, mime: sh.mime, name: sh.name }; }
        else { reply(req, res, 404, { error: 'not found' }); return; }
      }
      reply(req, res, 200, { ok: true, ...r });
    } catch (e) { log(url.pathname, 'помилка', e.message); reply(req, res, 200, { ok: false, code: e.code || 'ERROR', error: e.message }); }
  });
  return true;
}
function setPort(fn) { PORT = fn; }

module.exports = { init, handle, setPort, scan, share, lanIp, _test: { castEncode, castDecode, parseDns, dnsName, didl, srtToVtt, brandOf } };
