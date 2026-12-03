// ==========================================
// 🧪 dev server ของหน้า Test Config — ไม่ต้อง login ไม่ใช้ Database (ใช้แก้หน้าเว็บบนเครื่อง dev เท่านั้น)
//  แทน service chroma (5006) เฉพาะตอนรัน `npm run dev:chroma` (vite ส่ง /api/chroma + /socket.io มาที่นี่)
//  - เครื่อง id 1 = คอมเทส Chroma ที่ --station-url (ค่าเริ่ม mock-station https://127.0.0.1:8446)
//  - เครื่อง id 2 = คอมเทส Thermistor ที่ --thermistor-url (ค่าเริ่ม mock-thermistor https://127.0.0.1:8447, ใส่ "none" = ไม่มี)
//  - proxy คำสั่งไปคอมเทสด้วย whitelist เดียวกับ service จริง (src/api/lib/chromaProxyRules.js) + pin cert แบบเดียวกัน
//  - ingest / heartbeat / ประวัติ / สรุป เก็บในหน่วยความจำ (ปิดแล้วหาย)
//  ⚠️ เลียนแบบ src/api/routes/chroma.js — แก้รูปแบบข้อมูลฝั่งนั้น ต้องแก้ที่นี่ให้ตรงด้วย
//  ฟังเฉพาะ 127.0.0.1 ห้ามใช้บน server
//
//  ใช้: node tools/chroma-mock/dev-api.mjs [--port 5016] [--station-url https://127.0.0.1:8446] [--thermistor-url https://127.0.0.1:8444] [--key <API key>]
//       (key เดียวกันทุกเครื่อง — ต่อ Themister_Real ตัวจริง: ใส่ key นี้ที่หน้า Setting → Dashboard ของโปรแกรม)
// ==========================================
import http from 'http';
import express from 'express';
import { Server } from 'socket.io';
import { encryptKey, fetchCert, stationRequest, openStationEvents, StationError } from '../../src/api/lib/chromaStation.js';
import { ALLOWED_QUERY, isAllowed, timeoutFor } from '../../src/api/lib/chromaProxyRules.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]?.startsWith('--') ? 'true' : arr[i + 1] ?? 'true']] : acc), [])
);
const PORT = Number(args.port || 5016);
const KEY = args.key || 'dev-chroma-key';
const DEV_USER = { employee_id: 'dev', name: 'DEV (ไม่ได้ login)' };

const makeStation = (id, kind, url, name) => {
  const t = new URL(url);
  return {
    id, kind, name, ip: t.hostname, port: Number(t.port || (kind === 'thermistor' ? 8444 : 8443)),
    line: 'DEV', location: 'เครื่อง dev', cert_sha256: null, api_key_enc: encryptKey(KEY),
    last_seen: null, last_status: null, heartbeatSec: null, fromStation: false,
  };
};
const stations = [makeStation(1, 'chroma', args['station-url'] || 'https://127.0.0.1:8446', 'MOCK Chroma (dev)')];
if (args['thermistor-url'] !== 'none') stations.push(makeStation(2, 'thermistor', args['thermistor-url'] || 'https://127.0.0.1:8447', 'MOCK Thermistor (dev)'));

// อ่าน cert ของคอมเทสครั้งแรก แล้ว pin ค่านั้น (dev เท่านั้น — server จริงให้ผู้ใช้เทียบ fingerprint ก่อน)
const pinCert = async (s) => {
  for (;;) {
    try {
      const c = await fetchCert(s.ip, s.port, 3000);
      s.cert_sha256 = c.sha256;
      console.log(`🔐 pin cert ของคอมเทส ${s.kind} ${s.ip}:${s.port} = ${s.cert_sha256}`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
};
stations.forEach(pinCert);

const app = express();
app.use(express.json({ limit: '5mb' }));
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true } });

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const publicStation = (s) => ({
  id: s.id, kind: s.kind, name: s.name, ip: s.ip, port: s.port, line: s.line, location: s.location,
  certSha256: s.cert_sha256, plcConfig: null, lastSeen: s.last_seen,
  online: !!s.last_seen && Date.now() - s.last_seen.getTime() < (s.heartbeatSec ? s.heartbeatSec * 2500 : 90000),
  lastStatus: s.last_status, heartbeatSec: s.heartbeatSec || null, fromStation: !!s.fromStation,
  createdBy: 'dev', createdAt: null,
});
const getStation = (id) => stations.find((s) => s.id === Number(id)) || null;
const notInDev = (res) => fail(res, 400, 'โหมด dev: เครื่องกำหนดจาก argument (ลงทะเบียน / แก้ / ลบไม่ได้)');

app.get('/api/chroma/stations', (req, res) => res.json({ success: true, stations: stations.map(publicStation) }));
app.get('/api/chroma/server-cert', (req, res) => res.json({ success: true, cert: null }));
app.post('/api/chroma/stations/probe', (req, res) => notInDev(res));
app.post('/api/chroma/stations', (req, res) => notInDev(res));
app.put('/api/chroma/stations/:id', (req, res) => notInDev(res));
app.post('/api/chroma/stations/:id/rotate-key', (req, res) => notInDev(res));
app.delete('/api/chroma/stations/:id', (req, res) => notInDev(res));

app.all('/api/chroma/stations/:id/api/*path', async (req, res) => {
  const parts = Array.isArray(req.params.path) ? req.params.path : [String(req.params.path || '')];
  const sub = '/' + parts.join('/');
  const s = getStation(req.params.id);
  if (!s) return fail(res, 404, 'ไม่พบเครื่อง');
  if (!isAllowed(s.kind, req.method, sub)) return fail(res, 404, 'ไม่มีคำสั่งนี้');
  if (!s.cert_sha256) return fail(res, 503, 'ยังต่อคอมเทสไม่ได้ (รอ mock / คอมเทสเปิด)');
  const qs = new URLSearchParams();
  for (const k of ALLOWED_QUERY) if (req.query[k] !== undefined) qs.set(k, String(req.query[k]));
  const path = sub + (qs.toString() ? `?${qs}` : '');
  try {
    const r = await stationRequest(s, req.method, path, {
      body: ['POST', 'PUT'].includes(req.method) ? req.body || {} : undefined,
      user: DEV_USER,
      timeoutMs: timeoutFor(req.method, sub),
    });
    if (sub === '/status' && r.status === 200) s.last_status = r.body;
    if (r.status >= 400) {
      const msg = (r.body && (r.body.error || r.body.message)) || `คอมเทสตอบ ${r.status}`;
      return fail(res, r.status === 401 ? 502 : r.status, r.status === 401 ? 'คอมเทสไม่รับ API key (ใส่ --key ให้ตรงกับคอมเทส)' : msg);
    }
    res.status(r.status).json(r.body ?? {});
  } catch (err) {
    fail(res, err instanceof StationError ? err.status : 503, err.message);
  }
});

// ---------- ข้อมูลสด: SSE ของคอมเทส Chroma → socket (dev ส่งให้ทุก client) / Thermistor ไม่มี SSE ----------
const streams = new Map(); // id → { close, retry, lastWatch }
const startStream = (s) => {
  const st = streams.get(s.id) || { close: null, retry: null, lastWatch: 0 };
  streams.set(s.id, st);
  if (st.close || !s.cert_sha256) return st;
  st.close = openStationEvents(
    s,
    (type, data) => io.emit('chroma_event', { stationId: s.id, type, data }),
    () => {
      st.close = null;
      io.emit('chroma_event', { stationId: s.id, type: 'stream_lost', data: null });
      clearTimeout(st.retry);
      if (Date.now() - st.lastWatch < 60000) st.retry = setTimeout(() => startStream(s), 3000);
    }
  );
  return st;
};
app.post('/api/chroma/stations/:id/watch', (req, res) => {
  const s = getStation(req.params.id);
  if (!s) return fail(res, 404, 'ไม่พบเครื่อง');
  if (s.kind !== 'chroma') return res.json({ success: true, streaming: false, polling: true });
  const st = startStream(s);
  st.lastWatch = Date.now();
  res.json({ success: true, streaming: !!st.close });
});
app.delete('/api/chroma/stations/:id/watch', (req, res) => res.json({ success: true }));

// ---------- รับข้อมูลจากคอมเทส (เก็บในหน่วยความจำ) ----------
const seen = new Set();
const runs = []; // { id, ...run, steps }
const changes = [];
const KIND_OF = {
  param_change: 'param', memory_save: 'memory_save', memory_recall: 'memory_recall', step_delete: 'step_delete',
  sample_get: 'sample_get', mode_change: 'mode_change', plc_config: 'plc_config', step_insert: 'step_insert', step_mode: 'step_mode',
  config_change: 'config',
};
const stationAuth = (req, res, next) => {
  const s = getStation(req.get('x-station-id'));
  if (!s || req.get('x-api-key') !== KEY) return res.status(401).json({ error: 'X-Station-Id / X-Api-Key ไม่ถูกต้อง' });
  req.station = s;
  next();
};

app.post('/api/chroma/ingest', stationAuth, (req, res) => {
  const s = req.station;
  const events = Array.isArray(req.body?.events) ? req.body.events : [];
  const accepted = [];
  for (const ev of events) {
    if (!ev?.id || !ev.type) continue;
    accepted.push(ev.id);
    if (seen.has(ev.id)) continue;
    seen.add(ev.id);
    const d = ev.data || {};
    const at = ev.at || new Date().toISOString();
    if (ev.type === 'test_run') {
      runs.unshift({
        id: runs.length + 1, station_id: s.id, station_name: s.name, started_at: d.startedAt, ended_at: d.endedAt || at,
        source: ev.source, sn: d.sn, memory_no: d.memoryNo, memory_name: d.memoryName, result: String(d.result || 'ERROR').toUpperCase(),
        fail_step: d.failStep || null, fail_code: d.failCode, fail_text: d.failText, employee_id: ev.employeeId,
        steps: (d.steps || []).map((st) => ({ step_no: st.stepNo, mode: st.mode, outcome: st.outcome, state_codes: st.stateCodes, text: st.text, mets: st.mets || [], test_time: st.testTime })),
      });
    } else if (KIND_OF[ev.type]) {
      const kind = KIND_OF[ev.type];
      let [oldValue, newValue] = [d.oldValue ?? null, d.newValue ?? null];
      if (kind === 'mode_change' || kind === 'step_mode') [oldValue, newValue] = [d.from, d.to];
      if (kind.startsWith('memory')) newValue = d.name;
      if (kind === 'sample_get') newValue = d.ok === false ? 'FAIL' : 'OK';
      if (kind === 'plc_config') newValue = JSON.stringify(d.config);
      if (kind === 'step_insert') newValue = `แทรกที่ STEP ${d.at ?? '?'}`;
      changes.unshift({
        id: changes.length + 1, station_id: s.id, station_name: s.name, at, employee_id: ev.employeeId, employee_name: null,
        source: ev.source, kind, memory_no: d.memoryNo, memory_name: d.memoryName ?? (kind.startsWith('memory') ? d.name : null),
        step: d.step ?? d.at ?? null, sub: d.sub ?? null, mode: d.mode, path: d.path, label: d.label, old_value: oldValue, new_value: newValue,
      });
    }
    if (ev.type === 'test_run' || KIND_OF[ev.type]) io.emit('chroma_event', { stationId: s.id, type: 'history_changed', data: { type: ev.type } });
  }
  s.last_seen = new Date();
  res.json({ accepted });
});
// เหมือน service จริง: คอมเทสกำหนด IP / port / ชื่อ / Line เอง
app.post('/api/chroma/heartbeat', stationAuth, (req, res) => {
  const s = req.station;
  const b = req.body || {};
  const ip = /^[0-9a-zA-Z.-]{1,63}$/.test(String(b.ip || '')) ? String(b.ip) : s.ip;
  const port = Number.isInteger(Number(b.port)) && Number(b.port) > 0 && Number(b.port) < 65536 ? Number(b.port) : s.port;
  if (ip !== s.ip || port !== s.port) {
    console.log(`🔁 คอมเทส ${s.id} เปลี่ยนที่อยู่ ${s.ip}:${s.port} → ${ip}:${port}`);
    Object.assign(s, { ip, port });
    const st = streams.get(s.id);
    st?.close?.();
    if (st) st.close = null;
  }
  if (b.name) s.name = String(b.name).slice(0, 100);
  if (b.line !== undefined) s.line = String(b.line || '').slice(0, 100) || null;
  s.heartbeatSec = Number(b.heartbeatSec) || null;
  s.fromStation = !!(b.name || b.line);
  s.last_seen = new Date();
  res.json({ ok: true });
});

// ---------- ประวัติ / สรุป (แบบง่าย) ----------
const inRange = (t, q) => {
  const to = q.to ? new Date(q.to) : new Date();
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - 7 * 86400000);
  const d = new Date(t);
  return d >= from && d < to;
};
const byStation = (x, q) => !q.station || x.station_id === Number(q.station);
app.get('/api/chroma/runs', (req, res) => {
  const q = req.query;
  const list = runs.filter((r) => byStation(r, q) && inRange(r.ended_at, q) && (!q.result || r.result === String(q.result).toUpperCase()) && (!q.sn || String(r.sn || '').includes(q.sn)));
  res.json({ success: true, runs: list.map(({ steps, ...r }) => r) });
});
app.get('/api/chroma/runs/:id', (req, res) => {
  const r = runs.find((x) => x.id === Number(req.params.id));
  if (!r) return fail(res, 404, 'ไม่พบรอบเทส');
  const { steps, ...run } = r;
  res.json({ success: true, run, steps });
});
app.get('/api/chroma/param-changes', (req, res) => res.json({ success: true, changes: changes.filter((c) => byStation(c, req.query) && inRange(c.at, req.query)) }));
app.get('/api/chroma/summary', (req, res) => {
  const total = { total: 0, pass: 0, fail: 0, abort: 0 };
  const byStep = new Map();
  for (const r of runs.filter((x) => byStation(x, req.query) && inRange(x.ended_at, req.query))) {
    const k = r.result === 'PASS' ? 'pass' : r.result === 'FAIL' ? 'fail' : 'abort';
    total.total++;
    total[k]++;
    if (r.result === 'FAIL' && r.fail_step) {
      const sk = `${r.memory_no}|${r.fail_step}`;
      const st = byStep.get(sk) || { memoryNo: r.memory_no, memoryName: r.memory_name, step: r.fail_step, count: 0, codes: {} };
      st.count++;
      const code = r.fail_code || '-';
      st.codes[code] = st.codes[code] || { count: 0, text: r.fail_text || '' };
      st.codes[code].count++;
      byStep.set(sk, st);
    }
  }
  res.json({ success: true, total, days: [], failSteps: [...byStep.values()].sort((a, b) => b.count - a.count), memories: [] });
});
app.get('/api/chroma/oee', (req, res) => res.json({ success: true, groups: [] }));
// หน้า Thermistor ดึงรายการ MO ของ Line ใหม่ (service MES จริงไม่ได้เปิดในโหมด dev) → ตอบรายการปลอม
app.get('/api/mes/molist', (req, res) =>
  res.json({ success: true, data: [1, 2, 3].map((n) => ({ mo: `MO-${req.query.line || 'X'}-${n}`, model: `MODEL-${n}`, line: req.query.line })) })
);

app.use((req, res) => fail(res, 404, `dev-api: ไม่มี ${req.method} ${req.path}`));

server.listen(PORT, '127.0.0.1', () => {
  console.log(`🧪 Test Config dev-api (ไม่ต้อง login) http://127.0.0.1:${PORT} → ${stations.map((s) => `${s.kind} ${s.ip}:${s.port}`).join(', ')}`);
});
