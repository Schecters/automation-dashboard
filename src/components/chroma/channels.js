// 🔘 แปลงค่า channel ของ Chroma 19036 (CHAN:HIGH / CHAN:LOW) ↔ รายการ [module, CH]
//  module 1 = Internal CH1-10 · 2 = Scanner 1 CH1-16 · 3 = Scanner 2 CH1-16 (ตาม note ใน StepParamMap.Ch ของ Station)
//  ตัวอย่างค่าจากเครื่องจริง: (@1(1)), (@1(1:2)), (@1(7:8))
export const MODULES = [
  { mod: 1, name: "Internal", count: 10 },
  { mod: 2, name: "Scanner 1", count: 16 },
  { mod: 3, name: "Scanner 2", count: 16 },
];

/** "(@1(1,3:5),2(2))" → [[1,1],[1,3],[1,4],[1,5],[2,2]] / รูปแบบไม่ถูก → null */
export function parseChannels(raw) {
  const s = String(raw ?? "").replace(/[\s"]/g, "");
  if (s === "" || s === "(@)") return [];
  if (!/^\(@.*\)$/.test(s)) return null;
  const body = s.slice(2, -1);
  const out = [];
  const re = /(\d+)\(([\d,:]*)\)/g;
  let m;
  let consumed = "";
  while ((m = re.exec(body))) {
    consumed += m[0];
    const mod = Number(m[1]);
    for (const part of m[2].split(",").filter(Boolean)) {
      const [a, b] = part.split(":").map(Number);
      if (!Number.isInteger(a) || (b !== undefined && !Number.isInteger(b))) return null;
      for (let ch = a; ch <= (b ?? a); ch++) out.push([mod, ch]);
    }
  }
  // ต้องอ่านได้ทั้งก้อน (ตัดคอมมาคั่นระหว่าง module ออกแล้วเทียบ)
  if (consumed !== body.replace(/\),(?=\d)/g, ")")) return null;
  return out;
}

/** [[mod, ch], ...] → "(@1(1:2),2(5))" / ไม่มีเลย → "" */
export function formatChannels(list) {
  const byMod = new Map();
  for (const [mod, ch] of list) {
    if (!byMod.has(mod)) byMod.set(mod, new Set());
    byMod.get(mod).add(ch);
  }
  if (!byMod.size) return "";
  const parts = [...byMod.keys()].sort((a, b) => a - b).map((mod) => {
    const chs = [...byMod.get(mod)].sort((a, b) => a - b);
    const ranges = [];
    for (let i = 0; i < chs.length; i++) {
      let j = i;
      while (j + 1 < chs.length && chs[j + 1] === chs[j] + 1) j++;
      ranges.push(j > i ? `${chs[i]}:${chs[j]}` : `${chs[i]}`);
      i = j;
    }
    return `${mod}(${ranges.join(",")})`;
  });
  return `(@${parts.join(",")})`;
}

/** ค่าเทียบกันได้ (ไม่สนรูปแบบ 1,2 กับ 1:2) */
export const sameChannels = (a, b) => {
  const pa = parseChannels(a);
  const pb = parseChannels(b);
  if (!pa || !pb) return String(a ?? "").trim() === String(b ?? "").trim();
  return formatChannels(pa) === formatChannels(pb);
};
