import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { socket } from "../../socket";
import {
  normalizeConfig, normalizeStation, newStationId, scannerSummary, qualKey, MAX_DELAY_SEC, MAX_STATIONS,
} from "../../shared/mesTerminalConfig";

// 🖥️ MES Terminals (แท็บใน Home, admin / me) — เครื่องที่เปิดหน้า /MES ทุกเครื่อง
//  - ดู: ชื่อเครื่อง / IP (server เห็นเอง — DHCP เปลี่ยนก็ตาม) / ออนไลน์ / operator / WO / station ที่ส่ง (+ Lock) / เครื่องสแกน
//  - แก้ค่าตั้ง (ชื่อ, เครื่องสแกน, station, เกณฑ์ความสามารถ, Delay) → server ส่งไปเครื่องทันที
//    (เครื่องที่ Lock station ที่ถูกแก้ → Unlock station นั้น ให้ operator Lock ใหม่)
//  - API: /api/mes/terminals (service MES, เก็บเป็นไฟล์ D:\MES logs\terminals — ไม่ใช้ DB)
const API_URL = "/api";
const RELOAD_MS = 30000;

const authHeaders = (json = false) => {
  const token = localStorage.getItem("token") || localStorage.getItem("sessionToken");
  return { Authorization: `Bearer ${token}`, ...(json ? { "Content-Type": "application/json" } : {}) };
};

const formatTime = (v) =>
  v
    ? new Date(v).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : "-";
const ago = (v) => {
  if (!v) return "-";
  const s = Math.max(0, Math.round((Date.now() - new Date(v).getTime()) / 1000));
  if (s < 60) return `${s} วิที่แล้ว`;
  if (s < 3600) return `${Math.floor(s / 60)} นาทีที่แล้ว`;
  if (s < 86400) return `${Math.floor(s / 3600)} ชม.ที่แล้ว`;
  return formatTime(v);
};
const PAGE_LABEL = { work: "กำลังใช้งาน", login: "หน้า login", settings: "หน้าตั้งค่า" };
const linesOf = (cfg) => [...new Set((cfg?.stations || []).map((s) => s.line).filter(Boolean))];
const browserOf = (ua = "") => (/Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : ua ? "อื่น ๆ" : "-");

const SCANNER_DEFAULT = {
  mode: "tcp", modbus_host: "", tcp_port: 9004, modbus_port: 502, unit_id: 1, register_type: "holding", start_address: 0,
  word_count: 20, byte_order: "BE", clear_after_read: true, baud_rate: 9600, data_bits: 8, parity: "none", stop_bits: 1,
  terminator: "auto", usb_vendor_id: null, usb_product_id: null, port_label: "",
};
const BAUDS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];
const EMPTY_ANN = { text: "", targetType: "all", lines: [], devices: [], level: "info", reload: false, durationSec: 10, hours: 12 };
const DURATIONS = [[5, "5 วินาที"], [10, "10 วินาที"], [30, "30 วินาที"], [60, "1 นาที"], [0, "จนกว่าจะกดรับทราบ"]];
const HOURS = [[1, "1 ชม."], [4, "4 ชม."], [12, "12 ชม. (1 กะ)"], [24, "24 ชม."], [72, "3 วัน"]];
// เหมือน matches() ใน src/api/lib/mesAnnouncements.js
const annMatches = (a, t) => {
  const tg = a.target || { type: "all" };
  if (tg.type === "devices") return (tg.devices || []).includes(t.deviceId);
  if (tg.type === "line") return (tg.lines || []).some((l) => linesOf(t.config).includes(l));
  return true;
};
const SECTION_LABEL = {
  terminal: "ชื่อเครื่อง", scanner: "เครื่องสแกน", stations: "Station ที่ส่ง", wo: "WO", qualStations: "เกณฑ์ความสามารถ", sendOptions: "Delay / ส่งต่อ",
};

export default function MesTerminalsContent({ isDarkMode = false }) {
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState(null);
  const [search, setSearch] = useState("");
  const [onlyOnline, setOnlyOnline] = useState(false);
  const [, setTick] = useState(0); // อัปเดต "x นาทีที่แล้ว"
  const [editing, setEditing] = useState(null); // { deviceId, baseRev, form }
  const [lineInfo, setLineInfo] = useState([]);
  const [lineInfoError, setLineInfoError] = useState("");
  const [saving, setSaving] = useState(false);
  const reloadTimer = useRef(null);
  // 📢 ประกาศไปหน้า /MES
  const [annList, setAnnList] = useState([]);
  const [annForm, setAnnForm] = useState(EMPTY_ANN);
  const [annSending, setAnnSending] = useState(false);
  const [annMessage, setAnnMessage] = useState(null);
  const [showAnnHistory, setShowAnnHistory] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, annRes] = await Promise.all([
        fetch(`${API_URL}/mes/terminals`, { headers: authHeaders() }),
        fetch(`${API_URL}/mes/announcements`, { headers: authHeaders() }).catch(() => null),
      ]);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.message || `HTTP ${res.status}`);
      setList(data.data);
      const ann = annRes ? await annRes.json().catch(() => ({})) : {};
      if (ann.success) setAnnList(ann.data);
      setError("");
    } catch (err) {
      setError(`โหลดรายการเครื่องไม่ได้: ${err.message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const timer = setInterval(load, RELOAD_MS);
    const tick = setInterval(() => setTick((t) => t + 1), 15000);
    const onChanged = () => {
      clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(load, 800);
    };
    socket.on("mes_terminals_changed", onChanged);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      clearInterval(tick);
      clearTimeout(reloadTimer.current);
      socket.off("mes_terminals_changed", onChanged);
    };
  }, [load]);

  const loadLineInfo = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/mes/lineinfo`, { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!data.success) throw new Error(data.message || `HTTP ${res.status}`);
      setLineInfo(data.data);
      setLineInfoError("");
    } catch (err) {
      setLineInfoError(`ดึง Line / Station จาก MES ไม่ได้: ${err.message}`);
    }
  }, []);

  // WO ของแต่ละ Line จาก MES (ชุดเดียวกับหน้า /MES)  line -> { list } | { error } | { loading }
  const [moByLine, setMoByLine] = useState({});
  const loadMoList = useCallback(async (line) => {
    if (!line) return;
    setMoByLine((p) => ({ ...p, [line]: { ...p[line], loading: true } }));
    try {
      const res = await fetch(`${API_URL}/mes/molist?line=${encodeURIComponent(line)}`, { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!data.success) throw new Error(data.message || `HTTP ${res.status}`);
      setMoByLine((p) => ({ ...p, [line]: { list: data.data } }));
    } catch (err) {
      setMoByLine((p) => ({ ...p, [line]: { error: `ดึง WO ของ ${line} ไม่ได้: ${err.message}` } }));
    }
  }, []);

  // ---------- จัดกลุ่มตาม Line ----------
  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const shown = list.filter((t) => {
      if (onlyOnline && !t.online) return false;
      if (!q) return true;
      const hay = [
        t.config?.terminal, t.ip, t.deviceId, t.status?.operator?.name, t.status?.operator?.employee_id, t.status?.wo?.mo,
        ...(t.config?.stations || []).flatMap((s) => [s.line, s.station, s.label]),
      ].join(" ").toLowerCase();
      return hay.includes(q);
    });
    const map = new Map();
    for (const t of shown) {
      const key = linesOf(t.config)[0] || "(ยังไม่มี station)";
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(t);
    }
    return [...map.entries()]
      .sort(([a], [b]) => (a.startsWith("(") ? 1 : b.startsWith("(") ? -1 : a.localeCompare(b)))
      .map(([line, items]) => [line, items.sort((a, b) => (a.config?.terminal || "").localeCompare(b.config?.terminal || ""))]);
  }, [list, search, onlyOnline]);
  const onlineCount = list.filter((t) => t.online).length;

  // ---------- แก้ไข ----------
  const openEditor = (t) => {
    const cfg = normalizeConfig(t.config);
    setEditing({ deviceId: t.deviceId, baseRev: t.rev, original: cfg, form: cfg, stationForm: null, qualForm: { line: "", station: "" } });
    setMessage(null);
    if (lineInfo.length === 0) loadLineInfo();
    const woLine = cfg.wo?.line || linesOf(cfg)[0];
    if (woLine && !moByLine[woLine]?.list) loadMoList(woLine);
  };
  const setForm = (patch) => setEditing((e) => ({ ...e, form: { ...e.form, ...(typeof patch === "function" ? patch(e.form) : patch) } }));
  const setEd = (patch) => setEditing((e) => ({ ...e, ...patch }));

  const changedSections = useMemo(() => {
    if (!editing) return [];
    const a = editing.original;
    const b = normalizeConfig(editing.form);
    return Object.keys(SECTION_LABEL).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  }, [editing]);

  const target = editing ? list.find((t) => t.deviceId === editing.deviceId) : null;

  // บันทึกชนกัน (409: ค่าที่เครื่องเปลี่ยนระหว่างเปิดหน้าแก้ เช่น operator เปลี่ยน WO)
  //  → โหลดค่าล่าสุด แล้วใส่เฉพาะหัวข้อที่ผู้ใช้แก้ทับลงไป (หัวข้ออื่นใช้ค่าล่าสุดของเครื่อง) ให้กดบันทึกอีกครั้ง
  const rebaseEditor = async () => {
    try {
      const res = await fetch(`${API_URL}/mes/terminals`, { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.message || `HTTP ${res.status}`);
      setList(data.data);
      const latest = data.data.find((t) => t.deviceId === editing.deviceId);
      if (!latest) {
        setEditing(null);
        setMessage({ type: "error", text: "เครื่องนี้ถูกลบออกจากรายการแล้ว" });
        return;
      }
      const fresh = normalizeConfig(latest.config);
      const mine = normalizeConfig(editing.form);
      const merged = { ...fresh };
      changedSections.forEach((k) => {
        merged[k] = mine[k];
      });
      const theirs = Object.keys(SECTION_LABEL).filter((k) => JSON.stringify(fresh[k]) !== JSON.stringify(editing.original[k]));
      setEditing((e) => ({ ...e, baseRev: latest.rev, original: fresh, form: merged }));
      setMessage({
        type: "error",
        text: `ระหว่างนี้ค่าที่เครื่องเปลี่ยน (${theirs.map((k) => SECTION_LABEL[k]).join(", ") || "-"}) — โหลดค่าล่าสุดแล้ว` +
          ` และคงสิ่งที่คุณแก้ (${changedSections.map((k) => SECTION_LABEL[k]).join(", ")}) ไว้ ตรวจแล้วกดบันทึกอีกครั้ง`,
      });
    } catch (err) {
      setMessage({ type: "error", text: `ค่าตั้งถูกแก้ไปแล้ว และโหลดค่าล่าสุดไม่ได้: ${err.message} — ปิดแล้วเปิดใหม่` });
    }
  };

  const save = async () => {
    if (!editing || changedSections.length === 0) return;
    const cfg = normalizeConfig(editing.form);
    // WO ต้องเป็นของ Line ที่ยังมี station (ลบ / เปลี่ยน Line ของ station ไปแล้ว = WO เดิมใช้ไม่ได้)
    if (cfg.wo && !linesOf(cfg).includes(cfg.wo.line)) cfg.wo = null;
    if (cfg.scanner && cfg.scanner.mode !== "serial" && !cfg.scanner.modbus_host) {
      setMessage({ type: "error", text: "ใส่ IP เครื่องสแกน หรือเลือก \"ไม่ต่อเครื่องสแกน\"" });
      return;
    }
    const lockedHit = (target?.status?.locked || []).length > 0;
    const ok = window.confirm(
      `บันทึกค่าตั้งของเครื่อง "${cfg.terminal || editing.deviceId}"?\n\nที่เปลี่ยน: ${changedSections.map((k) => SECTION_LABEL[k]).join(", ")}` +
        (target?.online ? "\n\nเครื่องออนไลน์อยู่ — ใช้ค่าใหม่ทันที" : "\n\nเครื่องออฟไลน์ — ใช้ค่าใหม่เมื่อเปิดหน้า /MES ครั้งถัดไป") +
        (lockedHit ? "\nstation ที่ Lock อยู่และค่าเปลี่ยน จะถูก Unlock (operator ต้องกด Lock ใหม่)" : "")
    );
    if (!ok) return;
    setSaving(true);
    try {
      const res = await fetch(`${API_URL}/mes/terminals/${encodeURIComponent(editing.deviceId)}/config`, {
        method: "PUT",
        headers: authHeaders(true),
        body: JSON.stringify({ baseRev: editing.baseRev, config: cfg }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        if (res.status === 409) await rebaseEditor();
        else setMessage({ type: "error", text: data.message || `บันทึกไม่สำเร็จ (HTTP ${res.status})` });
        return;
      }
      setList((prev) => prev.map((t) => (t.deviceId === data.data.deviceId ? data.data : t)));
      setEditing(null);
      setMessage({ type: "ok", text: `บันทึกค่าตั้งของ "${cfg.terminal || editing.deviceId}" แล้ว${target?.online ? " — ส่งไปที่เครื่องแล้ว" : ""}` });
    } catch (err) {
      setMessage({ type: "error", text: `บันทึกไม่สำเร็จ: ${err.message}` });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (t) => {
    if (!window.confirm(`ลบเครื่อง "${t.config?.terminal || t.deviceId}" ออกจากรายการ?\n(ถ้าเครื่องนั้นเปิด /MES อีก จะกลับมาในรายการเอง)`)) return;
    try {
      const res = await fetch(`${API_URL}/mes/terminals/${encodeURIComponent(t.deviceId)}`, { method: "DELETE", headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.message || `HTTP ${res.status}`);
      setList((prev) => prev.filter((x) => x.deviceId !== t.deviceId));
    } catch (err) {
      setMessage({ type: "error", text: `ลบไม่สำเร็จ: ${err.message}` });
    }
  };

  // ---------- ประกาศ ----------
  const allLines = useMemo(() => [...new Set(list.flatMap((t) => linesOf(t.config)))].sort(), [list]);
  const annTarget = { type: annForm.targetType, lines: annForm.lines, devices: annForm.devices };
  const annReach = list.filter((t) => annMatches({ target: annTarget }, t));

  const sendAnnouncement = async () => {
    const text = annForm.text.trim();
    if (!text) return;
    const who = annForm.targetType === "all" ? "ทุกเครื่อง" : `${annReach.length} เครื่อง`;
    if (!window.confirm(`ส่งประกาศไปหน้า /MES (${who} · ออนไลน์ ${annReach.filter((t) => t.online).length})?\n\n${text}`)) return;
    setAnnSending(true);
    try {
      const res = await fetch(`${API_URL}/mes/announcements`, {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({
          text, level: annForm.level, reload: annForm.reload, durationSec: annForm.durationSec, hours: annForm.hours, target: annTarget,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.message || `HTTP ${res.status}`);
      setAnnList((prev) => [{ ...data.data, active: true }, ...prev]);
      setAnnForm((f) => ({ ...f, text: "" }));
      setAnnMessage({ type: "ok", text: "ส่งประกาศแล้ว — เครื่องที่ออนไลน์เห็นทันที / เครื่องที่ปิดอยู่เห็นตอนเปิด (ก่อนหมดอายุ)" });
    } catch (err) {
      setAnnMessage({ type: "error", text: `ส่งประกาศไม่สำเร็จ: ${err.message}` });
    } finally {
      setAnnSending(false);
    }
  };

  const cancelAnn = async (a) => {
    if (!window.confirm("ยกเลิกประกาศนี้? (popup ที่ยังเปิดอยู่จะปิดเอง)")) return;
    try {
      const res = await fetch(`${API_URL}/mes/announcements/${encodeURIComponent(a.id)}/cancel`, { method: "POST", headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.message || `HTTP ${res.status}`);
      setAnnList((prev) => prev.map((x) => (x.id === a.id ? { ...data.data, active: false } : x)));
    } catch (err) {
      setAnnMessage({ type: "error", text: `ยกเลิกไม่สำเร็จ: ${err.message}` });
    }
  };

  // ---------- styles ----------
  const card = isDarkMode ? "bg-[#1E293B] border-slate-700/60" : "bg-white border-gray-200";
  const sub = isDarkMode ? "bg-slate-900/60" : "bg-gray-50";
  const textMain = isDarkMode ? "text-slate-100" : "text-gray-800";
  const input = `px-3 py-2 rounded-xl border text-xs outline-none focus:border-blue-500 disabled:opacity-50 ${
    isDarkMode ? "bg-slate-900 border-slate-700 text-slate-100" : "bg-white border-gray-300 text-gray-800"
  }`;
  const label = "text-[11px] font-bold text-gray-400 block mb-1";
  const btnPrimary = "px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40";
  const btnGhost = `px-3 py-2 rounded-xl text-xs font-bold border disabled:opacity-40 ${
    isDarkMode ? "border-slate-600 text-slate-300 hover:bg-slate-700" : "border-gray-300 text-gray-600 hover:bg-gray-100"
  }`;
  const btnDanger = "px-3 py-2 rounded-xl text-xs font-bold border border-rose-500/40 text-rose-500 hover:bg-rose-500/10 disabled:opacity-40";

  const messageBar = message && (
    <div className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
      message.type === "ok" ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-500" : "bg-rose-500/10 border-rose-500/30 text-rose-500"
    }`}>
      <span>{message.text}</span>
      <button type="button" onClick={() => setMessage(null)} className="opacity-60 hover:opacity-100">✕</button>
    </div>
  );

  const toggleIn = (key, v) =>
    setAnnForm((f) => ({ ...f, [key]: f[key].includes(v) ? f[key].filter((x) => x !== v) : [...f[key], v] }));
  const chip = (active) =>
    `px-2 py-1 rounded-lg text-[11px] font-bold border ${active ? "bg-blue-600 border-blue-600 text-white" : "border-gray-400/40 text-gray-400"}`;

  const renderAnnPanel = () => {
    const shownAnn = showAnnHistory ? annList : annList.filter((a) => a.active);
    return (
      <div className={`rounded-2xl border p-4 space-y-3 ${card}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className={`text-sm font-bold ${textMain}`}>📢 ประกาศไปหน้า /MES</div>
          <span className="text-[11px] text-gray-400">popup บนหน้า /MES — ระหว่าง popup เครื่องสแกนยังส่งงานได้ตามปกติ</span>
        </div>
        {annMessage && (
          <div className={`p-2 rounded-lg border text-xs font-semibold flex justify-between gap-2 ${
            annMessage.type === "ok" ? "border-emerald-500/30 text-emerald-500" : "border-rose-500/30 text-rose-500"}`}>
            <span>{annMessage.text}</span>
            <button type="button" onClick={() => setAnnMessage(null)}>✕</button>
          </div>
        )}
        <textarea className={`${input} w-full`} rows={2} maxLength={1000} placeholder="เช่น กรุณารีเฟรชหน้าจอ / เปลี่ยน WO เป็น ... หลังพักเที่ยง"
          value={annForm.text} onChange={(e) => setAnnForm((f) => ({ ...f, text: e.target.value }))} />
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-bold text-gray-400">ส่งถึง</span>
          {[["all", "ทุกเครื่อง"], ["line", "ตาม Line"], ["devices", "เลือกเครื่อง"]].map(([k, t]) => (
            <button key={k} type="button" className={chip(annForm.targetType === k)} onClick={() => setAnnForm((f) => ({ ...f, targetType: k }))}>{t}</button>
          ))}
          <span className="text-[11px] text-gray-400">
            → {annReach.length} เครื่อง (ออนไลน์ {annReach.filter((t) => t.online).length})
          </span>
        </div>
        {annForm.targetType === "line" && (
          <div className="flex flex-wrap gap-1.5">
            {allLines.length === 0 && <span className="text-[11px] text-gray-400">ยังไม่มีเครื่องที่ตั้ง station</span>}
            {allLines.map((l) => <button key={l} type="button" className={chip(annForm.lines.includes(l))} onClick={() => toggleIn("lines", l)}>{l}</button>)}
          </div>
        )}
        {annForm.targetType === "devices" && (
          <div className="flex flex-wrap gap-1.5">
            {list.map((t) => (
              <button key={t.deviceId} type="button" className={chip(annForm.devices.includes(t.deviceId))} onClick={() => toggleIn("devices", t.deviceId)}>
                {t.online ? "● " : ""}{t.config?.terminal || t.deviceId}{t.ip ? ` · ${t.ip}` : ""}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-[11px] text-gray-400 flex items-center gap-1">
            popup แสดง
            <select className={input} value={annForm.durationSec} onChange={(e) => setAnnForm((f) => ({ ...f, durationSec: Number(e.target.value) }))}>
              {[...new Map([...DURATIONS, ...(DURATIONS.some(([v]) => v === annForm.durationSec) ? [] : [[annForm.durationSec, `${annForm.durationSec} วินาที`]])])]
                .map(([v, t]) => <option key={v} value={v}>{t}</option>)}
            </select>
            <input type="number" min="0" max="600" className={`${input} w-20`} title="กำหนดวินาทีเอง (0 = จนกว่าจะกดรับทราบ)"
              value={annForm.durationSec} onChange={(e) => setAnnForm((f) => ({ ...f, durationSec: Math.min(600, Math.max(0, Math.round(Number(e.target.value) || 0))) }))} />
            วิ
          </label>
          <label className="text-[11px] text-gray-400 flex items-center gap-1">
            หมดอายุใน
            <select className={input} value={annForm.hours} onChange={(e) => setAnnForm((f) => ({ ...f, hours: Number(e.target.value) }))}>
              {HOURS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
            </select>
          </label>
          <label className={`text-xs flex items-center gap-1 ${textMain}`}>
            <input type="checkbox" checked={annForm.level === "urgent"} onChange={(e) => setAnnForm((f) => ({ ...f, level: e.target.checked ? "urgent" : "info" }))} />
            ด่วน (สีแดง)
          </label>
          <label className={`text-xs flex items-center gap-1 ${textMain}`}>
            <input type="checkbox" checked={annForm.reload} onChange={(e) => setAnnForm((f) => ({ ...f, reload: e.target.checked }))} />
            มีปุ่ม "รีเฟรชหน้าจอ"
          </label>
          <button type="button" className={`${btnPrimary} ml-auto`} onClick={sendAnnouncement}
            disabled={annSending || !annForm.text.trim() || (annReach.length === 0 && annForm.targetType !== "all")}>
            {annSending ? "กำลังส่ง..." : "📢 ส่งประกาศ"}
          </button>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-gray-400">{showAnnHistory ? "ประกาศทั้งหมด (7 วัน)" : `ประกาศที่ยังแสดงอยู่ (${shownAnn.length})`}</span>
            <button type="button" className="text-[11px] text-blue-500" onClick={() => setShowAnnHistory((v) => !v)}>
              {showAnnHistory ? "ดูเฉพาะที่ยังแสดง" : "ดูประวัติ"}
            </button>
          </div>
          {shownAnn.map((a) => {
            const reach = list.filter((t) => annMatches(a, t));
            const acks = Object.values(a.acks || {});
            const manual = acks.filter((x) => !x?.auto).length;
            const auto = acks.length - manual;
            const state = a.cancelledAt ? "ยกเลิกแล้ว" : a.active ? `ถึง ${formatTime(a.expiresAt)}` : "หมดอายุ";
            return (
              <div key={a.id} className={`p-2 rounded-xl text-xs flex flex-wrap items-start gap-2 ${sub} ${a.active ? "" : "opacity-60"}`}>
                <div className="flex-1 min-w-0">
                  <div className={`font-bold whitespace-pre-wrap break-words ${a.level === "urgent" ? "text-rose-500" : textMain}`}>{a.text}</div>
                  <div className="text-[10px] text-gray-400">
                    {a.target?.type === "line" ? `Line ${a.target.lines.join(", ")}` : a.target?.type === "devices" ? `${a.target.devices.length} เครื่องที่เลือก` : "ทุกเครื่อง"}
                    {" · "}popup {a.durationSec > 0 ? `${a.durationSec} วิ` : "จนกดรับทราบ"}
                    {" · "}{a.by?.name || a.by?.employee_id} {formatTime(a.at)} · {state}
                    {" · "}<span className="text-emerald-500 font-bold">รับทราบ {manual}</span>
                    {auto > 0 && <> · ปิดเอง {auto}</>} / {reach.length} เครื่อง
                  </div>
                </div>
                {a.active && <button type="button" className={btnDanger} onClick={() => cancelAnn(a)}>ยกเลิก</button>}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // ---------- การ์ดเครื่อง ----------
  const renderTerminal = (t) => {
    const cfg = t.config || normalizeConfig(null);
    const st = t.status || {};
    const locked = new Set(st.locked || []);
    return (
      <div key={t.deviceId} className={`rounded-2xl border p-4 space-y-3 ${card}`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${t.online ? "bg-emerald-500" : "bg-gray-400"}`} />
              <span className={`text-sm font-bold truncate ${cfg.terminal ? textMain : "text-rose-500"}`}>{cfg.terminal || "(ยังไม่ตั้งชื่อ)"}</span>
              {t.online && st.page && (
                <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${st.page === "work" ? "bg-emerald-600 text-white" : "bg-slate-500/20 text-gray-400"}`}>
                  {PAGE_LABEL[st.page] || st.page}
                </span>
              )}
            </div>
            <div className="text-[11px] text-gray-400 mt-1">
              IP <span className={`font-mono font-bold ${textMain}`}>{t.ip || "-"}</span>
              {" · "}{t.online ? "ออนไลน์" : `ล่าสุด ${ago(t.lastSeen)}`}
              {" · "}{browserOf(t.userAgent)}
            </div>
          </div>
          <div className="flex gap-2 shrink-0">
            <button type="button" className={btnPrimary} onClick={() => openEditor(t)}>แก้ไขค่าตั้ง</button>
            {!t.online && <button type="button" className={btnDanger} onClick={() => remove(t)}>ลบ</button>}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
          <div className={`p-2 rounded-xl ${sub}`}>
            <div className="text-gray-400">Operator</div>
            <div className={`font-bold truncate ${textMain}`}>
              {st.operator ? `${st.operator.name || "-"} #${st.operator.employee_id}` : "-"}
            </div>
          </div>
          <div className={`p-2 rounded-xl ${sub}`}>
            <div className="text-gray-400">WO</div>
            <div className={`font-bold truncate ${textMain}`}>{st.wo ? `${st.wo.mo}${st.wo.model ? ` · ${st.wo.model}` : ""}` : "-"}</div>
          </div>
          <div className={`p-2 rounded-xl ${sub}`}>
            <div className="text-gray-400">เครื่องสแกน</div>
            <div className={`font-bold truncate ${cfg.scanner ? textMain : "text-gray-400"}`} title={st.scanner?.text || ""}>
              {cfg.scanner ? scannerSummary(cfg.scanner) : "ไม่ต่อ (สแกนลงช่อง)"}
              {st.scanner && <span className={st.scanner.ok ? "text-emerald-500" : "text-rose-500"}> ●</span>}
            </div>
          </div>
        </div>

        <div className="space-y-1">
          <div className="text-[11px] font-bold text-gray-400">
            ส่ง {cfg.stations.length} station ตามลำดับ
            {cfg.sendOptions.delay_sec > 0 ? ` · รอ ${cfg.sendOptions.delay_sec} วิ ระหว่าง station` : ""}
            {cfg.sendOptions.continue_on_error ? "" : " · หยุดเมื่อไม่สำเร็จ"}
          </div>
          {cfg.stations.length === 0 && <div className="text-xs text-gray-400">ยังไม่มี station</div>}
          {cfg.stations.map((s, i) => (
            <div key={s.id} className="flex items-center gap-2 text-xs">
              <span className="w-5 h-5 shrink-0 rounded-full bg-blue-600 text-white text-[10px] font-black flex items-center justify-center">{i + 1}</span>
              <span className="text-blue-400 font-semibold">{s.line}</span>
              <span className={`font-bold ${textMain}`}>{s.station}</span>
              {s.label && <span className="text-gray-400 truncate">({s.label})</span>}
              {s.send_mode === "input" && <span className="text-amber-500 font-semibold">INPUT</span>}
              {locked.has(s.id) && <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">🔒 Lock</span>}
            </div>
          ))}
        </div>

        <div className="text-[10px] text-gray-400 flex flex-wrap gap-x-3">
          <span>เกณฑ์ความสามารถ: {cfg.qualStations.length ? cfg.qualStations.map((q) => `${q.line}/${q.station}`).join(", ") : "ไม่ตั้ง"}</span>
          <span>
            แก้ล่าสุด {formatTime(t.updatedAt)}
            {t.updatedBy && ` (${t.updatedBy.via === "home" ? "หน้า Home" : "ที่เครื่อง"}${t.updatedBy.name || t.updatedBy.employee_id ? ` · ${t.updatedBy.name || t.updatedBy.employee_id}` : ""})`}
          </span>
          <span className="font-mono">{t.deviceId}</span>
        </div>
      </div>
    );
  };

  // ---------- ตัวแก้ค่าตั้ง ----------
  const lines = [...new Set(lineInfo.map((r) => r.line))].sort();
  const stationsOfLine = (line) =>
    lineInfo.filter((r) => r.line === line).sort((a, b) => String(a.station).localeCompare(String(b.station)));

  const renderEditor = () => {
    if (!editing) return null;
    const f = editing.form;
    const sf = editing.stationForm;
    const qf = editing.qualForm;
    const sc = f.scanner;
    const setScanner = (patch) => setForm({ scanner: { ...(sc || SCANNER_DEFAULT), ...patch } });
    const others = list.filter((t) => t.deviceId !== editing.deviceId && t.config && (t.config.stations.length || t.config.terminal));

    const saveStation = (e) => {
      e.preventDefault();
      const st = normalizeStation({ ...sf, id: sf.id || newStationId() });
      setForm((prev) => ({
        stations: sf.id ? prev.stations.map((s) => (s.id === sf.id ? st : s)) : [...prev.stations, st].slice(0, MAX_STATIONS),
      }));
      setEd({ stationForm: null });
    };
    const move = (i, dir) =>
      setForm((prev) => {
        const next = [...prev.stations];
        const j = i + dir;
        if (j < 0 || j >= next.length) return {};
        [next[i], next[j]] = [next[j], next[i]];
        return { stations: next };
      });

    return (
      <div className="fixed inset-0 z-50 bg-black/50 flex items-start justify-center overflow-y-auto p-4" onClick={() => !saving && setEditing(null)}>
        <div className={`w-full max-w-4xl rounded-2xl border p-5 space-y-4 my-6 ${card}`} onClick={(e) => e.stopPropagation()}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className={`text-lg font-bold ${textMain}`}>แก้ค่าตั้งเครื่อง {editing.original.terminal || editing.deviceId}</div>
              <div className="text-[11px] text-gray-400">
                IP {target?.ip || "-"} · {target?.online ? <span className="text-emerald-500 font-bold">ออนไลน์ — ใช้ค่าใหม่ทันที</span> : "ออฟไลน์ — ใช้ค่าใหม่เมื่อเปิด /MES ครั้งถัดไป"}
              </div>
            </div>
            {others.length > 0 && (
              <select className={`${input} w-64`} value=""
                onChange={(e) => {
                  const src = others.find((t) => t.deviceId === e.target.value);
                  if (!src) return;
                  if (!window.confirm(`คัดลอกค่าตั้งทั้งหมดจาก "${src.config.terminal || src.deviceId}"? (ยังไม่บันทึกจนกว่าจะกดบันทึก)`)) return;
                  // station id ใหม่ — ไม่ให้ชนกับ Lock ของเครื่องต้นทาง
                  setForm({ ...normalizeConfig(src.config), stations: src.config.stations.map((s) => ({ ...s, id: newStationId() })) });
                }}>
                <option value="">คัดลอกค่าตั้งจากเครื่องอื่น…</option>
                {others.map((t) => (
                  <option key={t.deviceId} value={t.deviceId}>
                    {t.config.terminal || t.deviceId} · {t.ip || "-"} {t.online ? "" : "(ออฟไลน์)"}
                  </option>
                ))}
              </select>
            )}
          </div>
          {messageBar}

          {/* 1) ชื่อ */}
          <div className={`rounded-xl p-3 space-y-2 ${sub}`}>
            <div className={`text-sm font-bold ${textMain}`}>1. ชื่อเครื่อง</div>
            <input className={`${input} w-72`} value={f.terminal} maxLength={100} placeholder="เช่น STF32-PC1"
              onChange={(e) => setForm({ terminal: e.target.value })} />
            <p className="text-[11px] text-gray-400">ใช้ระบุเครื่องในไฟล์ประวัติ / ยอด OK-NG ของกะ (เปลี่ยนชื่อ = ยอดกะนับใหม่ตามชื่อใหม่)</p>
          </div>

          {/* 2) เครื่องสแกน */}
          <div className={`rounded-xl p-3 space-y-3 ${sub}`}>
            <div className={`text-sm font-bold ${textMain}`}>2. เครื่องสแกน</div>
            <div className="flex flex-wrap gap-2">
              {[["none", "ไม่ต่อ (สแกนลงช่อง)"], ["tcp", "Keyence TCP"], ["modbus", "Keyence Modbus"], ["serial", "Scanner COM port"]].map(([k, t]) => {
                const active = k === "none" ? !sc : sc?.mode === k;
                return (
                  <button key={k} type="button"
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${active ? "bg-blue-600 border-blue-600 text-white" : "border-gray-400/40 text-gray-400"}`}
                    onClick={() => setForm({ scanner: k === "none" ? null : { ...(sc || SCANNER_DEFAULT), mode: k } })}>
                    {t}
                  </button>
                );
              })}
            </div>
            {sc && sc.mode !== "serial" && (
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
                <div className="col-span-2">
                  <label className={label}>IP เครื่องสแกน</label>
                  <input className={`${input} w-full`} value={sc.modbus_host} placeholder="192.168.0.10" onChange={(e) => setScanner({ modbus_host: e.target.value })} />
                </div>
                {sc.mode === "tcp" ? (
                  <div>
                    <label className={label}>Data port</label>
                    <input type="number" className={`${input} w-full`} value={sc.tcp_port} onChange={(e) => setScanner({ tcp_port: e.target.value })} />
                  </div>
                ) : (
                  <>
                    <div>
                      <label className={label}>Port</label>
                      <input type="number" className={`${input} w-full`} value={sc.modbus_port} onChange={(e) => setScanner({ modbus_port: e.target.value })} />
                    </div>
                    <div>
                      <label className={label}>Unit ID</label>
                      <input type="number" className={`${input} w-full`} value={sc.unit_id} onChange={(e) => setScanner({ unit_id: e.target.value })} />
                    </div>
                    <div>
                      <label className={label}>Register</label>
                      <select className={`${input} w-full`} value={sc.register_type} onChange={(e) => setScanner({ register_type: e.target.value })}>
                        <option value="holding">Holding (4x)</option>
                        <option value="input">Input (3x)</option>
                      </select>
                    </div>
                    <div>
                      <label className={label}>Address เริ่ม</label>
                      <input type="number" className={`${input} w-full`} value={sc.start_address} onChange={(e) => setScanner({ start_address: e.target.value })} />
                    </div>
                    <div>
                      <label className={label}>จำนวน word</label>
                      <input type="number" className={`${input} w-full`} value={sc.word_count} onChange={(e) => setScanner({ word_count: e.target.value })} />
                    </div>
                    <div>
                      <label className={label}>ลำดับ byte</label>
                      <select className={`${input} w-full`} value={sc.byte_order} onChange={(e) => setScanner({ byte_order: e.target.value })}>
                        <option value="BE">Hi-Lo (BE)</option>
                        <option value="LE">Lo-Hi (LE)</option>
                      </select>
                    </div>
                    <label className="col-span-2 sm:col-span-4 lg:col-span-8 flex items-center gap-2 text-xs text-gray-400">
                      <input type="checkbox" checked={sc.clear_after_read} onChange={(e) => setScanner({ clear_after_read: e.target.checked })} />
                      อ่านแล้วล้าง register เป็น 0
                    </label>
                  </>
                )}
              </div>
            )}
            {sc?.mode === "serial" && (
              <div className="space-y-2">
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <div>
                    <label className={label}>Baud rate</label>
                    <select className={`${input} w-full`} value={sc.baud_rate} onChange={(e) => setScanner({ baud_rate: Number(e.target.value) })}>
                      {[...new Set([...BAUDS, sc.baud_rate])].map((b) => <option key={b} value={b}>{b}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className={label}>Data bits</label>
                    <select className={`${input} w-full`} value={sc.data_bits} onChange={(e) => setScanner({ data_bits: Number(e.target.value) })}>
                      <option value={8}>8</option><option value={7}>7</option>
                    </select>
                  </div>
                  <div>
                    <label className={label}>Parity</label>
                    <select className={`${input} w-full`} value={sc.parity} onChange={(e) => setScanner({ parity: e.target.value })}>
                      <option value="none">None</option><option value="even">Even</option><option value="odd">Odd</option>
                    </select>
                  </div>
                  <div>
                    <label className={label}>Stop bits</label>
                    <select className={`${input} w-full`} value={sc.stop_bits} onChange={(e) => setScanner({ stop_bits: Number(e.target.value) })}>
                      <option value={1}>1</option><option value={2}>2</option>
                    </select>
                  </div>
                  <div>
                    <label className={label}>ตัวจบ SN</label>
                    <select className={`${input} w-full`} value={sc.terminator} onChange={(e) => setScanner({ terminator: e.target.value })}>
                      <option value="auto">Auto (CR / LF)</option><option value="CR">CR</option><option value="LF">LF</option><option value="CRLF">CR+LF</option>
                    </select>
                  </div>
                </div>
                <p className="text-[11px] text-amber-500">
                  COM port: {sc.usb_vendor_id != null || sc.port_label ? `ใช้ port เดิม (${sc.port_label || "USB"})` : "ยังไม่ได้เลือก port"} —
                  เลือก / เปลี่ยน port ต้องทำที่หน้า /MES ของเครื่องนั้น (เบราว์เซอร์ให้เลือก COM จากหน้าเครื่องเท่านั้น)
                </p>
              </div>
            )}
            {sc && sc.mode !== "serial" && (
              <p className="text-[11px] text-gray-400">เครื่องนั้นต้องเปิดโปรแกรม MES Bridge — ทดสอบการเชื่อมต่อได้ที่หน้า /MES ของเครื่อง (ตั้งค่า → ทดสอบเชื่อมต่อ)</p>
            )}
          </div>

          {/* 3) Station */}
          <div className={`rounded-xl p-3 space-y-2 ${sub}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className={`text-sm font-bold ${textMain}`}>3. Station ที่ส่ง (บน → ล่าง)</div>
              <div className="flex gap-2">
                <button type="button" className={btnGhost} onClick={loadLineInfo}>↻ โหลด Line จาก MES</button>
                <button type="button" className={btnPrimary} disabled={f.stations.length >= MAX_STATIONS}
                  onClick={() => setEd({ stationForm: { id: null, label: "", line: "", section_name: "", group_name: "", station: "", send_mode: "routing", barcode_prefix: "", barcode_length: 0 } })}>
                  + เพิ่ม station
                </button>
              </div>
            </div>
            {lineInfoError && <div className="text-[11px] text-rose-500">{lineInfoError}</div>}
            {sf && (
              <form onSubmit={saveStation} className={`rounded-xl border p-3 space-y-3 ${isDarkMode ? "border-slate-700" : "border-gray-200"}`}>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className={label}>Line (MES)</label>
                    <select className={`${input} w-full`} value={sf.line} required
                      onChange={(e) => setEd({ stationForm: { ...sf, line: e.target.value, station: "", section_name: "", group_name: "" } })}>
                      <option value="">— เลือก Line —</option>
                      {sf.line && !lines.includes(sf.line) && <option value={sf.line}>{sf.line}</option>}
                      {lines.map((l) => <option key={l} value={l}>{l}</option>)}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className={label}>Station (MES)</label>
                    <select className={`${input} w-full`} required
                      value={sf.station ? `${sf.section_name}|${sf.group_name}|${sf.station}` : ""}
                      onChange={(e) => {
                        const r = stationsOfLine(sf.line).find((x) => `${x.section}|${x.group}|${x.station}` === e.target.value);
                        setEd({ stationForm: { ...sf, station: r?.station || "", section_name: r?.section || "", group_name: r?.group || "" } });
                      }}>
                      <option value="">— เลือก Station —</option>
                      {sf.station && !stationsOfLine(sf.line).some((x) => x.station === sf.station) && (
                        <option value={`${sf.section_name}|${sf.group_name}|${sf.station}`}>{sf.station}</option>
                      )}
                      {stationsOfLine(sf.line).map((r) => (
                        <option key={`${r.section}|${r.group}|${r.station}`} value={`${r.section}|${r.group}|${r.station}`}>
                          {r.station} · {r.section} / {r.group}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={label}>ชื่อเรียก (ไม่บังคับ)</label>
                    <input className={`${input} w-full`} value={sf.label} onChange={(e) => setEd({ stationForm: { ...sf, label: e.target.value } })} />
                  </div>
                  <div>
                    <label className={label}>วิธีส่ง MES</label>
                    <select className={`${input} w-full`} value={sf.send_mode} onChange={(e) => setEd({ stationForm: { ...sf, send_mode: e.target.value } })}>
                      <option value="routing">routing-update (PASS / FAIL)</option>
                      <option value="input">input-update</option>
                    </select>
                  </div>
                  {sf.send_mode === "input" && (
                    <>
                      <div>
                        <label className={label}>Barcode Prefix</label>
                        <input className={`${input} w-full`} value={sf.barcode_prefix} onChange={(e) => setEd({ stationForm: { ...sf, barcode_prefix: e.target.value } })} />
                      </div>
                      <div>
                        <label className={label}>Barcode Length (0 = ไม่กำหนด)</label>
                        <input type="number" min="0" className={`${input} w-full`} value={sf.barcode_length}
                          onChange={(e) => setEd({ stationForm: { ...sf, barcode_length: e.target.value } })} />
                      </div>
                    </>
                  )}
                </div>
                <div className="flex gap-2">
                  <button type="submit" className={btnPrimary}>{sf.id ? "ตกลง" : "เพิ่ม"}</button>
                  <button type="button" className={btnGhost} onClick={() => setEd({ stationForm: null })}>ยกเลิก</button>
                </div>
              </form>
            )}
            {f.stations.length === 0 && <div className="text-xs text-gray-400 py-2">ยังไม่มี station</div>}
            {f.stations.map((s, i) => (
              <div key={s.id} className="flex flex-wrap items-center gap-2 py-1">
                <div className="flex flex-col">
                  <button type="button" className="text-[10px] text-gray-400 hover:text-blue-500 disabled:opacity-20" disabled={i === 0} onClick={() => move(i, -1)}>▲</button>
                  <button type="button" className="text-[10px] text-gray-400 hover:text-blue-500 disabled:opacity-20" disabled={i === f.stations.length - 1} onClick={() => move(i, 1)}>▼</button>
                </div>
                <span className="w-6 h-6 shrink-0 rounded-full bg-blue-600 text-white text-[11px] font-black flex items-center justify-center">{i + 1}</span>
                <div className="flex-1 min-w-0 text-xs">
                  <div className={`font-bold truncate ${textMain}`}>{s.label || s.station}</div>
                  <div className="text-[11px] text-gray-400">
                    <span className="text-blue-400 font-semibold">{s.line}</span> · {s.station} · {s.section_name}/{s.group_name} ·{" "}
                    <span className={s.send_mode === "input" ? "text-amber-500 font-semibold" : ""}>{s.send_mode === "input" ? "input-update" : "routing-update"}</span>
                  </div>
                </div>
                <button type="button" className={btnGhost} onClick={() => setEd({ stationForm: { ...s } })}>แก้ไข</button>
                <button type="button" className={btnDanger} onClick={() => setForm((prev) => ({ stations: prev.stations.filter((x) => x.id !== s.id) }))}>ลบ</button>
              </div>
            ))}
          </div>

          {/* WO (ใช้กับทุก station) */}
          {(() => {
            const formLines = linesOf(f);
            const woLine = f.wo?.line && formLines.includes(f.wo.line) ? f.wo.line : formLines[0] || "";
            const mo = moByLine[woLine] || {};
            const mos = mo.list || [];
            const lockedNow = (target?.status?.locked || []).length;
            return (
              <div className={`rounded-xl p-3 space-y-2 ${sub}`}>
                <div className={`text-sm font-bold ${textMain}`}>
                  WO — ใช้กับทุก station{" "}
                  <span className="text-xs font-normal text-gray-400">
                    ตอนนี้ที่เครื่อง: {target?.status?.wo?.mo ? `${target.status.wo.mo}${target.status.wo.model ? ` · ${target.status.wo.model}` : ""}` : "ยังไม่เลือก"}
                  </span>
                </div>
                {formLines.length === 0 ? (
                  <div className="text-[11px] text-gray-400">เพิ่ม station ก่อน ถึงจะเลือก WO ได้</div>
                ) : (
                  <div className="flex flex-wrap items-end gap-2">
                    {formLines.length > 1 && (
                      <div>
                        <label className={label}>Line</label>
                        <select className={`${input} w-36`} value={woLine}
                          onChange={(e) => {
                            const line = e.target.value;
                            setForm({ wo: f.wo?.line === line ? f.wo : null });
                            if (!moByLine[line]?.list) loadMoList(line);
                          }}>
                          {formLines.map((l) => <option key={l} value={l}>{l}</option>)}
                        </select>
                      </div>
                    )}
                    <div>
                      <label className={label}>WO ({woLine})</label>
                      <select className={`${input} w-80 max-w-full`} value={f.wo?.line === woLine ? f.wo.mo : ""}
                        onChange={(e) => {
                          const m = mos.find((x) => String(x.mo) === e.target.value);
                          setForm({ wo: e.target.value ? { line: woLine, mo: e.target.value, model: m?.model || "" } : null });
                        }}>
                        <option value="">— ยังไม่เลือก —</option>
                        {f.wo?.mo && f.wo.line === woLine && !mos.some((x) => String(x.mo) === f.wo.mo) && (
                          <option value={f.wo.mo}>{f.wo.mo}{f.wo.model ? ` — ${f.wo.model}` : ""}</option>
                        )}
                        {mos.map((x) => <option key={x.mo} value={String(x.mo)}>{x.mo} — {x.model}</option>)}
                      </select>
                    </div>
                    <button type="button" className={btnGhost} onClick={() => loadMoList(woLine)} disabled={mo.loading}>
                      {mo.loading ? "กำลังโหลด..." : "↻ โหลด WO"}
                    </button>
                  </div>
                )}
                {mo.error && <div className="text-[11px] text-rose-500">{mo.error}</div>}
                {JSON.stringify(f.wo) !== JSON.stringify(editing.original.wo) && lockedNow > 0 && (
                  <div className="text-[11px] text-amber-500 font-bold">
                    เครื่องนี้ Lock อยู่ {lockedNow} station — เปลี่ยน WO แล้วทุก station จะถูก Unlock ให้ operator ตรวจแล้วกด Lock ใหม่
                  </div>
                )}
              </div>
            );
          })()}

          {/* 4) เกณฑ์ความสามารถ */}
          <div className={`rounded-xl p-3 space-y-2 ${sub}`}>
            <div className={`text-sm font-bold ${textMain}`}>4. เกณฑ์ความสามารถ operator</div>
            <p className="text-[11px] text-gray-400">operator ต้องผ่านข้อสอบบังคับของทุก Line / Station ที่เลือก (ไม่ตั้ง = เช็คแค่เคยทำข้อสอบ) — ข้อสอบตั้งในแท็บ Lines &amp; Stations</p>
            <div className="flex flex-wrap items-end gap-2">
              <select className={`${input} w-40`} value={qf.line} onChange={(e) => setEd({ qualForm: { line: e.target.value, station: "" } })}>
                <option value="">— Line —</option>
                {lines.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
              <select className={`${input} w-56`} value={qf.station} disabled={!qf.line} onChange={(e) => setEd({ qualForm: { ...qf, station: e.target.value } })}>
                <option value="">— Station —</option>
                {[...new Set(stationsOfLine(qf.line).map((r) => String(r.station)))].map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <button type="button" className={btnPrimary} disabled={!qf.line || !qf.station || f.qualStations.some((q) => qualKey(q) === qualKey(qf))}
                onClick={() => {
                  setForm((prev) => ({ qualStations: [...prev.qualStations, { line: qf.line, station: qf.station }] }));
                  setEd({ qualForm: { ...qf, station: "" } });
                }}>
                + เพิ่มเกณฑ์
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {f.qualStations.map((q) => (
                <span key={qualKey(q)} className={`inline-flex items-center gap-2 px-2 py-1 rounded-lg text-xs border ${isDarkMode ? "border-slate-600" : "border-gray-300"} ${textMain}`}>
                  {q.line} / {q.station}
                  <button type="button" className="text-rose-500" onClick={() => setForm((prev) => ({ qualStations: prev.qualStations.filter((x) => qualKey(x) !== qualKey(q)) }))}>✕</button>
                </span>
              ))}
            </div>
          </div>

          {/* 5) Delay */}
          <div className={`rounded-xl p-3 space-y-2 ${sub}`}>
            <div className={`text-sm font-bold ${textMain}`}>5. การส่งไปหลาย station</div>
            <div className="flex flex-wrap items-center gap-4">
              <label className="text-xs text-gray-400 flex items-center gap-2">
                Delay ก่อนส่ง station ถัดไป
                <input type="number" min="0" max={MAX_DELAY_SEC} step="0.1" className={`${input} w-24`} value={f.sendOptions.delay_sec}
                  onChange={(e) => setForm((prev) => ({ sendOptions: { ...prev.sendOptions, delay_sec: e.target.value } }))} />
                วินาที
              </label>
              <label className={`flex items-center gap-2 text-xs ${textMain}`}>
                <input type="checkbox" checked={f.sendOptions.continue_on_error}
                  onChange={(e) => setForm((prev) => ({ sendOptions: { ...prev.sendOptions, continue_on_error: e.target.checked } }))} />
                ส่ง station ถัดไปต่อ แม้ station ก่อนหน้าไม่สำเร็จ
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="text-[11px] text-gray-400">
              {changedSections.length ? <>ที่เปลี่ยน: <span className="text-amber-500 font-bold">{changedSections.map((k) => SECTION_LABEL[k]).join(", ")}</span></> : "ยังไม่มีการเปลี่ยนแปลง"}
            </div>
            <div className="flex gap-2">
              <button type="button" className={btnGhost} disabled={saving} onClick={() => setEditing(null)}>ยกเลิก</button>
              <button type="button" className={btnPrimary} disabled={saving || changedSections.length === 0 || Boolean(sf)} onClick={save}>
                {saving ? "กำลังบันทึก..." : "บันทึก + ส่งไปเครื่อง"}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className={`text-2xl font-bold ${isDarkMode ? "text-white" : "text-gray-900"}`}>MES Terminals</h2>
          <p className={`text-xs mt-1 ${isDarkMode ? "text-slate-400" : "text-gray-500"}`}>
            เครื่องที่เปิดหน้า /MES — IP ตามจริงทุกครั้งที่เครื่องรายงาน (ทุก 1 นาที) · แก้ค่าตั้งแล้วส่งไปที่เครื่องทันที
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-400">ออนไลน์ <b className="text-emerald-500">{onlineCount}</b> / {list.length}</span>
          <label className="text-xs text-gray-400 flex items-center gap-1">
            <input type="checkbox" checked={onlyOnline} onChange={(e) => setOnlyOnline(e.target.checked)} /> เฉพาะออนไลน์
          </label>
          <input className={`${input} w-56`} placeholder="ค้นหา ชื่อ / IP / Line / Station / WO" value={search} onChange={(e) => setSearch(e.target.value)} />
          <button type="button" className={btnGhost} onClick={load} disabled={loading}>{loading ? "กำลังโหลด..." : "↻"}</button>
        </div>
      </div>
      {!editing && messageBar}
      {renderAnnPanel()}
      {error && <div className="p-3 rounded-xl border text-xs font-semibold bg-rose-500/10 border-rose-500/30 text-rose-500">{error}</div>}
      {!error && list.length === 0 && !loading && (
        <div className={`rounded-2xl border p-10 text-center text-xs text-gray-400 ${card}`}>
          ยังไม่มีเครื่อง — เครื่องจะขึ้นที่นี่หลังเปิดหน้า /MES แล้ว login (operator หรือ ME / Admin ที่หน้าตั้งค่า) ครั้งแรก
        </div>
      )}
      {groups.map(([line, items]) => (
        <div key={line} className="space-y-2">
          <div className={`text-sm font-bold ${textMain}`}>
            {line} <span className="text-xs font-normal text-gray-400">· {items.length} เครื่อง · ออนไลน์ {items.filter((t) => t.online).length}</span>
          </div>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">{items.map(renderTerminal)}</div>
        </div>
      ))}
      {renderEditor()}
    </div>
  );
}
