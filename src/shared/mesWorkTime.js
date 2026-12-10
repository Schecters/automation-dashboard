// ⏱️ ช่วงเวลาของกราฟรายชั่วโมง (หน้า MES Output) — ใช้ร่วมกัน API (src/api/lib/mesLog.js) + หน้าเว็บ
//  กะเช้า 07:40-19:40 / กะดึก 19:40-07:40 — แบ่งตามชั่วโมงนาฬิกา แต่ตัดที่ต้นกะและช่วงพัก
//  กะเช้า: 07:40-08:00, 08:00-09:00, 09:00-10:00, 10:00-11:00, [11:00-11:40 พักกลางวัน], 11:40-12:00, ...,
//          16:00-16:40, [16:40-17:10 พักเย็น], 17:10-18:00, 18:00-19:00, 19:00-19:40
//  กะดึก: 19:40-20:00, 20:00-21:00, ..., 00:00-01:00, [01:00-02:00 พักกลางคืน], 02:00-03:00, ...,
//          04:00-04:40, [04:40-05:10 พักเช้ามืด], 05:10-06:00, 06:00-07:00, 07:00-07:40
//  key ของช่วง = "YYYY-MM-DD HH:MM" ของเวลาเริ่มช่วง (เวลาไทย)

const hm = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

export const MES_BREAKS = [
  { start: "11:00", end: "11:40", name: "พักกลางวัน" },
  { start: "16:40", end: "17:10", name: "พักเย็น" },
  { start: "01:00", end: "02:00", name: "พักกลางคืน" },
  { start: "04:40", end: "05:10", name: "พักเช้ามืด" },
];
const SHIFT_STARTS = ["07:40", "19:40"];

// จุดตัดช่วงทั้งวัน (นาทีนับจาก 00:00) เรียงน้อยไปมาก — ทุกต้นชั่วโมง + ต้นกะ + ต้น / ท้ายช่วงพัก
// ไม่ตัดกลางช่วงพัก (16:40-17:10 เป็นช่วงเดียว ไม่แยกที่ 17:00)
const insideBreak = (m) => MES_BREAKS.some((b) => m > toMin(b.start) && m < toMin(b.end));
const BOUNDARIES = [
  ...new Set([
    ...Array.from({ length: 24 }, (_, h) => h * 60),
    ...SHIFT_STARTS.map(toMin),
    ...MES_BREAKS.flatMap((b) => [toMin(b.start), toMin(b.end)]),
  ]),
]
  .filter((m) => !insideBreak(m))
  .sort((a, b) => a - b);

// เวลาไทย "YYYY-MM-DD HH:MM[:SS]" -> key ของช่วงที่เวลานั้นอยู่
export const workBucketOf = (bkkTime) => {
  const t = String(bkkTime);
  const m = toMin(t.slice(11, 16));
  let start = 0;
  for (const b of BOUNDARIES) if (b <= m) start = b;
  return `${t.slice(0, 10)} ${hm(start)}`;
};

// เวลาสิ้นสุดของช่วงที่เริ่ม "HH:MM" (ช่วงสุดท้ายของวันจบ 00:00)
export const workBucketEnd = (startHm) => {
  const m = toMin(startHm);
  const next = BOUNDARIES.find((b) => b > m);
  return next === undefined ? "00:00" : hm(next);
};

// ช่วงพักที่เริ่ม "HH:MM" นี้ (ไม่ใช่ช่วงพัก = null)
export const breakAt = (startHm) => MES_BREAKS.find((b) => b.start === startHm) || null;

// ทุกช่วงของวันทำงาน fromDate..toDate (07:40 ของ fromDate ถึง 07:40 ของวันถัดจาก toDate) → [{ key, date, start, end, shift, brk }]
export const listWorkBuckets = (fromDate, toDate) => {
  const out = [];
  const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const last = addDays(toDate, 1);
  const startMin = toMin(SHIFT_STARTS[0]);
  for (let d = fromDate; d <= last; d = addDays(d, 1)) {
    for (const b of BOUNDARIES) {
      if (d === fromDate && b < startMin) continue;
      if (d === last && b >= startMin) break;
      const start = hm(b);
      out.push({
        key: `${d} ${start}`,
        date: d,
        start,
        end: workBucketEnd(start),
        shift: b >= startMin && b < toMin(SHIFT_STARTS[1]) ? "day" : "night",
        brk: breakAt(start),
      });
    }
  }
  return out;
};
