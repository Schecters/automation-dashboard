// ==========================================
// 🔌 path ของคอมเทส (C# Station App) ที่หน้าเว็บสั่งผ่าน proxy ได้ — ใช้ร่วมกัน:
//  - service chroma จริง (src/api/routes/chroma.js)
//  - dev server ไม่ต้อง login (tools/chroma-mock/dev-api.mjs)
//  เพิ่ม endpoint ใหม่ของคอมเทส ต้องเพิ่มที่นี่ + สัญญา API ใน D:\Chroma DCR\CLAUDE.md
//  ไฟล์นี้ห้าม import DB / auth (dev server ใช้โดยไม่มี Database)
// ==========================================

export const PROXY_RULES = [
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

export const ALLOWED_QUERY = ['from', 'count', 'sub'];

export const isAllowed = (method, sub) => PROXY_RULES.some(([m, re]) => m === method && re.test(sub));

// อ่าน step ทั้งหมด (13 step ~10 วิ) / แทรก step (เลื่อนหลาย step) / SAMPLE GET / START รอเครื่องตอบ → timeout ยาวกว่าปกติ
export const timeoutFor = (method, sub) => {
  if (sub === '/stop') return 4000;
  if (/^\/steps$|^\/programs$|\/waves$/.test(sub)) return 60000;
  if (method === 'PUT' && /\/mode$/.test(sub) && sub !== '/mode') return 30000;
  return 20000;
};
