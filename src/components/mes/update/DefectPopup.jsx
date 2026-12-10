import { mesStyles } from "./styles";

// popup งานเสีย: สแกน SN + เลือกอาการ → onSubmit (logic การส่งอยู่ใน MesUpdate: submitDefect / processScan)
//  ระหว่างเปิด ผลสแกนจากเครื่องสแกนเข้า popup แทนการส่งปกติ (MesUpdate routeScan)
export default function DefectPopup({ popup: p, stations, locked, wo, sending, setDefectPopup, onSubmit, isDarkMode = false }) {
  if (!p) return null;
  const { card, input, label, btnGhost } = mesStyles(isDarkMode);
  const lockedList = stations.filter((s) => locked.has(s.id));
  const before = lockedList.slice(0, lockedList.findIndex((s) => s.id === p.stationId));
  const canSend = Boolean(p.sn && p.defectId) && !sending;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className={`w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-3xl border shadow-2xl p-5 space-y-4 ${card}`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-2xl font-black text-rose-500">✖ ส่งงานเสีย — {p.label}</div>
            <div className="text-xs text-gray-400 mt-1">
              {before.length > 0
                ? `จะส่งผ่าน (PASS / INPUT) ที่ ${before.map((s) => s.label || s.station).join(" → ")} ก่อน แล้วส่ง FAIL ที่ ${p.label}`
                : `ส่ง FAIL ที่ ${p.label}`}
              {" "}· WO {wo?.mo || "-"}
            </div>
          </div>
          <button type="button" className={btnGhost} onClick={() => setDefectPopup(null)}>ปิด</button>
        </div>

        <div>
          <label className={label}>1. สแกนงานเสีย (ใช้เครื่องสแกน หรือพิมพ์แล้วกด Enter)</label>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const v = e.currentTarget.elements.defectSn.value.replace(/[}\r\n]/g, "").trim();
              if (v) setDefectPopup((prev) => (prev ? { ...prev, sn: v, source: "Scanner", error: null } : prev));
              e.currentTarget.reset();
            }}
            className="flex gap-2"
          >
            <input name="defectSn" autoFocus autoComplete="off" placeholder="สแกน QR ที่นี่" className={`${input} flex-1 text-base`} />
            <button type="submit" className={btnGhost}>ใช้ SN นี้</button>
          </form>
          <div className={`mt-2 px-4 py-3 rounded-2xl text-center font-mono font-black text-2xl break-all ${
            p.sn ? "bg-rose-500/10 text-rose-500" : `${isDarkMode ? "bg-slate-900" : "bg-gray-50"} text-gray-400 text-base`
          }`}>
            {p.sn || "รอสแกน..."}
          </div>
        </div>

        <div>
          <label className={label}>2. เลือกอาการเสีย (Station {p.station})</label>
          {p.loading ? (
            <div className="text-sm text-gray-400">กำลังโหลด...</div>
          ) : (
            <select
              className={`${input} w-full !text-lg !py-3 font-bold`}
              value={p.defectId ?? ""}
              disabled={p.codes.length === 0}
              onChange={(e) => {
                const id = Number(e.target.value) || null;
                setDefectPopup((prev) => (prev ? { ...prev, defectId: id } : prev));
              }}
            >
              <option value="">— เลือกอาการเสีย —</option>
              {p.codes.map((c) => (
                <option key={c.id} value={c.id}>{c.defect_code} — {c.description}</option>
              ))}
            </select>
          )}
          {p.error && <div className="mt-2 text-sm font-bold text-rose-500">⚠ {p.error}</div>}
        </div>

        <button
          type="button"
          onClick={onSubmit}
          disabled={!canSend}
          className="w-full py-4 rounded-2xl text-xl font-black bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-40"
        >
          {!p.sn ? "สแกนงานเสียก่อน" : !p.defectId ? "เลือกอาการเสียก่อน" : "ส่งงานเสีย"}
        </button>
      </div>
    </div>
  );
}
