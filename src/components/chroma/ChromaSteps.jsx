import { useState } from "react";
import { station, stepKey, subQuery, eng, ui } from "./chromaApi";
import WaveChart from "./WaveChart";
import ChannelPicker from "./ChannelPicker";
import { sameChannels } from "./channels";

// 🧩 Memory + Steps ของคอมเทส: อ่านรายชื่อ memory → โหลด / บันทึกทับ, แก้ parameter ราย step, กราฟ IWT + SAMPLE GET
//  เลียนแบบหน้า Steps ของโปรแกรมทดสอบเดิม (D:\Chroma DCR\src\Chroma19036.Web\wwwroot\steps.html)
const IMPULSE = ["IWT", "ICOMPARE"];
const HV = ["AC", "DC", "IR", "IWT", "ICOMPARE"];
const ZONE_KEYS = ["AREA", "DAR", "FLUT", "LAPL"];
// โหมดการเทสทั้งหมดของ 19036 (ตรงกับ Modes.All ใน D:\Chroma DCR\src\Chroma19036.Core\Protocol\Modes.cs)
const MODES = [
  ["AC", "AC Withstand"], ["DC", "DC Withstand"], ["IR", "Insulation Resistance"], ["DCR", "DC Resistance"],
  ["IWT", "Impulse Winding"], ["ICOMPARE", "IWT Compare"], ["YDELTA", "Δ/Y DCR"], ["HSCC", "High Speed Contact Check"],
  ["OSC", "Open Short Check"], ["LX", "Inductance"], ["LBALANCE", "Inductance Balance"], ["ECONNECT", "External Connect"], ["PA", "Pause"],
];
const isChan = (p) => p.kind === "Channel";
// เทียบค่าที่แก้กับค่าเดิม (channel เทียบแบบไม่สนรูปแบบ 1,2 / 1:2)
// ช่องเปอร์เซ็นต์: แสดง / พิมพ์แค่ตัวเลข (10 = 10%) ตัว % อยู่ท้ายช่อง — ส่งให้คอมเทสเป็น "10%"
const stripPct = (v) => String(v ?? "").replace(/\s*%\s*$/, "");
const withPct = (v) => (/^\s*[-+]?\d*\.?\d+\s*$/.test(String(v ?? "")) ? `${String(v).trim()}%` : String(v ?? "").trim());
const isEdited = (p, v) =>
  isChan(p) ? !sameChannels(v, p.edit ?? "") : p.percent ? stripPct(v).trim() !== stripPct(p.edit) : v !== (p.edit ?? "");
// Pulse ของ IWT = "judge.dummy" เช่น 6.3 = ตัดสิน 6 ครั้ง, ยิงหลอก 3 ครั้ง
const splitPulse = (v) => {
  const n = Number(String(v ?? "").trim());
  if (!Number.isFinite(n) || n <= 0) return { judge: "", dummy: "" };
  const judge = Math.floor(n + 1e-9);
  return { judge: String(judge), dummy: String(Math.round((n - judge) * 10)) };
};

function hint(p) {
  const parts = [];
  if (p.min != null || p.max != null) {
    const f = (v) => (p.percent ? `${(v * 100).toFixed(1)}%` : p.kind === "Int" ? String(v) + (p.unit || "") : eng(v) + (p.unit || ""));
    parts.push(`ช่วง ${p.min != null ? f(p.min) : "…"} – ${p.max != null ? f(p.max) : "…"}`);
  }
  if (p.tokens && p.tokens.length) parts.push(`หรือ ${p.tokens.join(" / ")}`);
  if (p.note) parts.push(p.note);
  return parts.join(" · ");
}

function StepCard({ s, stationId, locked, scanners, isDarkMode, ask, hvConfirm, onReplaced, onDeleted, onModeChanged, toast }) {
  const u = ui(isDarkMode);
  const key = stepKey(s);
  const [edits, setEdits] = useState({}); // path → value ที่พิมพ์
  const [msgs, setMsgs] = useState({}); // path → { ok, text }
  const [busy, setBusy] = useState(false);
  const [waves, setWaves] = useState(null);
  const [showWave, setShowWave] = useState(false);
  const isImpulse = IMPULSE.includes(s.mode);

  const valueOf = (p) => (edits[p.path] !== undefined ? edits[p.path] : p.percent ? stripPct(p.edit) : p.edit ?? "");
  const changed = s.params.filter((p) => p.kind !== "ReadOnly" && edits[p.path] !== undefined && isEdited(p, edits[p.path]));
  const chHigh = s.params.find((p) => p.path.toUpperCase() === "CHAN:HIGH" && isChan(p));
  const chLow = s.params.find((p) => p.path.toUpperCase() === "CHAN:LOW" && isChan(p));
  const usePicker = !!(chHigh && chLow);

  const loadWaves = async () => {
    setBusy(true);
    try {
      setWaves(await station(stationId, `/steps/${s.main}/waves${subQuery(s)}`));
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  const write = async () => {
    if (!changed.length) return toast("ยังไม่ได้แก้ค่าใด");
    const emptyCh = changed.find((p) => isChan(p) && !String(valueOf(p)).trim());
    if (emptyCh) return toast(`${emptyCh.label}: ต้องเลือกอย่างน้อย 1 channel`, true);
    const values = Object.fromEntries(changed.map((p) => [p.path, p.percent ? withPct(valueOf(p)) : valueOf(p)]));
    const ok = await ask({
      title: `เขียน STEP ${key} ลงเครื่อง?`,
      body: (
        <ul className="list-disc pl-5 text-sm">
          {Object.entries(values).map(([k, v]) => (
            <li key={k}><span className="font-mono">{k}</span> → <b>{v}</b></li>
          ))}
        </ul>
      ),
      okText: "เขียน",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await station(stationId, `/steps/${s.main}${subQuery(s)}`, { method: "PUT", body: values });
      const m = {};
      let bad = 0;
      (r.results || []).forEach((x) => {
        m[x.path.toUpperCase()] = x.ok ? { ok: true, text: `✔ เขียนแล้ว (${x.display || ""})` } : { ok: false, text: `✖ ${x.error}` };
        if (!x.ok) bad++;
      });
      setMsgs(m);
      // ช่องที่เขียนไม่ผ่าน คงค่าที่พิมพ์ไว้ให้แก้ต่อ
      setEdits(Object.fromEntries(Object.entries(edits).filter(([k]) => m[k.toUpperCase()] && !m[k.toUpperCase()].ok)));
      if (r.step) onReplaced(r.step);
      toast(bad ? `เขียนไม่ผ่าน ${bad} ช่อง` : "เขียนลงเครื่องแล้ว", bad > 0);
      if (r.warning) toast(r.warning);
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  const reload = async () => {
    setBusy(true);
    try {
      onReplaced(await station(stationId, `/steps/${s.main}${subQuery(s)}`));
      setEdits({});
      setMsgs({});
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  const del = async () => {
    const ok = await ask({ title: `ลบ STEP ${key} (${s.mode})?`, body: "step ถัดไปจะเลื่อนขึ้นมาแทน / ยังไม่บันทึกลง memory จนกว่าจะกด บันทึกทับ", okText: "ลบ", danger: true });
    if (!ok) return;
    try {
      await station(stationId, `/steps/${s.main}${subQuery(s)}`, { method: "DELETE" });
      toast("ลบแล้ว");
      onDeleted();
    } catch (e) {
      toast(e.message, true);
    }
  };

  const sampleGet = async () => {
    const token = await hvConfirm(`SAMPLE GET — STEP ${key} (${s.mode})`, <p>ต่อ<b>ชิ้นงานตัวอย่างที่ดี</b>เข้ากับ fixture ก่อน — เครื่องจะจ่าย impulse เพื่อเก็บ waveform มาตรฐาน</p>);
    if (!token) return;
    try {
      await station(stationId, `/steps/${s.main}/sample${subQuery(s)}`, { method: "POST", body: { token } });
      toast("เริ่ม SAMPLE GET แล้ว — จบแล้วกด อ่านใหม่ ที่กราฟ");
      setShowWave(true);
      setTimeout(loadWaves, 3000);
    } catch (e) {
      toast(e.message, true);
    }
  };

  const zoneVal = (path) => {
    const p = s.params.find((x) => x.path.toUpperCase() === path);
    const n = parseInt(p ? valueOf(p) : "", 10);
    return Number.isFinite(n) ? n : null;
  };
  const zones = ZONE_KEYS.map((k) => ({ key: k, begin: zoneVal(`${k}:SCOP:BEG`), end: zoneVal(`${k}:SCOP:END`) }));

  const changeMode = async (mode) => {
    if (!mode || mode === s.mode) return;
    const ok = await ask({
      title: `เปลี่ยน STEP ${key}: ${s.mode} → ${mode}?`,
      body: (
        <div className="text-sm space-y-1">
          <p>ค่าทุกช่องของ step นี้จะถูก<b>ตั้งใหม่</b>ตามค่าเริ่มต้นของโหมด {mode} (ค่าเดิมหาย)</p>
          {HV.includes(mode) && <p className="text-rose-500 font-bold">{mode} เป็นการเทสไฟแรงสูง — ตรวจ Voltage / Limit / Channel ก่อนเทสทุกครั้ง</p>}
          <p className="text-gray-400">ยังไม่บันทึกลง memory จนกว่าจะกด "บันทึกทับ"</p>
        </div>
      ),
      okText: "เปลี่ยนโหมด",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await station(stationId, `/steps/${s.main}/mode`, { method: "PUT", body: { mode } });
      if (r.ok === false) toast(r.message || (r.errors || []).join("; ") || "เปลี่ยนโหมดไม่สำเร็จ", true);
      else toast(r.message || `STEP ${key} เป็น ${mode} แล้ว`);
      onModeChanged();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  const sections = {};
  s.params.forEach((p) => {
    if (usePicker && (p === chHigh || p === chLow)) return; // แสดงเป็นวงกลมแทน
    (sections[p.section || ""] ||= []).push(p);
  });
  if (usePicker && !sections.Channel) sections.Channel = [];
  const chMsg = [chHigh, chLow].map((p) => p && msgs[p.path.toUpperCase()]).filter(Boolean);

  const input = (p) => {
    const v = valueOf(p);
    const isChanged = edits[p.path] !== undefined && isEdited(p, edits[p.path]);
    const bad = msgs[p.path.toUpperCase()] && !msgs[p.path.toUpperCase()].ok;
    const cls = `${u.input} w-full ${isChanged ? "!bg-amber-100 !text-gray-900 !border-amber-400" : ""} ${bad ? "!border-rose-500" : ""}`;
    const set = (val) => setEdits({ ...edits, [p.path]: val });
    if (p.kind === "ReadOnly") return <input className={cls} value={p.display ?? ""} disabled />;
    const dis = locked || busy;
    if (isImpulse && p.path.toUpperCase() === "PULS") {
      const { judge, dummy } = splitPulse(v);
      const maxJudge = Math.floor(p.max ?? 32);
      const join = (j, d) => set(`${j || 1}.${d || 0}`);
      return (
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[10px] text-gray-400">
            Judge (ยิงตัดสิน)
            <input className={cls} type="number" min={1} max={maxJudge} value={judge} disabled={dis} onChange={(e) => join(e.target.value, dummy)} />
          </label>
          <label className="text-[10px] text-gray-400">
            Dummy (ยิงหลอก)
            <input className={cls} type="number" min={0} max={9} value={dummy} disabled={dis} onChange={(e) => join(judge, e.target.value)} />
          </label>
        </div>
      );
    }
    if (p.kind === "Bool")
      return (
        <select className={cls} value={v} disabled={dis} onChange={(e) => set(e.target.value)}>
          <option>ON</option>
          <option>OFF</option>
        </select>
      );
    if (p.kind === "Choice")
      return (
        <select className={cls} value={v} disabled={dis} onChange={(e) => set(e.target.value)}>
          {(p.choices || []).map((c) => <option key={c}>{c}</option>)}
        </select>
      );
    const listId = p.tokens && p.tokens.length ? `tok-${stationId}-${key}-${p.path}` : undefined;
    return (
      <>
        {p.percent ? (
          <div className="relative">
            <input className={`${cls} pr-8`} value={v} disabled={dis} list={listId} autoComplete="off" inputMode="decimal"
              onChange={(e) => set(stripPct(e.target.value))} />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-bold text-gray-400 pointer-events-none">%</span>
          </div>
        ) : (
          <input className={cls} value={v} disabled={dis} list={listId} autoComplete="off" onChange={(e) => set(e.target.value)} />
        )}
        {listId && <datalist id={listId}>{p.tokens.map((t) => <option key={t} value={t} />)}</datalist>}
      </>
    );
  };

  return (
    <section className={`rounded-2xl border p-4 ${u.card} ${HV.includes(s.mode) ? "border-l-4 !border-l-rose-500" : ""}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h3 className={`text-lg font-bold flex flex-wrap items-center gap-2 ${u.text}`}>
          <span>STEP {key}</span>
          <select
            className={`${u.input} !py-1 !text-base font-bold ${HV.includes(s.mode) ? "!text-rose-500" : ""}`}
            value={s.mode}
            disabled={locked || busy || s.sub != null}
            title={s.sub != null ? "step ย่อยเปลี่ยนโหมดไม่ได้" : "เปลี่ยนโหมดการเทสของ step นี้"}
            onChange={(e) => changeMode(e.target.value)}
          >
            {!MODES.some(([m]) => m === s.mode) && <option value={s.mode}>{s.mode}</option>}
            {MODES.map(([m, label]) => (
              <option key={m} value={m}>{m} — {label}</option>
            ))}
          </select>
          <span className="text-xs font-normal text-gray-400">{s.modeLabel}{s.subCount ? ` · sub ${s.subCount}` : ""}</span>
        </h3>
        <div className="flex flex-wrap gap-2">
          {isImpulse && (
            <button className={u.btn} onClick={() => { setShowWave(!showWave); if (!waves && !showWave) loadWaves(); }}>
              📈 กราฟ Sample
            </button>
          )}
          {isImpulse && <button className={u.btn} disabled={locked || busy} onClick={sampleGet}>SAMPLE GET</button>}
          <button className={u.btn} disabled={busy} onClick={reload}>อ่านใหม่</button>
          <button className={u.primary} disabled={locked || busy || !changed.length} onClick={write}>
            เขียนลงเครื่อง{changed.length ? ` (${changed.length})` : ""}
          </button>
          <button className={u.btn} disabled={locked || busy} onClick={del}>ลบ step</button>
        </div>
      </div>

      {isImpulse && showWave && (
        <div className="mb-3">
          <div className="flex justify-end mb-1">
            <button className={`${u.btn} !py-1 !text-xs`} disabled={busy} onClick={loadWaves}>{busy ? "กำลังอ่าน..." : "อ่านกราฟใหม่"}</button>
          </div>
          <WaveChart sample={waves?.sample || null} last={waves?.last || null} zones={zones} />
        </div>
      )}

      {Object.entries(sections).map(([sec, items]) => (
        <div key={sec}>
          {sec && <div className="text-xs font-bold text-gray-400 mt-3 mb-1">{sec}</div>}
          {sec === "Flutter" && isImpulse && (
            <div className={`text-[11px] rounded-lg px-3 py-2 mb-2 ${u.soft} text-gray-500`}>
              <b>Flutter</b> = วัด<b>ความยาวรวมของ waveform</b> (first-order differential) ช่วง <b>begin–end</b> (จุดที่ 1-512 แถบสีบนกราฟ)
              — ใช้จับ <b>corona / partial discharge</b> ที่ทำให้คลื่นสั่นเล็ก ๆ ซึ่ง Area จับไม่ได้ เพราะพลังงานน้อย
              · <b>LIMIT+</b> 1-9999 หรือ OFF · ตั้งโดยดู <b>Sample Flutter</b> (ค่าของชิ้นงานดีหลัง SAMPLE GET) แล้วตั้งสูงกว่าเล็กน้อย
              · เกิน = <b>FLUTTER FAIL</b> · ตัดสินจากการยิงตาม <b>Pulse Judge</b> (Dummy ยิงก่อนโดยไม่ตัดสิน)
            </div>
          )}
          {sec === "Channel" && usePicker && (
            <div className="mb-3">
              <ChannelPicker
                high={valueOf(chHigh)}
                low={valueOf(chLow)}
                scanners={scanners}
                isDarkMode={isDarkMode}
                disabled={locked || busy}
                onChange={(h, l) => {
                  const next = { ...edits };
                  for (const [p, v] of [[chHigh, h], [chLow, l]]) {
                    if (isEdited(p, v)) next[p.path] = v;
                    else delete next[p.path];
                  }
                  setEdits(next);
                }}
              />
              {chMsg.map((m, i) => (
                <div key={i} className={`text-[11px] font-bold ${m.ok ? "text-emerald-500" : "text-rose-500"}`}>{m.text}</div>
              ))}
              {[chHigh, chLow].map((p) => p.error && <div key={p.path} className="text-[11px] text-rose-500">{p.label}: {p.error}</div>)}
            </div>
          )}
          <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))" }}>
            {items.map((p) => {
              const m = msgs[p.path.toUpperCase()];
              return (
                <div key={p.path}>
                  <div className="flex justify-between text-[11px] font-bold text-gray-400 mb-1">
                    <span>{p.label}{p.unit ? ` (${p.unit})` : ""}</span>
                    <span className="font-mono font-normal">{p.path}</span>
                  </div>
                  {input(p)}
                  {p.error && <div className="text-[11px] text-rose-500">{p.error}</div>}
                  <div className="text-[11px] text-gray-400">{hint(p)}</div>
                  {m && <div className={`text-[11px] font-bold ${m.ok ? "text-emerald-500" : "text-rose-500"}`}>{m.text}</div>}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

export default function ChromaSteps({ stationId, status, isDarkMode, ask, hvConfirm, toast }) {
  const u = ui(isDarkMode);
  const [steps, setSteps] = useState(null);
  const [loading, setLoading] = useState(false);
  const [pgFrom, setPgFrom] = useState(1);
  const [programs, setPrograms] = useState(null);
  const [pgLoading, setPgLoading] = useState(false);
  const locked = status?.mode === "Auto" || (status?.state && status.state !== "Idle");
  const [gen, setGen] = useState(0); // อ่านใหม่ทั้งหมด (แทรก / ลบ / เปลี่ยนโหมด) → การ์ดทุกใบเริ่มใหม่ ไม่ให้ค่าที่พิมพ์ค้างไปติด step อื่นที่เลื่อนมา
  const [insertAt, setInsertAt] = useState(null); // ตำแหน่ง step ใหม่ (1 = ก่อน step แรก)
  const [insertMode, setInsertMode] = useState("DCR");
  const [inserting, setInserting] = useState(false);

  const doInsert = async () => {
    const at = insertAt;
    setInserting(true);
    try {
      const r = await station(stationId, "/steps", { method: "POST", body: { mode: insertMode, at } });
      if (r.ok === false) {
        toast(r.message || (r.errors || []).join("; ") || "เพิ่ม step ไม่สำเร็จ", true);
      } else {
        toast(r.message || `เพิ่ม STEP ${at} (${insertMode}) แล้ว`);
        (r.warnings || []).forEach((w) => toast(w));
      }
      setInsertAt(null);
      readAll();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setInserting(false);
    }
  };

  const mains = (steps || []).filter((x) => x.sub == null);
  const insertBar = (at) => (
    <div key={`ins-${at}`} className="group relative flex items-center justify-center h-5 -my-1.5">
      <div className={`absolute inset-x-6 top-1/2 border-t-2 border-dashed transition ${isDarkMode ? "border-slate-700 group-hover:border-blue-500" : "border-gray-200 group-hover:border-blue-400"}`} />
      <button
        type="button"
        disabled={locked}
        onClick={() => setInsertAt(at)}
        className={`relative z-10 px-3 py-0.5 rounded-full text-xs font-bold border opacity-60 group-hover:opacity-100 transition disabled:opacity-30 ${
          isDarkMode ? "bg-slate-800 border-slate-600 text-slate-200 hover:bg-blue-600 hover:border-blue-600" : "bg-white border-gray-300 text-gray-600 hover:bg-blue-600 hover:text-white hover:border-blue-600"
        }`}
      >
        ＋ {at > mains.length ? "เพิ่ม step ต่อท้าย" : `แทรก step ที่ ${at}`}
      </button>
    </div>
  );

  const readAll = async () => {
    setLoading(true);
    try {
      const r = await station(stationId, "/steps");
      setSteps(r.steps || []);
      setGen((g) => g + 1);
      toast(`อ่าน ${r.total ?? (r.steps || []).length} step แล้ว`);
    } catch (e) {
      toast(e.message, true);
    } finally {
      setLoading(false);
    }
  };

  const loadPrograms = async (from = pgFrom) => {
    setPgLoading(true);
    try {
      setPrograms(await station(stationId, `/programs?from=${from}&count=20`));
    } catch (e) {
      toast(e.message, true);
      setPrograms(null);
    } finally {
      setPgLoading(false);
    }
  };

  const recall = async (p) => {
    const ok = await ask({ title: `โหลด memory ${p.index} (${p.name})?`, body: "step ที่ใช้งานอยู่จะถูกแทนด้วย step ใน memory นี้ — โหมด Auto จะเทสด้วย memory นี้", okText: "โหลด" });
    if (!ok) return;
    try {
      const r = await station(stationId, `/programs/${p.index}/recall`, { method: "POST", body: {} });
      toast(r.ok === false ? (r.errors || []).join("; ") : `โหลดแล้ว (${r.total ?? ""} step)`, r.ok === false);
      readAll();
    } catch (e) {
      toast(e.message, true);
    }
  };

  const save = async (p) => {
    const name = window.prompt(`ชื่อ memory ${p.index} (ภาษาอังกฤษ / ตัวเลข, เว้นว่าง = ชื่อเดิม)`, p.name || "");
    if (name === null) return;
    const ok = await ask({ title: `บันทึก step ปัจจุบันทับ memory ${p.index}?`, body: "ของเดิมใน memory นี้จะถูกเขียนทับ (คอมเทสเก็บสำเนาก่อนบันทึก)", okText: "บันทึกทับ", danger: true });
    if (!ok) return;
    try {
      const r = await station(stationId, `/programs/${p.index}/save`, { method: "POST", body: { name } });
      toast(r.ok === false ? (r.errors || []).join("; ") : "บันทึกแล้ว", r.ok === false);
      loadPrograms();
    } catch (e) {
      toast(e.message, true);
    }
  };

  const page = (d) => {
    const f = Math.min(181, Math.max(1, pgFrom + d));
    setPgFrom(f);
    loadPrograms(f);
  };

  return (
    <div className="space-y-4">
      <section className={`rounded-2xl border p-4 ${u.card}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <h3 className={`text-lg font-bold ${u.text}`}>โปรแกรม (memory 1-200)</h3>
          <div className="flex items-center gap-2">
            <button className={u.btn} onClick={() => page(-20)} disabled={pgFrom <= 1}>◀</button>
            <span className="font-mono text-sm">{pgFrom}-{Math.min(200, pgFrom + 19)}</span>
            <button className={u.btn} onClick={() => page(20)} disabled={pgFrom >= 181}>▶</button>
            <button className={u.btn} onClick={() => loadPrograms()} disabled={pgLoading}>{pgLoading ? "กำลังอ่าน..." : "อ่านรายชื่อ"}</button>
          </div>
        </div>
        {status?.memory && (
          <div className="text-sm mb-2">
            ใช้งานอยู่: <b>#{status.memory.no} {status.memory.name}</b> ({status.memory.steps} step)
          </div>
        )}
        {programs && (
          <div className="overflow-x-auto max-h-80">
            <table className="w-full">
              <thead><tr><th className={u.th}>#</th><th className={u.th}>ชื่อ</th><th className={u.th}>Steps</th><th className={u.th}></th></tr></thead>
              <tbody>
                {programs.map((p) => (
                  <tr key={p.index} className={`border-t ${u.row}`}>
                    <td className={u.td}>{p.index}</td>
                    <td className={u.td}>{p.name || <span className="text-gray-400">(ว่าง)</span>}</td>
                    <td className={u.td}>{p.steps ?? ""}</td>
                    <td className={`${u.td} flex gap-2`}>
                      <button className={`${u.btn} !py-1`} disabled={locked || !p.steps} onClick={() => recall(p)}>โหลด</button>
                      <button className={`${u.btn} !py-1`} disabled={locked} onClick={() => save(p)}>บันทึกทับ</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={`rounded-2xl border p-4 ${u.card}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className={`text-lg font-bold ${u.text}`}>Step การเทส (ค่าที่ใช้งานอยู่ในเครื่อง)</h3>
            <p className="text-xs text-gray-400 mt-1">
              แก้ค่าในช่อง (สีเหลือง = แก้แล้วยังไม่เขียน) → "เขียนลงเครื่อง" ส่งเฉพาะช่องที่เปลี่ยน · ใส่ prefix ได้ เช่น 1.5k, 3m, 50M, OFF, CONT, KEY · ช่อง % พิมพ์แค่ตัวเลข (10 = 10%)
              · ถ้าจะเก็บถาวรต้องกด "บันทึกทับ" memory
            </p>
          </div>
          <button className={u.primary} onClick={readAll} disabled={loading}>{loading ? "กำลังอ่าน (~10 วิ)..." : "อ่าน step จากเครื่อง"}</button>
        </div>
        {locked && <div className="mt-2 px-3 py-2 rounded-xl text-sm font-bold bg-amber-500/15 text-amber-600">โหมด Auto / เครื่องไม่ว่าง — แก้ค่า / โหลด / บันทึกไม่ได้</div>}
      </section>

      {steps && steps.length === 0 && <div className="text-sm text-gray-400">เครื่องยังไม่มี step — โหลด memory ด้านบน หรือเพิ่ม step ใหม่</div>}
      {steps && insertBar(1)}
      {steps &&
        steps.map((s, i) => (
          <div key={`${gen}-${stepKey(s)}-${s.mode}`} className="space-y-4">
            <StepCard
              s={s}
              stationId={stationId}
              locked={locked}
              scanners={status?.scanners}
              isDarkMode={isDarkMode}
              ask={ask}
              hvConfirm={hvConfirm}
              toast={toast}
              onReplaced={(fresh) => setSteps((list) => list.map((x, j) => (j === i ? fresh : x)))}
              onDeleted={readAll}
              onModeChanged={readAll}
            />
            {/* แทรกได้หลัง step หลักเท่านั้น (ไม่แทรกระหว่าง step ย่อย) */}
            {s.sub == null && !(steps[i + 1] && steps[i + 1].sub != null) && insertBar(s.main + 1)}
          </div>
        ))}

      {insertAt != null && (
        <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4" onClick={() => !inserting && setInsertAt(null)}>
          <div
            className={`rounded-2xl border p-5 w-full max-w-xl ${isDarkMode ? "bg-[#1E293B] border-slate-700 text-slate-100" : "bg-white border-gray-200 text-gray-800"}`}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <h3 className="text-lg font-bold mb-1">{insertAt > mains.length ? `เพิ่ม STEP ${insertAt} ต่อท้าย` : `แทรก STEP ใหม่ที่ตำแหน่ง ${insertAt}`}</h3>
            <p className="text-xs text-gray-400 mb-3">เลือกโหมดการเทส</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-3">
              {MODES.map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setInsertMode(m)}
                  className={`text-left rounded-xl border-2 px-3 py-2 transition ${
                    insertMode === m
                      ? "border-blue-600 bg-blue-600/10"
                      : isDarkMode ? "border-slate-700 hover:border-slate-500" : "border-gray-200 hover:border-gray-400"
                  }`}
                >
                  <div className={`font-bold text-sm ${HV.includes(m) ? "text-rose-500" : ""}`}>{m}{HV.includes(m) ? " ⚡" : ""}</div>
                  <div className="text-[11px] text-gray-400">{label}</div>
                </button>
              ))}
            </div>
            <ul className="text-xs text-gray-500 list-disc pl-5 space-y-0.5 mb-4">
              {insertAt <= mains.length && <li>STEP {insertAt} ถึง {mains.length} เดิมจะเลื่อนลง 1 ตำแหน่ง (คอมเทสคัดลอกค่าไปให้)</li>}
              {insertAt <= mains.length && <li>step IWT ที่ถูกเลื่อน ต้องทำ SAMPLE GET ใหม่ก่อนเทส</li>}
              <li>step ใหม่ได้ค่าเริ่มต้นของเครื่อง — ตั้งค่า / channel ต่อในการ์ดหลังเพิ่ม</li>
              <li>ค่าที่พิมพ์ไว้แต่ยังไม่กด "เขียนลงเครื่อง" จะหาย (หน้าจออ่าน step ใหม่ทั้งหมด)</li>
              <li>ยังไม่บันทึกลง memory จนกว่าจะกด "บันทึกทับ" (ผิดพลาด = กด "โหลด" memory เดิมกลับได้)</li>
            </ul>
            <div className="flex justify-end gap-2">
              <button className={u.btn} disabled={inserting} onClick={() => setInsertAt(null)}>ยกเลิก</button>
              <button className={u.primary} disabled={inserting} onClick={doInsert}>
                {inserting ? "กำลังเพิ่ม..." : insertAt > mains.length ? `เพิ่ม ${insertMode}` : `แทรก ${insertMode} ที่ STEP ${insertAt}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
