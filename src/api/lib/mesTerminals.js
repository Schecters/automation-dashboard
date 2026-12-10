import fs from 'fs/promises';
import path from 'path';
import { MES_LOG_DIR } from './config.js';
import { normalizeConfig, configJson } from '../../shared/mesTerminalConfig.js';

// ==========================================
// 🖥️ เครื่อง /MES ทุกเครื่อง (ค่าตั้ง + สถานะล่าสุด) — ไม่ใช้ Database (กติกา service MES)
//  - ไฟล์ละเครื่อง: <MES_LOG_DIR>/terminals/<deviceId>.json (deviceId = รหัสเบราว์เซอร์ใน localStorage "deviceId")
//  - rev: เพิ่มทุกครั้งที่ค่าตั้งเปลี่ยน (จากเครื่องเอง หรือจากหน้า Home) — ใช้ตัดสินว่าใครใหม่กว่า
//    เครื่องส่ง baseRev (rev ล่าสุดที่เครื่องรู้) มากับค่าตั้งปัจจุบัน:
//      server rev > baseRev  → มีคนแก้จากหน้า Home หลังจากนั้น → ตอบค่าของ server ให้เครื่องใช้แทน
//      server rev <= baseRev → ค่าตั้งของเครื่องคือค่าล่าสุด (ต่างจากที่เก็บ = rev + 1)
//  - lastSeen / สถานะ เก็บในหน่วยความจำ เขียนไฟล์เมื่อค่าตั้ง / สถานะเปลี่ยน หรือทุก 5 นาที
// ==========================================

const DIR = path.join(MES_LOG_DIR, 'terminals');
const SEEN_WRITE_MS = 5 * 60 * 1000;
export const REPORT_EVERY_SEC = 60; // เครื่องรายงานทุก 60 วิ
export const ONLINE_MS = REPORT_EVERY_SEC * 2.5 * 1000;

// รูปแบบเดียวกับที่ src/socket.js สร้าง ("dev_" + สุ่ม) — ใช้เป็นชื่อไฟล์ จึงห้ามชื่อแปลก ๆ (เช่น CON / NUL ของ Windows)
export const isDeviceId = (id) => typeof id === 'string' && /^dev_[A-Za-z0-9_-]{3,60}$/.test(id) && id !== 'dev_guest';

let cache = null; // Map deviceId -> entry
let loading = null;
const lastWrite = new Map(); // deviceId -> ms

const load = async () => {
  if (cache) return cache;
  if (!loading) {
    loading = (async () => {
      const map = new Map();
      let files = [];
      try {
        files = await fs.readdir(DIR);
      } catch (err) {
        if (err.code !== 'ENOENT') console.error(`❌ อ่านโฟลเดอร์ ${DIR} ไม่ได้:`, err.message);
      }
      for (const f of files) {
        if (!f.endsWith('.json')) continue;
        try {
          const e = JSON.parse(await fs.readFile(path.join(DIR, f), 'utf8'));
          if (isDeviceId(e?.deviceId)) map.set(e.deviceId, { ...e, config: e.config ? normalizeConfig(e.config) : null });
        } catch (err) {
          console.error(`❌ ไฟล์เครื่อง MES ${f} เสีย:`, err.message);
        }
      }
      cache = map;
      return map;
    })().finally(() => {
      loading = null;
    });
  }
  return loading;
};

const writing = new Map(); // deviceId -> Promise (เขียนไฟล์ทีละครั้งต่อเครื่อง)
const persist = (e) => {
  lastWrite.set(e.deviceId, Date.now());
  const snapshot = JSON.stringify(e, null, 2); // ค่า ณ ตอนเรียก
  const run = (writing.get(e.deviceId) || Promise.resolve()).then(async () => {
    if (!cache?.has(e.deviceId)) return; // ถูกลบระหว่างรอ
    try {
      await fs.mkdir(DIR, { recursive: true });
      const file = path.join(DIR, `${e.deviceId}.json`);
      const tmp = `${file}.tmp`;
      await fs.writeFile(tmp, snapshot, 'utf8');
      await fs.rename(tmp, file);
    } catch (err) {
      console.error(`❌ บันทึกค่าเครื่อง MES ${e.deviceId} ไม่ได้ (${DIR}):`, err.message);
    }
  });
  writing.set(e.deviceId, run);
  return run;
};

const cleanStatus = (s) => {
  const text = (v, max) => String(v ?? '').slice(0, max);
  return {
    operator: s?.operator ? { employee_id: text(s.operator.employee_id, 30), name: text(s.operator.name, 100) } : null,
    wo: s?.wo?.mo ? { line: text(s.wo.line, 100), mo: text(s.wo.mo, 50), model: text(s.wo.model, 100) } : null,
    locked: Array.isArray(s?.locked) ? s.locked.slice(0, 50).map((id) => text(id, 60)) : [],
    scanner: s?.scanner ? { ok: Boolean(s.scanner.ok), text: text(s.scanner.text, 200) } : null,
    page: ['login', 'settings'].includes(s?.page) ? s.page : 'work',
  };
};

export const publicEntry = (e, now = Date.now()) => ({
  deviceId: e.deviceId,
  rev: e.rev || 0,
  config: e.config,
  ip: e.ip || null,
  userAgent: e.userAgent || null,
  firstSeen: e.firstSeen || null,
  lastSeen: e.lastSeen || null,
  online: Boolean(e.lastSeen) && now - new Date(e.lastSeen).getTime() < ONLINE_MS,
  status: e.status || null,
  updatedAt: e.updatedAt || null,
  updatedBy: e.updatedBy || null,
});

export const listTerminals = async () => {
  const map = await load();
  const now = Date.now();
  return [...map.values()].map((e) => publicEntry(e, now));
};

// WO ที่แต่ละ Line กำลังทำ = WO ที่ตั้งในเครื่อง /MES ที่ติดต่อมาไม่เกิน withinMs (หน้า MES Output)
// terminals = ผลของ listTerminals() → [{ line, mo, model, terminals: [ชื่อเครื่อง], online, lastSeen }] เรียงตาม Line / WO
export const ACTIVE_WO_MS = 12 * 3600 * 1000;
export const activeWorkOrders = (terminals, now = Date.now(), withinMs = ACTIVE_WO_MS) => {
  const byKey = new Map();
  for (const t of terminals) {
    const wo = t.config?.wo;
    const seen = t.lastSeen ? Date.parse(t.lastSeen) : NaN;
    if (!wo?.mo || !Number.isFinite(seen) || now - seen > withinMs) continue;
    const key = `${wo.line}|${wo.mo}`;
    if (!byKey.has(key)) byKey.set(key, { line: wo.line || '', mo: wo.mo, model: wo.model || '', terminals: [], online: false, lastSeen: null });
    const w = byKey.get(key);
    w.terminals.push(t.config?.terminal || t.deviceId);
    w.online = w.online || Boolean(t.online);
    if (!w.lastSeen || t.lastSeen > w.lastSeen) w.lastSeen = t.lastSeen;
    if (!w.model && wo.model) w.model = wo.model;
  }
  return [...byKey.values()].sort((a, b) => a.line.localeCompare(b.line) || a.mo.localeCompare(b.mo));
};

export const getTerminal = async (deviceId) => (await load()).get(deviceId) || null;

// เครื่องรายงาน (ทุก 60 วิ / ค่าตั้งเปลี่ยน) → { rev, config?, updatedBy? } (มี config = เครื่องต้องใช้ค่านี้แทน)
export const reportTerminal = async ({ deviceId, baseRev, config, status, ip, userAgent, who }) => {
  const map = await load();
  const now = new Date().toISOString();
  let e = map.get(deviceId);
  let changed = false;
  if (!e) {
    e = { deviceId, rev: 0, config: null, firstSeen: now };
    map.set(deviceId, e);
    changed = true;
  }
  const st = cleanStatus(status);
  if (JSON.stringify(st) !== JSON.stringify(e.status) || e.ip !== ip) changed = true;
  e.status = st;
  e.ip = ip;
  e.userAgent = String(userAgent || '').slice(0, 300);
  e.lastSeen = now;

  const base = Math.max(0, Math.floor(Number(baseRev) || 0));
  let reply;
  if (e.config && e.rev > base) {
    // แก้จากหน้า Home หลังจากที่เครื่องรู้ล่าสุด → ค่าของ server ชนะ
    reply = { rev: e.rev, config: e.config, updatedBy: e.updatedBy || null };
  } else if (!config || typeof config !== 'object') {
    // ไม่มีค่าตั้งมาด้วย — อัปเดตแค่สถานะ ห้ามทับค่าตั้งด้วยค่าว่าง
    reply = { rev: e.rev || 0 };
  } else {
    const next = normalizeConfig(config);
    if (!e.config || configJson(e.config) !== JSON.stringify(next)) {
      e.config = next;
      e.rev = Math.max(e.rev || 0, base) + 1;
      e.updatedAt = now;
      e.updatedBy = { via: 'pc', ...(who || {}) };
      changed = true;
    } else if (e.rev < base) {
      e.rev = base; // ไฟล์ server เก่ากว่าเครื่อง (เช่นกู้ไฟล์คืน) — ใช้เลขของเครื่อง
      changed = true;
    }
    reply = { rev: e.rev };
  }
  if (changed || Date.now() - (lastWrite.get(deviceId) || 0) > SEEN_WRITE_MS) await persist(e);
  return { reply, changed };
};

// เครื่องที่อยู่หน้า login (ยังไม่มี token) — อัปเดตแค่ "ยังเปิดอยู่" ของเครื่องที่รู้จักแล้ว (ไม่สร้างเครื่องใหม่ / ไม่แตะค่าตั้ง)
export const touchTerminal = async ({ deviceId, ip }) => {
  const e = (await load()).get(deviceId);
  if (!e) return { entry: null, changed: false };
  const status = { ...(e.status || cleanStatus(null)), page: 'login', operator: null, locked: [] };
  const changed = JSON.stringify(status) !== JSON.stringify(e.status) || e.ip !== ip;
  e.status = status;
  e.ip = ip;
  e.lastSeen = new Date().toISOString();
  if (changed || Date.now() - (lastWrite.get(deviceId) || 0) > SEEN_WRITE_MS) await persist(e);
  return { entry: e, changed };
};

// หน้า Home แก้ค่า → rev + 1 (baseRev ต้องตรง ไม่งั้นมีคนแก้ก่อน = conflict)
export class TerminalConflictError extends Error {}
export const setTerminalConfig = async ({ deviceId, baseRev, config, who }) => {
  const e = (await load()).get(deviceId);
  if (!e) return null;
  if (Number(baseRev) !== (e.rev || 0)) throw new TerminalConflictError('ค่าตั้งของเครื่องนี้ถูกแก้ไปแล้ว (จากเครื่องเอง หรือคนอื่น) — โหลดใหม่แล้วแก้อีกครั้ง');
  e.config = normalizeConfig(config);
  e.rev = (e.rev || 0) + 1;
  e.updatedAt = new Date().toISOString();
  e.updatedBy = { via: 'home', ...(who || {}) };
  await persist(e);
  return e;
};

export const deleteTerminal = async (deviceId) => {
  const map = await load();
  if (!map.delete(deviceId)) return false;
  lastWrite.delete(deviceId);
  await writing.get(deviceId);
  writing.delete(deviceId);
  await fs.rm(path.join(DIR, `${deviceId}.json`), { force: true }).catch((err) =>
    console.error(`❌ ลบไฟล์เครื่อง MES ${deviceId} ไม่ได้:`, err.message)
  );
  return true;
};
