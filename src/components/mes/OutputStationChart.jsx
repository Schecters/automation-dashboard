import { useState, useEffect, useRef, useMemo } from "react";
import { listWorkBuckets } from "../../shared/mesWorkTime";

// 📈 กราฟจำนวนงานที่ยิงเข้าแต่ละ station ตามช่วงเวลา — 1 กราฟ / Line, 1 เส้น / station
//  - ไม่รวมยอดข้าม station (ชิ้นเดียวกันยิงหลาย station เช่น MAIN_INS_ASSY แล้ว MAIN_NOISE = นับ 2 ที่)
//  - ช่วงวันที่ < 7 วัน = รายชั่วโมงนาฬิกา ตัดที่ต้นกะ + ช่วงพัก (src/shared/mesWorkTime.js) ช่วงพักแรเงาสีเทา / ยาวกว่านั้น = รายวันทำงาน
//  - ย่อ / กางทีละ Line (คลิกหัวกราฟ) จำในเบราว์เซอร์ `mesOutputOpenLines` — ค่าเริ่มย่อทุก Line
//  - ค่าบนกราฟ = OK + NG ที่ส่ง MES สำเร็จ (NG แสดงใน tooltip)

// ชุดสีหมวดหมู่ 8 สี เรียงลำดับตายตัว (ผ่านการตรวจ CVD) — สีตามชื่อ station ไม่ใช่ตามอันดับยอด
const SERIES = {
  light: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
  dark: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"],
};
const MAX_SERIES = 8;
const OPEN_KEY = "mesOutputOpenLines"; // Line ที่กางไว้ (จำในเบราว์เซอร์)
const H = 240;
const PAD = { top: 14, right: 16, bottom: 34, left: 44 };

const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const bkkNow = () => new Date(Date.now() + 7 * 3600000).toISOString().replace("T", " ").slice(0, 16);
const fmt = (n) => Number(n || 0).toLocaleString("en-US");

// รายการช่วงเวลาบนแกน x
const buildBuckets = (applied, hourly) => {
  if (!hourly) {
    const out = [];
    for (let d = applied.from; d <= applied.to && out.length < 100; d = addDays(d, 1)) out.push({ key: d, label: d.slice(5) });
    return out;
  }
  const out = [];
  const now = bkkNow();
  for (const b of listWorkBuckets(applied.from, applied.to)) {
    if (b.key > now) break; // ไม่วาดช่วงที่ยังมาไม่ถึง
    if (applied.shift && b.shift !== applied.shift) continue;
    out.push({ key: b.key, label: b.start, date: b.date.slice(5), end: b.end, brk: b.brk });
  }
  return out;
};

// ระยะห่างเส้นแกน y แบบตัวเลขกลม (1, 2, 5 × 10^n) — 4 ช่อง
const niceStep = (v) => {
  const raw = Math.max(1, v / 4);
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
};

function LineChart({ line, stations, buckets, values, colorOf, isDarkMode, hourly, open, onToggle }) {
  const wrapRef = useRef(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState(null); // index ของช่วงเวลา
  const [hidden, setHidden] = useState(() => new Set(stations.slice(MAX_SERIES)));

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]); // ตอนย่อไม่มีกราฟ — กางแล้วค่อยวัดความกว้าง

  const ink = isDarkMode
    ? { grid: "#303030", axis: "#474747", text: "#9c9c9c", main: "#efefef", surface: "#1E293B", brk: "rgba(148,163,184,0.12)" }
    : { grid: "#e7e7e7", axis: "#c2c2c2", text: "#666666", main: "#191919", surface: "#ffffff", brk: "rgba(100,116,139,0.10)" };

  const shown = stations.filter((s) => !hidden.has(s));
  const plotW = width - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const n = buckets.length;
  const x = (i) => PAD.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  let maxV = 0;
  for (const s of shown) for (const b of buckets) maxV = Math.max(maxV, values.get(`${b.key}|${s}`)?.total || 0);
  const yStep = niceStep(maxV);
  const yMax = yStep * Math.max(1, Math.ceil(maxV / yStep));
  const y = (v) => PAD.top + plotH - (v / yMax) * plotH;
  const yTicks = Array.from({ length: Math.round(yMax / yStep) + 1 }, (_, i) => i * yStep);

  // ป้ายแกน x ไม่เกิน ~ ทุก 70px
  const step = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotW / 70))));
  const showDots = n <= 48;

  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const i = n <= 1 ? 0 : Math.round(((px - PAD.left) / plotW) * (n - 1));
    setHover(i >= 0 && i < n ? i : null);
  };

  const toggle = (s) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s);
      else next.add(s);
      return next;
    });

  const hoverRows = hover === null ? [] : shown.map((s) => ({ s, v: values.get(`${buckets[hover].key}|${s}`) || { total: 0, ng: 0 } }));
  const tipLeft = hover === null ? 0 : x(hover) > width * 0.6 ? x(hover) - 12 : x(hover) + 12;

  return (
    <div className={`rounded-2xl border p-4 ${isDarkMode ? "bg-[#1E293B] border-slate-700/60" : "bg-white border-gray-200"}`}>
      <button type="button" onClick={onToggle} aria-expanded={open}
        className={`w-full flex items-center gap-2 text-left ${open ? "mb-2" : "mb-1.5"}`}>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" className={`shrink-0 text-gray-400 transition-transform ${open ? "rotate-90" : ""}`}>
          <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <h3 className={`text-base font-bold ${isDarkMode ? "text-slate-100" : "text-gray-800"}`}>
          Line {line}
          <span className="ml-2 text-xs font-normal text-gray-400">
            {open ? `จำนวนที่ยิงเข้าแต่ละ station (${hourly ? "ต่อชั่วโมง" : "ต่อวัน"})` : "คลิกเพื่อดูกราฟ"}
          </span>
        </h3>
      </button>

      {/* legend: คลิกเพื่อซ่อน / แสดง station */}
      <div className="flex flex-wrap gap-1.5 mb-2">
        {stations.map((s) => {
          const off = hidden.has(s);
          const sum = buckets.reduce((acc, b) => acc + (values.get(`${b.key}|${s}`)?.total || 0), 0);
          return (
            <button key={s} type="button" onClick={() => toggle(s)} title={off ? "คลิกเพื่อแสดง" : "คลิกเพื่อซ่อน"}
              className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs border ${off ? "opacity-40" : ""} ${isDarkMode ? "border-slate-600 text-slate-200" : "border-gray-200 text-gray-700"}`}>
              <span className="inline-block w-3 h-0.5 rounded" style={{ background: colorOf(s), height: 3 }} />
              <span className="font-bold">{s}</span>
              <span className="tabular-nums text-gray-400">{fmt(sum)}</span>
            </button>
          );
        })}
      </div>

      {open && (
      <div ref={wrapRef} className="relative">
        <svg width="100%" viewBox={`0 0 ${width} ${H}`} role="img" aria-label={`กราฟจำนวนงานแต่ละ station ของ Line ${line}`}
          onMouseMove={onMove} onMouseLeave={() => setHover(null)} style={{ display: "block" }}>
          {yTicks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? ink.axis : ink.grid} strokeWidth="1" />
              <text x={PAD.left - 6} y={y(t) + 4} textAnchor="end" fontSize="11" fill={ink.text} style={{ fontVariantNumeric: "tabular-nums" }}>{fmt(t)}</text>
            </g>
          ))}
          {/* ช่วงพัก: แถบเทา (ครึ่งทางถึงจุดข้าง ๆ) */}
          {buckets.map((b, i) => {
            if (!b.brk) return null;
            const half = n <= 1 ? plotW / 2 : plotW / (n - 1) / 2;
            const left = Math.max(PAD.left, x(i) - half);
            const right = Math.min(width - PAD.right, x(i) + half);
            return (
              <g key={`brk-${b.key}`}>
                <rect x={left} y={PAD.top} width={right - left} height={plotH} fill={ink.brk} />
                <text x={x(i)} y={PAD.top + 11} textAnchor="middle" fontSize="10" fill={ink.text}>พัก</text>
              </g>
            );
          })}
          {buckets.map((b, i) =>
            i % step === 0 ? (
              <g key={b.key}>
                <text x={x(i)} y={H - PAD.bottom + 15} textAnchor="middle" fontSize="11" fill={ink.text}>{b.label}</text>
                {hourly && (i === 0 || b.label === "07:40") && (
                  <text x={x(i)} y={H - PAD.bottom + 28} textAnchor="middle" fontSize="10" fill={ink.text}>{b.date}</text>
                )}
              </g>
            ) : null
          )}
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + plotH} stroke={ink.axis} strokeWidth="1" />}
          {shown.map((s) => {
            const pts = buckets.map((b, i) => `${x(i)},${y(values.get(`${b.key}|${s}`)?.total || 0)}`);
            return (
              <g key={s}>
                <polyline points={pts.join(" ")} fill="none" stroke={colorOf(s)} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                {(showDots || hover !== null) &&
                  buckets.map((b, i) =>
                    showDots || i === hover ? (
                      <circle key={b.key} cx={x(i)} cy={y(values.get(`${b.key}|${s}`)?.total || 0)} r={i === hover ? 4.5 : 3}
                        fill={colorOf(s)} stroke={ink.surface} strokeWidth="2" />
                    ) : null
                  )}
              </g>
            );
          })}
        </svg>

        {hover !== null && (
          <div className={`pointer-events-none absolute top-2 z-10 min-w-[180px] rounded-xl border px-3 py-2 text-xs shadow-lg ${isDarkMode ? "bg-slate-900 border-slate-700 text-slate-100" : "bg-white border-gray-200 text-gray-800"}`}
            style={{ left: `${(tipLeft / width) * 100}%`, transform: x(hover) > width * 0.6 ? "translateX(-100%)" : "none" }}>
            <div className="font-bold mb-1">
              {hourly ? `${buckets[hover].date} ${buckets[hover].label}-${buckets[hover].end}${buckets[hover].brk ? ` (${buckets[hover].brk.name})` : ""}` : buckets[hover].key}
            </div>
            {hoverRows.map(({ s, v }) => (
              <div key={s} className="flex items-center gap-2 py-0.5">
                <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: colorOf(s) }} />
                <span className="flex-1">{s}</span>
                <span className="font-bold tabular-nums">{fmt(v.total)}</span>
                {v.ng > 0 && <span className="tabular-nums text-rose-500">NG {fmt(v.ng)}</span>}
              </div>
            ))}
          </div>
        )}
      </div>
      )}
    </div>
  );
}

export default function OutputStationChart({ data, applied, isDarkMode = false }) {
  const hourly = Boolean(data.hourly);
  const buckets = useMemo(() => buildBuckets(applied, hourly), [applied, hourly]);

  // line -> Map("bucket|station" -> { total, ng })
  const byLine = useMemo(() => {
    const map = new Map();
    const add = (line, key, station, ok, ng) => {
      if (!map.has(line)) map.set(line, new Map());
      const m = map.get(line);
      const k = `${key}|${station}`;
      const cur = m.get(k) || { total: 0, ng: 0 };
      m.set(k, { total: cur.total + ok + ng, ng: cur.ng + ng });
    };
    if (hourly) for (const h of data.hours || []) add(h.line, h.bucket, h.station, h.ok, h.ng);
    else for (const d of data.days || []) add(d.line, d.date, d.station, d.ok, d.ng); // รวมกะเช้า + ดึก ของวันเดียวกัน (station เดียวกัน)
    return map;
  }, [data, hourly]);

  const palette = isDarkMode ? SERIES.dark : SERIES.light;

  const [openLines, setOpenLines] = useState(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || "[]"));
    } catch {
      return new Set();
    }
  });
  const saveOpen = (next) => {
    setOpenLines(next);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
    } catch {
      // ไม่จำก็ไม่เป็นไร
    }
  };
  const toggleLine = (line) => {
    const next = new Set(openLines);
    if (next.has(line)) next.delete(line);
    else next.add(line);
    saveOpen(next);
  };
  const btn = `px-3 py-1.5 rounded-lg text-xs font-bold border ${isDarkMode ? "border-slate-600 text-slate-300" : "border-gray-300 text-gray-600"}`;

  if (!data.lines.length) return null;
  return (
    <div className="space-y-3 p-3">
      <div className="flex gap-2">
        <button type="button" className={btn} onClick={() => saveOpen(new Set(data.lines.map((l) => l.line)))}>กางทั้งหมด</button>
        <button type="button" className={btn} onClick={() => saveOpen(new Set())}>ย่อทั้งหมด</button>
      </div>
      {data.lines.map((l) => {
        const stations = l.stations.map((s) => s.station); // เรียงตามชื่อ — สีคงที่ตามลำดับนี้
        const colorOf = (s) => {
          const i = stations.indexOf(s);
          return i >= 0 && i < MAX_SERIES ? palette[i] : isDarkMode ? "#9c9c9c" : "#8a8a8a";
        };
        return (
          <LineChart key={l.line} line={l.line} stations={stations} buckets={buckets} values={byLine.get(l.line) || new Map()}
            colorOf={colorOf} isDarkMode={isDarkMode} hourly={hourly}
            open={openLines.has(l.line)} onToggle={() => toggleLine(l.line)} />
        );
      })}
      {data.lines.some((l) => l.stations.length > MAX_SERIES) && (
        <p className="text-[11px] text-gray-400">Line ที่มีเกิน {MAX_SERIES} station ซ่อน station ที่เหลือไว้ก่อน (คลิกชื่อเพื่อแสดง)</p>
      )}
    </div>
  );
}
