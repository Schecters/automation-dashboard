// 🎨 class ที่ใช้ร่วมกันในหน้า /MES (MesUpdate และส่วนย่อย) + ป้ายผล / สถานะ station
export const mesStyles = (isDarkMode) => ({
  card: isDarkMode ? "bg-[#1E293B] border-slate-700/60" : "bg-white border-gray-200",
  input: `px-3 py-2 rounded-xl border text-xs outline-none focus:border-blue-500 disabled:opacity-50 ${
    isDarkMode ? "bg-slate-900 border-slate-700 text-slate-100" : "bg-white border-gray-300 text-gray-800"
  }`,
  textMain: isDarkMode ? "text-slate-100" : "text-gray-800",
  label: "text-[11px] font-bold text-gray-400 block mb-1",
  btnPrimary: "px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40",
  btnGhost: `px-3 py-2 rounded-xl text-xs font-bold border disabled:opacity-40 ${
    isDarkMode ? "border-slate-600 text-slate-300 hover:bg-slate-700" : "border-gray-300 text-gray-600 hover:bg-gray-100"
  }`,
});

export const resultBadge = (result) => (
  <span
    className={`px-2 py-0.5 rounded-md text-[10px] font-black border ${
      result === "FAIL" ? "border-rose-500 text-rose-500" : "border-emerald-500 text-emerald-500"
    }`}
  >
    {result}
  </span>
);

export const statusPill = (rt) => {
  if (!rt?.status) return <span className="text-[11px] text-gray-400">รอสแกน</span>;
  const cls = {
    ok: "bg-emerald-600 text-white",
    skipped: "bg-slate-500 text-white",
    sending: "bg-amber-500 text-white",
    waiting: "bg-slate-400 text-white",
    stopped: "bg-slate-400 text-white",
    error: "bg-rose-600 text-white",
  }[rt.status];
  const txt = { ok: "สำเร็จ", skipped: "ซ้ำ", sending: "กำลังส่ง", waiting: "รอส่ง", stopped: "ไม่ได้ส่ง", error: "ผิดพลาด" }[
    rt.status
  ];
  return (
    <>
      {rt.result && rt.status !== "waiting" && rt.status !== "stopped" && resultBadge(rt.result)}
      <span className={`px-2 py-0.5 rounded-md text-[10px] font-black ${cls}`}>{txt}</span>
    </>
  );
};
