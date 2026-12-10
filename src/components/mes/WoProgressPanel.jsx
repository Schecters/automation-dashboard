import { useState, useEffect, useCallback } from "react";
import { socket } from "../../socket";

// 🎯 ความคืบหน้า WO ที่แต่ละ Line กำลังทำ (กล่องบนสุดของหน้า MES Output)
//  - WO = ค่าตั้งของเครื่อง /MES ที่ติดต่อมาใน 12 ชม. / Output, Target = ยอดสะสมทั้ง WO จาก WMS (ไม่ขึ้นกับวันที่ / กะที่เลือก)
//  - GET /api/mes/output-wo-progress (server cache WMS 60 วิ) โหลดใหม่ทุก 60 วิ + socket ต่อใหม่ + กดค้นหา (reloadKey)
//  - ย่อ / กางกล่อง จำในเบราว์เซอร์ `mesOutputWoOpen`
const RELOAD_MS = 60 * 1000;
const OPEN_KEY = "mesOutputWoOpen";
const BAR = { light: "#257de0", dark: "#338ced" }; // สีเดียวกับเส้นแรกของกราฟ

const fmt = (n) => Number(n || 0).toLocaleString("en-US");
const authHeaders = () => {
  const token = localStorage.getItem("token") || localStorage.getItem("sessionToken");
  return { Authorization: `Bearer ${token}` };
};
const fmtDate = (v) => {
  if (!v) return "-";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short" });
};

export default function WoProgressPanel({ lineFilter = "", reloadKey = 0, isDarkMode = false }) {
  const [items, setItems] = useState([]);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== "0");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/mes/output-wo-progress", { headers: authHeaders() });
      const json = await res.json().catch(() => ({}));
      if (!json.success) throw new Error(json.message || `HTTP ${res.status}`);
      setItems(json.data || []);
      setError("");
    } catch (err) {
      setError(`โหลดความคืบหน้า WO ไม่ได้: ${err.message}`);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const timer = setInterval(load, RELOAD_MS);
    socket.on("connect", load);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      socket.off("connect", load);
    };
  }, [load, reloadKey]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      // ไม่จำก็ไม่เป็นไร
    }
  };

  const shown = items.filter((w) => !lineFilter.trim() || w.line === lineFilter.trim());
  const card = isDarkMode ? "bg-[#1E293B] border-slate-700/60" : "bg-white border-gray-200";
  const textMain = isDarkMode ? "text-slate-100" : "text-gray-800";
  const rowBorder = isDarkMode ? "border-slate-700/50" : "border-gray-100";
  const track = isDarkMode ? "bg-slate-700/60" : "bg-gray-100";
  const bar = isDarkMode ? BAR.dark : BAR.light;

  if (loaded && !error && items.length === 0) return null; // ยังไม่มีเครื่องไหนตั้ง WO

  return (
    <div className={`rounded-2xl border ${card}`}>
      <button type="button" onClick={toggle} aria-expanded={open} className="w-full flex items-center gap-2 px-4 py-3 text-left">
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" className={`shrink-0 text-gray-400 transition-transform ${open ? "rotate-90" : ""}`}>
          <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <h3 className={`text-base font-bold ${textMain}`}>ความคืบหน้า WO ที่กำลังทำ</h3>
        <span className="text-xs text-gray-400">
          Output / Target ทั้ง WO จาก WMS · WO จากเครื่อง /MES ที่ใช้งานใน 12 ชม.{!open && shown.length ? ` · ${shown.length} WO` : ""}
        </span>
      </button>

      {open && (
        <div className="px-4 pb-3">
          {error && <div className="mb-2 px-3 py-2 rounded-xl text-sm font-bold bg-rose-500/15 text-rose-500">{error}</div>}
          {!loaded ? (
            <div className="py-4 text-sm text-gray-400">กำลังโหลด...</div>
          ) : shown.length === 0 ? (
            !error && <div className="py-4 text-sm text-gray-400">ไม่มี WO ของ Line นี้ที่กำลังทำ</div>
          ) : (
            <div>
              {shown.map((w, idx) => {
                const p = w.progress;
                const target = p?.target_qty || 0;
                const output = p?.output_qty || 0;
                const ratio = target > 0 ? output / target : 0;
                const done = target > 0 && ratio >= 1;
                const newLine = idx === 0 || shown[idx - 1].line !== w.line;
                const tip = [
                  `เครื่อง: ${w.terminals.join(", ")}`,
                  p ? `Input ${fmt(p.input_qty)} · Output ${fmt(p.output_qty)} · NG ${fmt(p.fail_qty)}` : "",
                  p?.target_date ? `กำหนดเสร็จ: ${fmtDate(p.target_date)}` : "",
                  p?.updated_at ? `WMS อัปเดต: ${fmtDate(p.updated_at)}` : "",
                ].filter(Boolean).join("\n");
                return (
                  <div key={`${w.line}|${w.mo}`} title={tip}
                    className={`grid grid-cols-[7rem_minmax(9rem,14rem)_1fr_16rem] items-center gap-3 py-2 ${newLine && idx > 0 ? `border-t ${rowBorder}` : ""}`}>
                    <div className="font-bold text-blue-500 truncate">{newLine ? w.line || "-" : ""}</div>
                    <div className="min-w-0">
                      <div className={`font-mono text-sm font-bold truncate ${textMain}`}>{w.mo}</div>
                      <div className="text-[11px] text-gray-400 truncate">
                        {w.model || "-"}
                        {!w.online && <span className="ml-1.5 px-1.5 rounded bg-gray-500/15 text-gray-400">ไม่มีเครื่องออนไลน์</span>}
                      </div>
                    </div>
                    {w.error ? (
                      <div className="col-span-2 text-xs font-bold text-amber-500">⚠ {w.error}</div>
                    ) : (
                      <>
                        <div className={`h-2.5 rounded-full overflow-hidden ${track}`} role="progressbar" aria-valuemin={0} aria-valuemax={100}
                          aria-valuenow={Math.round(Math.min(ratio, 1) * 100)} aria-label={`WO ${w.mo}`}>
                          <div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.min(ratio, 1) * 100}%`, background: bar }} />
                        </div>
                        <div className="flex items-baseline gap-2 justify-end">
                          <span className="text-xs text-gray-400 tabular-nums">{fmt(output)} / {target > 0 ? fmt(target) : "-"}</span>
                          <span className={`text-lg font-bold tabular-nums ${textMain}`}>{target > 0 ? `${(ratio * 100).toFixed(1)}%` : "-"}</span>
                          {done && <span className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600">✓ ครบเป้า</span>}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
