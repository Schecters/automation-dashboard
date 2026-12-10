import { formatTime } from "./storage";
import { mesStyles } from "./styles";

// กล่อง Work Order (เลือกครั้งเดียว ใช้ทุก station) + Progress จาก WMS — state อยู่ใน MesUpdate / useWoProgress
export default function WoPanel({
  isDarkMode = false, wo, woLine, stationLines, mos, hasLocked, woProgress,
  onSelectLine, onChangeWo, onReloadMo, onReloadProgress,
}) {
  const { card, input, textMain, label, btnGhost } = mesStyles(isDarkMode);
  const p = wo?.mo && woProgress?.data?.mo === wo.mo ? woProgress.data : null;
  const pct = p && p.target_qty > 0 ? Math.min(100, (p.output_qty / p.target_qty) * 100) : 0;
  const fmt = (n) => Number(n || 0).toLocaleString("en-US");
  const fmtDate = (v) =>
    v ? new Date(v).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short" }) : "-";
  const stat = (labelText, value, cls) => (
    <div className={`px-3 py-2 rounded-xl ${isDarkMode ? "bg-slate-900" : "bg-gray-50"}`}>
      <div className="text-[10px] font-bold text-gray-400">{labelText}</div>
      <div className={`text-lg font-black tabular-nums ${cls || textMain}`}>{value}</div>
    </div>
  );

  return (
    <div className={`rounded-2xl border p-4 space-y-3 ${card}`}>
      <div className="flex flex-wrap items-end gap-2">
        <div className="mr-auto">
          <div className={`text-sm font-bold ${textMain}`}>Work Order — ใช้กับทุก station</div>
          <div className="text-[11px] text-gray-400">
            {hasLocked ? "ปลด Lock ทุก station ก่อน ถึงจะเปลี่ยน WO ได้" : "เลือกครั้งเดียว ทุก step ส่ง WO นี้"}
          </div>
        </div>
        {stationLines.length > 1 && (
          <div>
            <label className={label}>Line</label>
            <select className={`${input} w-32`} value={woLine} disabled={hasLocked}
              onChange={(e) => onSelectLine(e.target.value)}>
              {stationLines.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </div>
        )}
        <div className="flex items-end gap-2">
          <div>
            <label className={label}>WO {stationLines.length === 1 ? `(${woLine})` : ""}</label>
            <select className={`${input} w-80 max-w-full`} value={wo?.mo || ""} disabled={hasLocked || !woLine}
              onChange={(e) => onChangeWo(e.target.value)}>
              <option value="">— เลือก WO —</option>
              {wo?.mo && !mos.some((m) => String(m.mo) === wo.mo) && (
                <option value={wo.mo}>{wo.mo} {wo.model ? `— ${wo.model}` : ""}</option>
              )}
              {mos.map((m) => (
                <option key={m.mo} value={m.mo}>{m.mo} — {m.model}</option>
              ))}
            </select>
          </div>
          <button type="button" title="โหลดรายการ WO ใหม่" className={btnGhost} disabled={hasLocked || !woLine}
            onClick={onReloadMo}>↻</button>
        </div>
      </div>

      {wo?.mo && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div className="text-xs text-gray-400">
              Progress (Output / Target) จาก WMS
              {p && <> · <span className={`font-bold ${textMain}`}>{p.model}</span> · {p.line} · กำหนดเสร็จ {fmtDate(p.target_date)}</>}
            </div>
            <div className="flex items-center gap-2 text-[11px] text-gray-400">
              {woProgress?.loading ? "กำลังโหลด..." : woProgress?.at ? `อัปเดต ${formatTime(woProgress.at)}` : ""}
              <button type="button" className={btnGhost} onClick={onReloadProgress} disabled={woProgress?.loading}>↻</button>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className={`flex-1 h-6 rounded-full overflow-hidden ${isDarkMode ? "bg-slate-800" : "bg-gray-200"}`}>
              <div
                className={`h-full rounded-full transition-all duration-700 ${pct >= 100 ? "bg-emerald-500" : "bg-blue-600"}`}
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className={`w-20 text-right text-2xl font-black tabular-nums ${pct >= 100 ? "text-emerald-500" : textMain}`}>
              {p ? `${pct.toFixed(pct > 0 && pct < 10 ? 1 : 0)}%` : "-"}
            </div>
          </div>

          {woProgress?.error && (
            <div className="text-[11px] font-bold text-rose-500">⚠ {woProgress.error}</div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {stat("Output", p ? fmt(p.output_qty) : "-", "text-blue-500")}
            {stat("Target", p ? fmt(p.target_qty) : "-")}
            {stat("คงเหลือ", p ? fmt(Math.max(0, p.target_qty - p.output_qty)) : "-")}
            {stat("Input", p ? fmt(p.input_qty) : "-")}
            {stat("Fail / Scrap", p ? `${fmt(p.fail_qty)} / ${fmt(p.scrap_qty)}` : "-", "text-rose-500")}
          </div>
        </div>
      )}
    </div>
  );
}
