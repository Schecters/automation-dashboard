// ==========================================
// 🧪 คอมเทส Thermistor จำลอง (Themister_Real ปลอม) สำหรับทดสอบหน้า Test Config — ไม่ต่อ PLC / DMM จริง
//  ตอบตามสัญญา API เดียวกับโปรแกรมจริง (D:\Themister_Test\Themister_Real\CLAUDE.md หัวข้อ Remote / Dashboard):
//    HTTPS /api/v1/status, GET|PUT /api/v1/config (X-Api-Key)
//  + heartbeat (IP / ชื่อ / Line / heartbeatSec) และส่งผลเทสจำลองทุก --test-every วินาที ไปที่ /api/chroma/ingest
//
//  ใช้: node tools/chroma-mock/mock-thermistor.mjs --port 8447 --key <API key> [--server https://localhost:5173 --station 2]
//       [--name THM-01] [--line LINE-A] [--ip 127.0.0.1] [--heartbeat-sec 60] [--test-every 20]
// ==========================================
import https from 'https';
import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]?.startsWith('--') ? 'true' : arr[i + 1] ?? 'true']] : acc), [])
);
const PORT = Number(args.port || 8447);
const API_KEY = args.key || '';
const SERVER = (args.server || '').replace(/\/+$/, '');
const STATION_ID = args.station || '';
const HB_SEC = Number(args['heartbeat-sec'] || 60);
const TEST_EVERY = Number(args['test-every'] || 20);
const DIR = path.dirname(fileURLToPath(import.meta.url));
const CERT_DIR = path.join(DIR, '.cert-thermistor');

const keyFile = path.join(CERT_DIR, 'key.pem');
const certFile = path.join(CERT_DIR, 'cert.pem');
if (!fs.existsSync(certFile)) {
  fs.mkdirSync(CERT_DIR, { recursive: true });
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-subj', '/CN=ThermistorMock',
    '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
}
const certPem = fs.readFileSync(certFile, 'utf8');
const fp = new crypto.X509Certificate(certPem).fingerprint256.replace(/:/g, '');

// ---------- เครื่องจำลอง ----------
const LINES = { 'LINE-A': ['THM', 'THM-2'], 'LINE-B': ['THM', 'PACK'] };
const MOS = { 'LINE-A': [{ mo: 'MO-A-001', model: '9UMA1158' }, { mo: 'MO-A-002', model: '9UMA2281' }], 'LINE-B': [{ mo: 'MO-B-001', model: '9UMB0001' }] };
const RECIPES = [{ id: 'R001', name: 'THM-10K' }, { id: 'R002', name: 'THM-47K' }];
const DMM = [{ id: 'usb#vid_5710&pid_3520#1', name: 'Picotest M3500A (USB)' }, { id: 'usb#vid_1698&pid_0837#2', name: 'Chroma 12061 (USB)' }];
const values = {
  plcIp: '192.168.1.30', plcPort: '502', plcSlave: '1', mn: Array.from({ length: 12 }, (_, i) => `M${3000 + i}`),
  keyenceIp: '192.168.1.99', keyencePort: '9004', dmmDevice: DMM[0].id, mesMode: 'MES', line: 'LINE-A', station: 'THM',
  mo: 'MO-A-001', mesDelaySec: '0', scanMode: 'Auto', popup: 'No Popup', recipeId: 'R001',
};
let busy = false;
let lastRun = null;
const shift = { name: 'เช้า', ok: 0, ng: 0 };

const options = () => ({
  plcSlaves: ['1', '2', '3', '4', '5'], dmmDevices: DMM, mesModes: ['MES', 'No MES'], scanModes: ['Manual', 'Auto'], popups: ['Popup', 'No Popup'],
  recipes: RECIPES, lines: Object.keys(LINES), stationsByLine: LINES, mos: MOS[values.line] || [],
});
const status = () => ({
  kind: 'thermistor', stationId: STATION_ID || null, name: args.name || 'THM-01', line: args.line || 'LINE-A', ip: args.ip || '127.0.0.1', port: PORT,
  version: 'mock-1.0', mode: values.scanMode, state: busy ? 'Testing' : 'Idle', busy,
  connected: { plc: true, keyence: values.scanMode === 'Auto', dmm: true, server: !!SERVER },
  operator: '86727533',
  mes: { mode: values.mesMode, line: values.line, station: values.station, mo: values.mo, model: (MOS[values.line] || []).find((m) => m.mo === values.mo)?.model || '', queue: 0 },
  recipe: RECIPES.find((r) => r.id === values.recipeId)?.name || '', lastRun, shift, outboxPending: outbox.length, heartbeatSec: HB_SEC,
});

// ---------- ส่งขึ้น server ----------
const outbox = [];
const addEvent = (type, data, user, source = 'WEB') => outbox.push({ id: crypto.randomUUID(), type, at: new Date().toISOString(), employeeId: user || null, source, data });
const postServer = (pathname, body) =>
  new Promise((resolve, reject) => {
    const u = new URL(`${SERVER}${pathname}`);
    const data = Buffer.from(JSON.stringify(body));
    const req = (u.protocol === 'https:' ? https : http).request(
      { host: u.hostname, port: u.port, path: u.pathname, method: 'POST', rejectUnauthorized: false,
        headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'X-Station-Id': String(STATION_ID), 'X-Api-Key': API_KEY } },
      (res) => {
        let t = '';
        res.on('data', (c) => (t += c));
        res.on('end', () => { let b = null; try { b = JSON.parse(t); } catch { /* */ } resolve({ status: res.statusCode, body: b }); });
      }
    );
    req.on('error', reject);
    req.end(data);
  });
if (SERVER) {
  setInterval(async () => {
    if (!outbox.length) return;
    try {
      const r = await postServer('/api/chroma/ingest', { events: outbox.slice(0, 100) });
      const ok = new Set(r.body?.accepted || []);
      for (let i = outbox.length - 1; i >= 0; i--) if (ok.has(outbox[i].id)) outbox.splice(i, 1);
    } catch (e) {
      console.log('ingest error', e.message);
    }
  }, 3000);
  const hb = () => postServer('/api/chroma/heartbeat', { kind: 'thermistor', version: 'mock-1.0', ip: args.ip || '127.0.0.1', port: PORT,
    name: args.name || 'THM-01', line: args.line || 'LINE-A', heartbeatSec: HB_SEC, mode: values.scanMode, state: busy ? 'Testing' : 'Idle', outboxPending: outbox.length })
    .then((r) => console.log('heartbeat', r.status)).catch((e) => console.log('heartbeat error', e.message));
  hb();
  setInterval(hb, HB_SEC * 1000);
}

// ---------- เทสจำลอง (เหมือน PLC M3031 สั่ง) ----------
const fakeTest = () => {
  busy = true;
  setTimeout(() => {
    const r1 = 10000 * (1 + (Math.random() - 0.5) * 0.06);
    const r2 = 47000 * (1 + (Math.random() - 0.5) * 0.03);
    const steps = [
      { name: 'RESIST_25C', spec: '9.5k - 10.5k Ω', measured: r1, ok: r1 >= 9500 && r1 <= 10500 },
      { name: 'RESIST_B', spec: '46k - 48k Ω', measured: r2, ok: r2 >= 46000 && r2 <= 48000 },
    ];
    const pass = steps.every((s) => s.ok);
    const sn = `SN${Date.now().toString().slice(-8)}`;
    const at = new Date().toISOString();
    lastRun = { at, sn, result: pass ? 'PASS' : 'FAIL', steps: steps.map((s) => ({ ...s, measured: `${(s.measured / 1000).toFixed(3)} kΩ` })) };
    shift[pass ? 'ok' : 'ng']++;
    const failIdx = steps.findIndex((s) => !s.ok);
    addEvent('test_run', {
      startedAt: new Date(Date.now() - 1500).toISOString(), endedAt: at, sn, result: pass ? 'PASS' : 'FAIL',
      memoryName: RECIPES.find((r) => r.id === values.recipeId)?.name, failStep: failIdx >= 0 ? failIdx + 1 : 0,
      failText: failIdx >= 0 ? `${steps[failIdx].name} NG` : null, line: values.line, station: values.station, mo: values.mo,
      steps: steps.map((s, i) => ({ stepNo: i + 1, mode: s.name, outcome: s.ok ? 'PASS' : 'FAIL', text: s.spec, mets: [{ label: 'R', unit: 'Ω', raw: String(s.measured) }], testTime: 0.6 })),
    }, '86727533', values.scanMode === 'Auto' ? 'PLC' : 'LOCAL');
    busy = false;
  }, 1500);
};
if (TEST_EVERY > 0) setInterval(() => !busy && fakeTest(), TEST_EVERY * 1000);

// ---------- HTTP ----------
const send = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};
const err = (res, code, msg) => send(res, code, { error: msg });
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { r(b ? JSON.parse(b) : {}); } catch { r(null); } }); });
const keyOk = (k) => API_KEY && k && crypto.timingSafeEqual(crypto.createHash('sha256').update(k).digest(), crypto.createHash('sha256').update(API_KEY).digest());
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const PORT_RE = /^\d{1,5}$/;

const server = https.createServer({ key: fs.readFileSync(keyFile), cert: certPem }, async (req, res) => {
  const url = new URL(req.url, 'https://x');
  const p = url.pathname.replace(/^\/api\/v1/, '');
  if (!url.pathname.startsWith('/api/v1/')) return err(res, 404, 'ไม่มี path นี้');
  if (!keyOk(req.headers['x-api-key'])) return err(res, 401, 'X-Api-Key ไม่ถูกต้อง');
  const user = req.headers['x-user'] || null;
  if (req.method === 'GET' && p === '/status') return send(res, 200, status());
  if (req.method === 'GET' && p === '/config') return send(res, 200, { values, options: options(), busy });
  if (req.method === 'PUT' && p === '/config') {
    if (busy) return err(res, 409, 'กำลังทดสอบ — แก้ค่าได้เมื่อเครื่องว่าง');
    const body = await readBody(req);
    if (!body || typeof body !== 'object') return err(res, 400, 'JSON ไม่ถูกต้อง');
    const applied = [];
    const errors = [];
    for (const [k, v] of Object.entries(body)) {
      if (!(k in values)) { errors.push({ key: k, error: 'ไม่รู้จักค่านี้' }); continue; }
      if (['plcIp', 'keyenceIp'].includes(k) && !IPV4.test(String(v))) { errors.push({ key: k, error: 'IP ไม่ถูกต้อง' }); continue; }
      if (['plcPort', 'keyencePort'].includes(k) && !PORT_RE.test(String(v))) { errors.push({ key: k, error: 'port ไม่ถูกต้อง' }); continue; }
      if (k === 'line' && !LINES[v]) { errors.push({ key: k, error: 'ไม่มี Line นี้' }); continue; }
      if (k === 'mn' && (!Array.isArray(v) || v.length !== 12)) { errors.push({ key: k, error: 'ต้องมี 12 ช่อง' }); continue; }
      const old = values[k];
      values[k] = k === 'mn' ? v.map(String) : String(v);
      applied.push(k);
      addEvent('config_change', { path: k, label: k, oldValue: Array.isArray(old) ? old.join(',') : old, newValue: Array.isArray(values[k]) ? values[k].join(',') : values[k] }, user);
    }
    return send(res, 200, { ok: errors.length === 0, applied, errors, values });
  }
  err(res, 404, 'ไม่มีคำสั่งนี้');
});

server.listen(PORT, () => {
  console.log(`คอมเทส Thermistor จำลองพร้อมที่ https://localhost:${PORT}/api/v1  (cert SHA-256 ${fp})`);
  if (!API_KEY) console.log('⚠️ ยังไม่ได้ใส่ --key: ทุก request จะได้ 401');
});
