// ==========================================
// 🔌 path ของคอมเทสที่หน้าเว็บสั่งผ่าน proxy ได้ (แยกตามชนิดเครื่อง) — ใช้ร่วมกัน:
//  - service chroma จริง (src/api/routes/chroma.js)
//  - dev server ไม่ต้อง login (tools/chroma-mock/dev-api.mjs)
//  เพิ่ม endpoint ใหม่ของคอมเทส ต้องเพิ่มที่นี่ + สัญญา API (Chroma: D:\Chroma DCR\CLAUDE.md, Thermistor: D:\Themister_Test\Themister_Real\CLAUDE.md)
//  ไฟล์นี้ห้าม import DB / auth (dev server ใช้โดยไม่มี Database)
// ==========================================

export const STATION_KINDS = ['chroma', 'thermistor'];
export const DEFAULT_PORT = { chroma: 8443, thermistor: 8444 };

// Chroma 19036 Station App (C# .NET 8)
const CHROMA_RULES = [
  ['GET', /^\/status$/],
  ['GET', /^\/programs$/],
  ['POST', /^\/programs\/\d{1,3}\/(recall|save)$/],
  ['GET', /^\/steps$/],
  ['POST', /^\/steps$/], // แทรก / ต่อท้าย step { mode, at? }
  ['GET', /^\/steps\/\d{1,3}$/],
  ['PUT', /^\/steps\/\d{1,3}$/],
  ['DELETE', /^\/steps\/\d{1,3}$/],
  ['PUT', /^\/steps\/\d{1,3}\/mode$/], // เปลี่ยนโหมดการเทสของ step { mode }
  ['GET', /^\/steps\/\d{1,3}\/waves$/],
  ['POST', /^\/steps\/\d{1,3}\/sample$/],
  ['POST', /^\/hv\/prepare$/],
  ['POST', /^\/start$/],
  ['POST', /^\/stop$/],
  ['PUT', /^\/mode$/],
  ['GET', /^\/config\/plc$/],
  ['PUT', /^\/config\/plc$/],
];

// Themister_Real (WinForms .NET Framework) — ดูสถานะ + อ่าน / แก้ค่าตั้ง
const THERMISTOR_RULES = [
  ['GET', /^\/status$/],
  ['GET', /^\/config$/],
  ['PUT', /^\/config$/],
];

export const PROXY_RULES = CHROMA_RULES; // (ชื่อเดิม) = ของ Chroma
const RULES = { chroma: CHROMA_RULES, thermistor: THERMISTOR_RULES };

export const ALLOWED_QUERY = ['from', 'count', 'sub'];

export const normKind = (k) => (STATION_KINDS.includes(String(k || '').toLowerCase()) ? String(k).toLowerCase() : 'chroma');

/** isAllowed(kind, method, sub) — รุ่นเก่าเรียก isAllowed(method, sub) = Chroma */
export const isAllowed = (...args) => {
  const [kind, method, sub] = args.length === 2 ? ['chroma', ...args] : args;
  return (RULES[normKind(kind)] || []).some(([m, re]) => m === method && re.test(sub));
};

// อ่าน step ทั้งหมด (13 step ~10 วิ) / แทรก step (เลื่อนหลาย step) / SAMPLE GET / START รอเครื่องตอบ → timeout ยาวกว่าปกติ
export const timeoutFor = (method, sub) => {
  if (sub === '/stop') return 4000;
  if (/^\/steps$|^\/programs$|\/waves$/.test(sub)) return 60000;
  if (method === 'PUT' && /\/mode$/.test(sub) && sub !== '/mode') return 30000;
  return 20000;
};
