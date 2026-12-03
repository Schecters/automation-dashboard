import { useEffect, useRef, useState } from "react";
import { MODULES, parseChannels, formatChannels } from "./channels";

// 🔘 เลือก channel ของ step แบบวงกลม (แทนการพิมพ์ (@1(1,3)) เอง)
//  แถว: Internal CH1-10 (@1) · Scanner 1 CH1-16 (@2) · Scanner 2 CH1-16 (@3)
//  ดับเบิลคลิกวงกลม → เลือก HIGH / LOW / NONE (1 CH เป็นได้อย่างเดียว)
//  ค่าที่ส่งให้เครื่อง: CHAN:HIGH / CHAN:LOW รูปแบบ (@1(1:2),2(5)) — เลขติดกันรวมเป็นช่วง a:b
const STYLE = {
  H: "bg-rose-600 border-rose-700 text-white shadow-[0_0_0_3px_rgba(225,29,72,0.25)]",
  L: "bg-blue-600 border-blue-700 text-white shadow-[0_0_0_3px_rgba(37,99,235,0.25)]",
};

export default function ChannelPicker({ high, low, onChange, disabled, scanners, isDarkMode }) {
  const pHigh = parseChannels(high);
  const pLow = parseChannels(low);
  const state = new Map(); // "mod-ch" → "H" | "L"
  (pHigh || []).forEach(([m, c]) => state.set(`${m}-${c}`, "H"));
  (pLow || []).forEach(([m, c]) => state.set(`${m}-${c}`, "L"));
  const usedMods = new Set([...(pHigh || []), ...(pLow || [])].map(([m]) => m));

  const [menu, setMenu] = useState(null); // { key, mod, ch }
  const [showMods, setShowMods] = useState(() => new Set());
  const boxRef = useRef(null);

  useEffect(() => {
    if (!menu) return undefined;
    const close = (e) => {
      if (e.type === "keydown" ? e.key === "Escape" : !boxRef.current?.contains(e.target)) setMenu(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menu]);

  const setOne = (mod, ch, v) => {
    const next = new Map(state);
    if (v === "N") next.delete(`${mod}-${ch}`);
    else next.set(`${mod}-${ch}`, v);
    const pick = (want) => [...next].filter(([, x]) => x === want).map(([k]) => k.split("-").map(Number));
    onChange(formatChannels(pick("H")), formatChannels(pick("L")));
    setMenu(null);
  };

  // ค่าเดิมอ่านไม่ออก → ไม่แสดงวงกลม (กันค่าหาย) ให้ใช้ช่องพิมพ์แทน
  if (pHigh === null || pLow === null) return null;

  const visible = MODULES.filter(
    (m) => m.mod === 1 || usedMods.has(m.mod) || showMods.has(m.mod) || (Number.isFinite(scanners) && scanners >= m.mod - 1)
  );
  const hidden = MODULES.filter((m) => !visible.includes(m));
  const nHigh = (pHigh || []).length;
  const nLow = (pLow || []).length;
  const idle = isDarkMode ? "bg-slate-800 border-slate-600 text-slate-400 hover:border-slate-400" : "bg-gray-100 border-gray-300 text-gray-500 hover:border-gray-500";

  return (
    <div ref={boxRef} className={`rounded-xl border p-3 ${isDarkMode ? "border-slate-700 bg-slate-900/40" : "border-gray-200 bg-gray-50/60"}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-2 text-xs">
        <span className="flex items-center gap-1"><span className="w-3.5 h-3.5 rounded-full bg-rose-600 inline-block" /> HIGH (HV)</span>
        <span className="flex items-center gap-1"><span className="w-3.5 h-3.5 rounded-full bg-blue-600 inline-block" /> LOW (RTN)</span>
        <span className="flex items-center gap-1"><span className={`w-3.5 h-3.5 rounded-full border inline-block ${idle}`} /> NONE</span>
        <span className="text-gray-400">ดับเบิลคลิกวงกลมเพื่อเลือก</span>
      </div>

      {visible.map((m) => (
        <div key={m.mod} className="flex items-center gap-3 py-1.5">
          <div className="w-20 shrink-0 text-xs font-bold text-gray-400">{m.name}</div>
          <div className="flex flex-wrap gap-1.5">
            {Array.from({ length: m.count }, (_, i) => i + 1).map((ch) => {
              const key = `${m.mod}-${ch}`;
              const v = state.get(key);
              return (
                <div key={ch} className="relative">
                  <button
                    type="button"
                    disabled={disabled}
                    title={`${m.name} CH${ch}: ${v === "H" ? "HIGH" : v === "L" ? "LOW" : "NONE"} — ดับเบิลคลิกเพื่อเปลี่ยน`}
                    onDoubleClick={() => !disabled && setMenu({ key, mod: m.mod, ch })}
                    className={`w-9 h-9 rounded-full border-2 text-[11px] font-bold leading-none flex flex-col items-center justify-center select-none transition disabled:opacity-50 ${
                      v ? STYLE[v] : idle
                    } ${menu?.key === key ? "ring-2 ring-amber-400" : ""}`}
                  >
                    <span>{ch}</span>
                    {v && <span className="text-[8px] opacity-90">{v === "H" ? "HI" : "LO"}</span>}
                  </button>
                  {menu?.key === key && (
                    <div
                      className={`absolute z-30 top-10 left-1/2 -translate-x-1/2 rounded-xl border shadow-lg p-1 flex gap-1 ${
                        isDarkMode ? "bg-slate-800 border-slate-600" : "bg-white border-gray-200"
                      }`}
                    >
                      <button type="button" className="px-2.5 py-1 rounded-lg text-xs font-bold bg-rose-600 text-white hover:bg-rose-700" onClick={() => setOne(m.mod, ch, "H")}>HIGH</button>
                      <button type="button" className="px-2.5 py-1 rounded-lg text-xs font-bold bg-blue-600 text-white hover:bg-blue-700" onClick={() => setOne(m.mod, ch, "L")}>LOW</button>
                      <button
                        type="button"
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${isDarkMode ? "border-slate-500 text-slate-200 hover:bg-slate-700" : "border-gray-300 text-gray-600 hover:bg-gray-100"}`}
                        onClick={() => setOne(m.mod, ch, "N")}
                      >
                        NONE
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}

      <div className="flex flex-wrap items-center justify-between gap-2 mt-2">
        <div className="font-mono text-[11px] text-gray-400">
          HIGH {formatChannels(pHigh) || "—"} · LOW {formatChannels(pLow) || "—"}
        </div>
        {hidden.length > 0 && (
          <div className="flex gap-2">
            {hidden.map((m) => (
              <button
                key={m.mod}
                type="button"
                className="text-xs font-bold text-blue-500 hover:underline"
                onClick={() => setShowMods(new Set([...showMods, m.mod]))}
              >
                + แสดง {m.name}
              </button>
            ))}
          </div>
        )}
      </div>
      {(nHigh === 0 || nLow === 0) && (
        <div className="text-[11px] font-bold text-amber-500 mt-1">
          ⚠ ยังไม่มี {nHigh === 0 ? "HIGH" : ""}{nHigh === 0 && nLow === 0 ? " และ " : ""}{nLow === 0 ? "LOW" : ""} — เขียนลงเครื่องไม่ได้จนกว่าจะเลือกอย่างน้อย 1 CH
        </div>
      )}
    </div>
  );
}
