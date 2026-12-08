import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { MES_LOG_DIR } from './config.js';

// ==========================================
// 📢 ประกาศไปหน้า /MES (ส่งจากหน้า Home แท็บ MES Terminals) — ไม่ใช้ Database
//  - ไฟล์เดียว: <MES_LOG_DIR>/mes_announcements.json (เก็บเฉพาะที่ยังไม่หมดอายุ + ที่หมดไม่เกิน 7 วัน)
//  - เป้าหมาย: ทุกเครื่อง / ตาม Line (Line ของ station ในเครื่อง) / เลือกเครื่อง
//  - เครื่องได้ประกาศผ่านคำตอบของ report / pending (เครื่องที่ปิดอยู่ เปิดมาก่อนหมดอายุก็ยังเห็น)
//  - เครื่องกด "รับทราบ" / popup ปิดเองครบ durationSec วิ → acks[deviceId] = { at, auto } (หน้า Home เห็นว่าเครื่องไหนรับทราบแล้ว)
// ==========================================

const FILE = path.join(MES_LOG_DIR, 'mes_announcements.json');
const KEEP_EXPIRED_MS = 7 * 86400000;
const MAX_ITEMS = 200;
export const MAX_TEXT = 1000;

let cache = null;
let writing = Promise.resolve();

const load = async () => {
  if (cache) return cache;
  try {
    const list = JSON.parse(await fs.readFile(FILE, 'utf8'));
    cache = Array.isArray(list) ? list : [];
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`❌ อ่าน ${FILE} ไม่ได้:`, err.message);
    cache = [];
  }
  return cache;
};

const persist = () => {
  const now = Date.now();
  cache = cache.filter((a) => now - new Date(a.expiresAt).getTime() < KEEP_EXPIRED_MS).slice(-MAX_ITEMS);
  const snapshot = JSON.stringify(cache, null, 2);
  writing = writing.then(async () => {
    try {
      await fs.mkdir(MES_LOG_DIR, { recursive: true });
      await fs.writeFile(`${FILE}.tmp`, snapshot, 'utf8');
      await fs.rename(`${FILE}.tmp`, FILE);
    } catch (err) {
      console.error(`❌ บันทึกประกาศ MES ไม่ได้ (${FILE}):`, err.message);
    }
  });
  return writing;
};

export const isActive = (a, now = Date.now()) => !a.cancelledAt && new Date(a.expiresAt).getTime() > now;

// เครื่องนี้ (deviceId + ค่าตั้ง) อยู่ในเป้าหมายของประกาศนี้ไหม
export const matches = (a, deviceId, config) => {
  const t = a.target || { type: 'all' };
  if (t.type === 'devices') return (t.devices || []).includes(deviceId);
  if (t.type === 'line') {
    const lines = new Set((config?.stations || []).map((s) => s.line));
    return (t.lines || []).some((l) => lines.has(l));
  }
  return true;
};

// ประกาศที่เครื่องนี้ยังต้องเห็น (ยังไม่หมดอายุ + ยังไม่รับทราบ)
export const pendingFor = async (deviceId, config) => {
  const now = Date.now();
  return (await load())
    .filter((a) => isActive(a, now) && !a.acks?.[deviceId] && matches(a, deviceId, config))
    .map(({ id, text, level, reload, durationSec, by, at, expiresAt }) => ({ id, text, level, reload, durationSec: durationSec || 0, by, at, expiresAt }));
};

export const listAnnouncements = async () => {
  const now = Date.now();
  return [...(await load())].reverse().map((a) => ({ ...a, active: isActive(a, now) }));
};

export const MAX_DURATION_SEC = 600;

// durationSec: popup ปิดเองหลังกี่วินาที (0 = จนกว่าจะกดรับทราบ)
export const createAnnouncement = async ({ text, level, reload, durationSec, target, hours, by }) => {
  const list = await load();
  const at = new Date();
  const a = {
    id: crypto.randomUUID(),
    text,
    level: level === 'urgent' ? 'urgent' : 'info',
    reload: Boolean(reload),
    durationSec: Math.min(MAX_DURATION_SEC, Math.max(0, Math.round(Number(durationSec) || 0))),
    target,
    by,
    at: at.toISOString(),
    expiresAt: new Date(at.getTime() + hours * 3600000).toISOString(),
    acks: {},
  };
  list.push(a);
  await persist();
  return a;
};

// acks[deviceId] = { at, auto } (auto = popup ปิดเองเมื่อครบเวลา ไม่ได้กดรับทราบ)
export const ackAnnouncement = async (id, deviceId, auto = false) => {
  const a = (await load()).find((x) => x.id === id);
  if (!a) return false;
  if (a.acks?.[deviceId]) return true;
  a.acks = { ...(a.acks || {}), [deviceId]: { at: new Date().toISOString(), auto: Boolean(auto) } };
  await persist();
  return true;
};

export const cancelAnnouncement = async (id, by) => {
  const a = (await load()).find((x) => x.id === id);
  if (!a) return null;
  if (!a.cancelledAt) {
    a.cancelledAt = new Date().toISOString();
    a.cancelledBy = by;
    await persist();
  }
  return a;
};
