import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, station, fmtTime, ui } from "./chromaApi";

// 🌡️ คอมเทส Thermistor (Themister_Real) ในหน้า Test Config — สถานะ + ตั้งค่าจากเว็บ
//  สัญญา API (คอมเทส HTTPS port 8444): GET /status, GET /config → { values, options, busy }, PUT /config { <key>: value } → { ok, applied, errors, values }
//  รายละเอียดอยู่ที่ D:\Themister_Test\Themister_Real\CLAUDE.md (หัวข้อ Remote / Dashboard)

const FIELDS = {
  plcIp: "PLC IP", plcPort: "PLC Port", plcSlave: "PLC Slave ID", keyenceIp: "Keyence IP", keyencePort: "Keyence Port",
  dmmDevice: "DMM (USB)", mesMode: "MES / No MES", line: "Line", station: "Station", mo: "MO", mesDelaySec: "Delay ก่อนส่ง MES (วิ)",
  scanMode: "Manual / Auto", popup: "Popup เมื่อ FAIL", recipeId: "Step (recipe)", mn: "ที่อยู่ M (ปุ่ม MN1-12)",
};

function Dot({ ok, label }) {
  return (
    <span className="inline-flex items-center gap-1.5 mr-4">
      <span className={`w-2.5 h-2.5 rounded-full ${ok ? "bg-emerald-500" : "bg-rose-500"}`} />
      {label}
    </span>
  );
}

const same = (a, b) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");

export default function ThermistorPanel({ stationId, status, isDarkMode, ask, toast, onSaved }) {
  const u = ui(isDarkMode);
  const [cfg, setCfg] = useState(null); // { values, options, busy }
  const [edit, setEdit] = useState(null); // values ที่กำลังแก้
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [moList, setMoList] = useState(null); // MO ของ Line ที่เลือกใหม่ (ดึงจาก MES ผ่าน server)

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await station(stationId, "/config");
      setCfg(r);
      setEdit(r.values || {});
      setMoList(null);
    } catch (e) {
      toast(e.message, true);
    } finally {
      setLoading(false);
    }
  }, [stationId, toast]);

  useEffect(() => {
    load();
  }, [load]);

  const opt = cfg?.options || {};
  const v = useMemo(() => edit || {}, [edit]);
  const set = (k) => (e) => setEdit({ ...v, [k]: e.target.value });
  const lineChanged = cfg && v.line !== cfg.values?.line;

  // เปลี่ยน Line → Station / MO ต้องเลือกใหม่ / MO ดึงจาก MES ผ่าน server (ใช้ไม่ได้ = เลือกที่คอมเทสหลังบันทึก)
  useEffect(() => {
    if (!lineChanged || !v.line) return;
    let stop = false;
    apiGet(`/api/mes/molist?line=${encodeURIComponent(v.line)}`)
      .then((r) => !stop && setMoList((r.data || []).map((m) => ({ mo: m.mo, model: m.model }))))
      .catch(() => !stop && setMoList([]));
    return () => {
      stop = true;
    };
  }, [lineChanged, v.line]);

  const stations = (opt.stationsByLine || {})[v.line] || [];
  const mos = lineChanged ? moList || [] : opt.mos || [];
  const changed = useMemo(
    () => (cfg ? Object.keys(v).filter((k) => !same(v[k], cfg.values?.[k])) : []),
    [cfg, v]
  );
  const busy = status?.busy || cfg?.busy;

  const save = async () => {
    if (!changed.length) return toast("ยังไม่ได้แก้ค่าใด");
    const body = Object.fromEntries(changed.map((k) => [k, v[k]]));
    const ok = await ask({
      title: "ส่งค่าตั้งไปที่คอมเทส?",
      body: (
        <div className="space-y-2">
          <ul className="text-sm space-y-1">
            {changed.map((k) => (
              <li key={k}>
                <b>{FIELDS[k] || k}</b>: <span className="font-mono text-gray-400">{String(k === "mn" ? (cfg.values?.mn || []).join(",") : cfg.values?.[k] ?? "")}</span> →{" "}
                <span className="font-mono">{String(k === "mn" ? (v.mn || []).join(",") : v[k])}</span>
              </li>
            ))}
          </ul>
          {changed.some((k) => ["plcIp", "plcPort", "plcSlave"].includes(k)) && <p className="text-amber-600 text-xs">คอมเทสจะต่อ PLC ใหม่</p>}
          {changed.some((k) => ["keyenceIp", "keyencePort"].includes(k)) && <p className="text-amber-600 text-xs">คอมเทสจะต่อ Keyence ใหม่</p>}
          {changed.includes("line") && <p className="text-amber-600 text-xs">เปลี่ยน Line = พนักงานต้องตรวจสิทธิ์ใหม่ที่คอมเทส</p>}
        </div>
      ),
      okText: "ส่งไปคอมเทส",
    });
    if (!ok) return;
    setSaving(true);
    try {
      const r = await station(stationId, "/config", { method: "PUT", body });
      const errs = r.errors || [];
      if (errs.length) toast(errs.map((e) => `${FIELDS[e.key] || e.key}: ${e.error}`).join(" · "), true);
      else toast(`ตั้งค่าแล้ว ${r.applied?.length ?? changed.length} ค่า`);
      await load();
      onSaved?.();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setSaving(false);
    }
  };

  const field = (k, input, hint) => (
    <div>
      <div className={`${u.lbl} flex justify-between`}>
        <span>{FIELDS[k] || k}</span>
        {cfg && !same(v[k], cfg.values?.[k]) && <span className="text-amber-500">แก้แล้ว</span>}
      </div>
      {input}
      {hint && <div className="text-[11px] text-gray-400 mt-0.5">{hint}</div>}
    </div>
  );
  const cls = (k) => `${u.input} w-full ${cfg && !same(v[k], cfg.values?.[k]) ? "!bg-amber-100 !text-gray-900 !border-amber-400" : ""}`;
  const text = (k, props = {}) => <input className={cls(k)} value={v[k] ?? ""} disabled={busy} onChange={set(k)} {...props} />;
  const select = (k, items, { blank } = {}) => (
    <select className={cls(k)} value={v[k] ?? ""} disabled={busy} onChange={set(k)}>
      {blank && <option value="">{blank}</option>}
      {(items || []).map((it) => {
        const val = typeof it === "object" ? it.id ?? it.mo : it;
        const label = typeof it === "object" ? it.name ?? `${it.mo}${it.model ? ` — ${it.model}` : ""}` : it;
        return <option key={val} value={val}>{label}</option>;
      })}
      {v[k] && !(items || []).some((it) => String(typeof it === "object" ? it.id ?? it.mo : it) === String(v[k])) && <option value={v[k]}>{v[k]}</option>}
    </select>
  );
  const card = (title, children) => (
    <section className={`rounded-2xl border p-4 ${u.card}`}>
      <h3 className={`font-bold mb-3 ${u.text}`}>{title}</h3>
      {children}
    </section>
  );

  const s = status || {};
  const last = s.lastRun;

  return (
    <div className="space-y-4">
      {/* ---------- สถานะ ---------- */}
      <div className="grid gap-4 xl:grid-cols-[1fr_1fr]">
        {card(
          "สถานะเครื่อง",
          <div className="text-sm space-y-2">
            <div className="flex flex-wrap">
              <Dot ok={s.connected?.plc} label="PLC" />
              <Dot ok={s.connected?.keyence} label="Keyence" />
              <Dot ok={s.connected?.dmm} label="DMM" />
              <Dot ok={s.connected?.server} label="Server" />
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1">
              <div className="text-gray-400">สถานะ</div>
              <div className={`font-bold ${s.busy ? "text-blue-500" : ""}`}>{s.busy ? "กำลังทดสอบ" : s.state || "-"}</div>
              <div className="text-gray-400">โหมด</div>
              <div>{s.mode || "-"} · {s.mes?.mode || "-"}</div>
              <div className="text-gray-400">Step (recipe)</div>
              <div>{s.recipe || "-"}</div>
              <div className="text-gray-400">MES</div>
              <div>{[s.mes?.line, s.mes?.station, s.mes?.mo].filter(Boolean).join(" · ") || "-"}{s.mes?.model ? ` (${s.mes.model})` : ""}</div>
              <div className="text-gray-400">พนักงาน</div>
              <div>{s.operator || <span className="text-amber-500">ยังไม่ตรวจสิทธิ์</span>}</div>
              <div className="text-gray-400">คิวส่ง MES</div>
              <div className={s.mes?.queue ? "text-amber-500 font-bold" : ""}>{s.mes?.queue ?? 0} รายการ</div>
              {s.outboxPending > 0 && (
                <>
                  <div className="text-gray-400">ผลเทสค้างส่ง server</div>
                  <div className="text-amber-500 font-bold">{s.outboxPending}</div>
                </>
              )}
            </div>
          </div>
        )}
        {card(
          `ผลล่าสุด ${s.shift ? `· กะ${s.shift.name || ""} OK ${s.shift.ok ?? 0} / NG ${s.shift.ng ?? 0}` : ""}`,
          last ? (
            <div className="text-sm">
              <div className="flex items-center gap-3 mb-2">
                <span className={`px-3 py-1 rounded-xl text-lg font-black ${last.result === "PASS" ? "bg-emerald-500/15 text-emerald-500" : "bg-rose-500/15 text-rose-500"}`}>{last.result}</span>
                <div>
                  <div className="font-mono font-bold">{last.sn || "(ไม่มี SN)"}</div>
                  <div className="text-xs text-gray-400">{fmtTime(last.at)}</div>
                </div>
              </div>
              <table className="w-full">
                <thead><tr><th className={u.th}>Step</th><th className={u.th}>Spec</th><th className={u.th}>ค่าวัด</th><th className={u.th}>ผล</th></tr></thead>
                <tbody>
                  {(last.steps || []).map((st, i) => (
                    <tr key={i} className={`border-t ${u.row}`}>
                      <td className={u.td}>{st.name}</td>
                      <td className={`${u.td} text-xs text-gray-400`}>{st.spec}</td>
                      <td className={`${u.td} font-mono`}>{st.measured}</td>
                      <td className={`${u.td} font-bold ${st.ok ? "text-emerald-500" : "text-rose-500"}`}>{st.ok ? "OK" : "NG"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-sm text-gray-400">ยังไม่มีผลตั้งแต่เปิดโปรแกรม</div>
          )
        )}
      </div>

      {/* ---------- ตั้งค่า ---------- */}
      <section className={`rounded-2xl border p-4 ${u.card}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
          <h3 className={`text-lg font-bold ${u.text}`}>ตั้งค่าคอมเทส</h3>
          <div className="flex gap-2">
            <button className={u.btn} disabled={loading || saving} onClick={load}>{loading ? "กำลังอ่าน..." : "อ่านค่าจากเครื่อง"}</button>
            <button className={u.primary} disabled={!cfg || saving || busy || !changed.length} onClick={save}>
              {saving ? "กำลังส่ง..." : `ส่งไปคอมเทส${changed.length ? ` (${changed.length})` : ""}`}
            </button>
          </div>
        </div>
        <p className="text-xs text-gray-400 mb-3">ค่าที่แก้ (สีเหลือง) ส่งไปที่คอมเทสแล้วบันทึกในเครื่องทันที เหมือนตั้งที่หน้าเครื่อง</p>
        {busy && <div className="mb-3 px-3 py-2 rounded-xl text-sm font-bold bg-amber-500/15 text-amber-600">คอมเทสกำลังทดสอบ — แก้ค่าได้เมื่อเครื่องว่าง</div>}
        {!cfg ? (
          <div className="text-sm text-gray-400">{loading ? "กำลังอ่านค่าตั้ง..." : "อ่านค่าตั้งไม่ได้"}</div>
        ) : (
          <div className="space-y-5">
            <div>
              <div className="text-xs font-bold text-gray-400 mb-2">การทดสอบ</div>
              <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
                {field("recipeId", select("recipeId", opt.recipes, { blank: "— เลือก Step —" }))}
                {field("scanMode", select("scanMode", opt.scanModes || ["Manual", "Auto"]), "Manual = Scanner USB · Auto = Keyence + PLC M3031")}
                {field("popup", select("popup", opt.popups || ["Popup", "No Popup"]))}
                {field("dmmDevice", select("dmmDevice", opt.dmmDevices, { blank: "— ไม่เลือก —" }), "รายการ USB ที่คอมเทสเห็นตอนนี้")}
              </div>
            </div>
            <div>
              <div className="text-xs font-bold text-gray-400 mb-2">MES</div>
              <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
                {field("mesMode", select("mesMode", opt.mesModes || ["MES", "No MES"]))}
                {field(
                  "line",
                  <select className={cls("line")} value={v.line ?? ""} disabled={busy} onChange={(e) => setEdit({ ...v, line: e.target.value, station: "", mo: "" })}>
                    <option value="">— เลือก Line —</option>
                    {(opt.lines || []).map((l) => <option key={l} value={l}>{l}</option>)}
                  </select>
                )}
                {field("station", select("station", stations, { blank: "— เลือก Station —" }))}
                {field("mo", select("mo", mos, { blank: "— เลือก MO —" }), lineChanged && moList && !moList.length ? "ดึงรายการ MO ไม่ได้ — บันทึก Line ก่อนแล้วเลือก MO อีกครั้ง" : null)}
                {field("mesDelaySec", text("mesDelaySec", { type: "number", min: 0, max: 60, step: 0.5 }), "0-60 วินาที นับจากตอนได้ QR")}
              </div>
            </div>
            <div>
              <div className="text-xs font-bold text-gray-400 mb-2">การเชื่อมต่อ</div>
              <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }}>
                {field("plcIp", text("plcIp"))}
                {field("plcPort", text("plcPort", { inputMode: "numeric" }))}
                {field("plcSlave", select("plcSlave", opt.plcSlaves || ["1", "2", "3", "4", "5"]))}
                {field("keyenceIp", text("keyenceIp"))}
                {field("keyencePort", text("keyencePort", { inputMode: "numeric" }))}
              </div>
            </div>
            {Array.isArray(v.mn) && (
              <div>
                <div className={`${u.lbl} flex justify-between`}>
                  <span>{FIELDS.mn}</span>
                  {!same(v.mn, cfg.values?.mn) && <span className="text-amber-500">แก้แล้ว</span>}
                </div>
                <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))" }}>
                  {v.mn.map((m, i) => (
                    <label key={i} className="text-[11px] text-gray-400">
                      MN{i + 1}
                      <input
                        className={`${u.input} w-full font-mono ${m !== cfg.values?.mn?.[i] ? "!bg-amber-100 !text-gray-900 !border-amber-400" : ""}`}
                        value={m}
                        disabled={busy}
                        onChange={(e) => setEdit({ ...v, mn: v.mn.map((x, j) => (j === i ? e.target.value : x)) })}
                      />
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
