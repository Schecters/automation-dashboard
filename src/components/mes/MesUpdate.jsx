import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { socket, deviceId } from "../../socket";
import MesLogin from "../../pages/MesLogin";
import {
  SERIAL_BAUDS, serialSupported, serialUnsupportedReason, serialPortLabel, pickSerialPort, openSerialScanner, testSerialScanner,
} from "./serialScanner";
import { normalizeConfig, changedStationIds, MAX_DELAY_SEC } from "../../shared/mesTerminalConfig";
import {
  API_URL, MES_AUTH_KEY, MES_LOCKED_KEY, MES_TERMINAL_KEY, MES_STATIONS_KEY, MES_MODBUS_KEY, MES_QUAL_KEY, MES_WO_KEY,
  qualKey, MES_SEND_KEY, MES_SYNC_KEY, TERMINAL_REPORT_MS, loadSendOptions, wait,
  POLL_INTERVAL_MS, STAFF_ROLES, PASS_POPUP_MS, loadJson, saveJson, loadMesAuth, loadDashboardStaff, formatTime,
  EMPTY_STATION_FORM, isInputMode,
} from "./update/storage";
import {
  scannerMode, isSerialMode, scannerReady, scannerAddrOf, bridgeRead, bridgeDisconnect, SOURCE_LABEL, EMPTY_MODBUS_FORM,
} from "./update/scanner";
import { mesStyles, resultBadge, statusPill } from "./update/styles";
import useAutoReload from "./update/useAutoReload";
import useAnnouncements from "./update/useAnnouncements";
import AnnouncementPopup from "./update/AnnouncementPopup";
import useWoProgress from "./update/useWoProgress";
import WoPanel from "./update/WoPanel";
import DefectPopup from "./update/DefectPopup";

// 🏭 MES Update (เปิดที่ https://<server>:5173/MES)
//  - operator login ด้วยรหัสพนักงาน → เลือก WO ครั้งเดียว (ใช้กับทุก station) → Lock station ที่จะใช้
//  - แสดง Progress ของ WO (Output / Target) จาก WMS ผ่าน /api/mes/wo-progress (โหลดใหม่ทุก 30 วินาที)
//  - เครื่องนี้ตั้งการเชื่อมต่อ "ครั้งเดียว" (ต่อเครื่อง): กล้อง Keyence (TCP / Modbus ผ่าน MES Bridge) หรือ Scanner COM port (Web Serial)
//  - สแกน QR 1 ครั้ง → ส่ง routing-update ไปทุก station ที่ Lock ตามลำดับ บนลงล่าง (station 1 → 2 → ...)
//  - สแกนด้วย scanner ที่ต่อเครื่อง (พิมพ์ลงช่อง + Enter) ได้ด้วย
//  - การตั้งค่า (ชื่อเครื่อง / Modbus / station) ทำได้เฉพาะ ME และ admin — เก็บในเบราว์เซอร์ของเครื่องนี้ (ไม่ใช้ DB)
//  - ประวัติการส่ง server เขียนเป็นไฟล์ CSV ที่ D:\MES logs

export default function MesUpdate({ isDarkMode = false }) {
  const [mesAuth, setMesAuth] = useState(loadMesAuth);
  const [message, setMessage] = useState(null); // { type: 'ok'|'error', text }

  const [terminal, setTerminal] = useState(() => loadJson(MES_TERMINAL_KEY, ""));
  const [terminalInput, setTerminalInput] = useState(terminal);
  const [modbusCfg, setModbusCfg] = useState(() => loadJson(MES_MODBUS_KEY, null)); // null = ไม่ใช้ Modbus

  const [stations, setStationsState] = useState(() => loadJson(MES_STATIONS_KEY, []));
  const [lineInfo, setLineInfo] = useState([]);
  const [moByLine, setMoByLine] = useState({});
  const [logs, setLogs] = useState([]);
  // ยอดส่งสำเร็จของเครื่องนี้ในกะปัจจุบัน { shift, start, end, total: { ok, ng }, stations: [{ line, station, ok, ng }] }
  const [shiftSummary, setShiftSummary] = useState(null);
  // WO เดียวใช้กับทุก station { line, mo, model } — ครั้งแรกใช้ WO ที่เคยเลือกไว้ใน station (รุ่นก่อนเลือกแยกต่อ station)
  const [savedWo, setWoState] = useState(() => {
    const saved = loadJson(MES_WO_KEY, null);
    if (saved?.mo) return saved;
    const old = loadJson(MES_STATIONS_KEY, []).find((s) => s.mo);
    return old ? { line: old.line, mo: String(old.mo), model: old.model_name || "" } : null;
  });
  const [woLineSel, setWoLine] = useState(() => savedWo?.line || "");
  // Line ของ station ทั้งหมดในเครื่องนี้
  const stationLines = useMemo(() => [...new Set(stations.map((s) => s.line).filter(Boolean))], [stations]);
  // Line ที่ใช้เลือก WO: Line ที่เลือกไว้ต้องยังมี station อยู่ ไม่งั้นใช้ Line แรก (เปลี่ยน station ไป Line ใหม่ = ตาม Line ใหม่)
  const woLine = stationLines.includes(woLineSel) ? woLineSel : stationLines[0] || "";
  // WO ที่จำไว้ใช้ได้เฉพาะเมื่อเป็นของ Line ที่เลือกอยู่ (WO ของ Line เดิมไม่ค้างมาส่งกับ Line ใหม่)
  const wo = savedWo?.mo && (!savedWo.line || !woLine || savedWo.line === woLine) ? savedWo : null;
  const [locked, setLocked] = useState(() => new Set(loadJson(MES_LOCKED_KEY, [])));
  const [runtime, setRuntime] = useState({}); // stationId -> { sn, result, status, text }
  // popup งานเสีย { stationId, station, label, sn, source, codes, loading, error, defectId }
  // ระหว่างเปิด ผลสแกนจากเครื่องสแกนเข้า popup แทนการส่งปกติ
  const [defectPopup, setDefectPopup] = useState(null);

  // QR ล่าสุด (จาก Modbus หรือ Scanner)
  const [scan, setScan] = useState(null); // { sn, source, at }
  const [modbusStatus, setModbusStatus] = useState(null); // { ok, text }
  const [manualInput, setManualInput] = useState("");
  const [sending, setSending] = useState(false);

  // ตั้งค่า (ME/admin)
  const [staff, setStaff] = useState(loadDashboardStaff);
  const [showSettings, setShowSettings] = useState(false);
  const [staffLogin, setStaffLogin] = useState({ employeeId: "", password: "" });
  const [stationForm, setStationForm] = useState(null);
  const [modbusForm, setModbusForm] = useState(EMPTY_MODBUS_FORM);
  const [testResult, setTestResult] = useState(null);
  const [saving, setSaving] = useState(false);
  const [qualStations, setQualStations] = useState(() => loadJson(MES_QUAL_KEY, []));
  const [sendOptions, setSendOptions] = useState(() => loadSendOptions(loadJson(MES_SEND_KEY, null)));
  const [delayInput, setDelayInput] = useState(() => String(sendOptions.delay_sec));
  const [qualForm, setQualForm] = useState({ line: "", station: "" });
  const [qualExams, setQualExams] = useState({}); // "line|station" -> [{ file_name, min_score, is_required }] | { error }

  const stationsRef = useRef([]);
  const lockedRef = useRef(locked);
  const defectPopupRef = useRef(null);
  const mesAuthRef = useRef(mesAuth);
  const sendingRef = useRef(false);
  const [passPopup, setPassPopup] = useState(false);
  const passPopupTimerRef = useRef(null);
  useEffect(() => () => clearTimeout(passPopupTimerRef.current), []);
  const lastSeenRef = useRef(""); // SN ล่าสุดที่อ่านจาก Modbus ("" = register ว่าง / ถูกล้าง)
  const tcpAfterRef = useRef(null); // seq ล่าสุดที่รับจาก TCP data port แล้ว (null = เพิ่งเริ่ม)
  const tcpRunRef = useRef(null); // runId ของ Bridge ที่ seq ข้างบนอ้างถึง (Bridge เริ่มใหม่ = runId ใหม่ seq นับใหม่)
  const manualRef = useRef(null);
  const terminalRef = useRef(terminal);
  const modbusCfgRef = useRef(modbusCfg);
  const sendOptionsRef = useRef(sendOptions);
  const woRef = useRef(wo);

  // ให้ loop อ่านสแกน / callback เห็นค่าล่าสุด (effect นี้ประกาศก่อน effect อื่น จึงรันก่อน)
  useEffect(() => {
    stationsRef.current = stations;
    lockedRef.current = locked;
    defectPopupRef.current = defectPopup;
    mesAuthRef.current = mesAuth;
    terminalRef.current = terminal;
    modbusCfgRef.current = modbusCfg;
    sendOptionsRef.current = sendOptions;
    woRef.current = wo;
  }, [stations, locked, defectPopup, mesAuth, terminal, modbusCfg, sendOptions, wo]);

  const operatorHeaders = useCallback(
    () => ({ "Content-Type": "application/json", Authorization: `Bearer ${mesAuthRef.current?.token || ""}` }),
    []
  );
  const staffHeaders = useCallback(
    () => ({ "Content-Type": "application/json", Authorization: `Bearer ${staff?.token || ""}`, "x-device-id": deviceId }),
    [staff]
  );
  // ข้อมูลอ่านอย่างเดียว ใช้ token operator ก่อน ถ้าไม่มีใช้ token ME/admin
  const readHeaders = useCallback(
    () => (mesAuthRef.current ? operatorHeaders() : staffHeaders()),
    [operatorHeaders, staffHeaders]
  );
  const canRead = Boolean(mesAuth || staff);

  const logoutOperator = useCallback((text) => {
    saveJson(MES_AUTH_KEY, null);
    setMesAuth(null);
    setLocked(new Set());
    saveJson(MES_LOCKED_KEY, []);
    setDefectPopup(null);
    if (text) setMessage({ type: "error", text });
  }, []);

  const handleOperator401 = useCallback(
    async (res) => {
      if (res.status !== 401) return false;
      let text = "หมดเวลาการใช้งาน กรุณาเข้าสู่ระบบใหม่";
      try {
        text = (await res.json())?.message || text;
      } catch {
        // ใช้ข้อความ default
      }
      logoutOperator(text);
      return true;
    },
    [logoutOperator]
  );

  // Progress ของ WO จาก WMS (โหลดทันทีที่เลือก WO แล้วโหลดใหม่ทุก 30 วินาที)
  const woMo = wo?.mo || "";
  const { woProgress, setWoProgress, fetchWoProgress } = useWoProgress({ canRead, woMo, readHeaders, handleOperator401, mesAuthRef, woRef });

  // ---------- station ในเครื่อง ----------
  const setStations = useCallback((updater) => {
    setStationsState((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      saveJson(MES_STATIONS_KEY, next);
      return next;
    });
  }, []);

  // ---------- ซิงก์ค่าตั้งกับ server (หน้า Home แท็บ "MES Terminals" ดู / แก้ได้) ----------
  //  เครื่องรายงานค่าตั้ง + สถานะ (ค่าเปลี่ยน / ทุก 60 วิ) — server ใหม่กว่า (มีคนแก้จากหน้า Home) = ใช้ค่าของ server
  //  ยังไม่ login: ถามแค่ "มีค่าใหม่ไหม" (pending) เพราะหน้า login ก็ใช้เกณฑ์ความสามารถของเครื่อง
  const terminalConfig = useMemo(
    () => normalizeConfig({ terminal, scanner: modbusCfg, stations, qualStations, sendOptions, wo: savedWo }),
    [terminal, modbusCfg, stations, qualStations, sendOptions, savedWo]
  );
  const terminalConfigJson = useMemo(() => JSON.stringify(terminalConfig), [terminalConfig]);
  const terminalStatus = useMemo(
    () => ({
      page: showSettings ? "settings" : mesAuth ? "work" : "login",
      operator: mesAuth?.operator ? { employee_id: mesAuth.operator.employee_id, name: mesAuth.operator.name || "" } : null,
      wo: wo?.mo ? { line: wo.line || "", mo: wo.mo, model: wo.model || "" } : null,
      locked: stations.filter((s) => locked.has(s.id)).map((s) => s.id),
      scanner: locked.size > 0 && modbusStatus ? { ok: modbusStatus.ok !== false, text: modbusStatus.text || "" } : null,
    }),
    [showSettings, mesAuth, wo?.mo, wo?.line, wo?.model, stations, locked, modbusStatus]
  );
  const terminalStatusJson = JSON.stringify(terminalStatus);
  // ประกาศจากหน้า Home (รายการมาจากการซิงก์ด้านล่าง) — popup จนกว่าจะกดรับทราบ / ปิดเองตามเวลา
  const { setAnnouncements, currentAnnouncement, announcementQueue, left: announcementLeft, ackAnnouncement } = useAnnouncements();
  const terminalConfigRef = useRef(terminalConfig);
  const terminalStatusRef = useRef(terminalStatus);
  const syncRef = useRef(loadJson(MES_SYNC_KEY, null) || { rev: 0, json: "" });
  const syncBusyRef = useRef(false);
  const syncAgainRef = useRef(false);
  const staffRef = useRef(staff);
  const readHeadersRef = useRef(readHeaders);
  useEffect(() => {
    terminalConfigRef.current = terminalConfig;
    terminalStatusRef.current = terminalStatus;
    staffRef.current = staff;
    readHeadersRef.current = readHeaders;
  }, [terminalConfig, terminalStatus, staff, readHeaders]);

  const saveSync = (rev, json) => {
    syncRef.current = { rev, json };
    saveJson(MES_SYNC_KEY, syncRef.current);
  };

  // ค่าตั้งจากหน้า Home → ใช้ทันที / station ที่ค่าเปลี่ยนหรือถูกลบที่ Lock อยู่ → Unlock
  //  (เปลี่ยนเครื่องสแกน / เปลี่ยน WO = ทุก station — WO ใช้ร่วมกันทุก station และเปลี่ยนได้เมื่อไม่มี station Lock เท่านั้น)
  const applyRemoteConfig = useCallback(
    (raw, rev, by) => {
      const next = normalizeConfig(raw);
      const prev = terminalConfigRef.current;
      const scannerChanged = JSON.stringify(prev.scanner) !== JSON.stringify(next.scanner);
      const woChanged = JSON.stringify(prev.wo) !== JSON.stringify(next.wo);
      const affected = new Set(scannerChanged || woChanged ? prev.stations.map((s) => s.id) : changedStationIds(prev, next));
      if (woChanged) {
        saveJson(MES_WO_KEY, next.wo);
        setWoState(next.wo);
        if (next.wo?.line) setWoLine(next.wo.line);
        setWoProgress(null);
      }
      const unlocked = stationsRef.current.filter((s) => lockedRef.current.has(s.id) && affected.has(s.id));
      if (unlocked.length) {
        setLocked((p) => {
          const n = new Set([...p].filter((id) => !affected.has(id)));
          saveJson(MES_LOCKED_KEY, [...n]);
          return n;
        });
        if (defectPopupRef.current && affected.has(defectPopupRef.current.stationId)) setDefectPopup(null);
      }
      saveJson(MES_TERMINAL_KEY, next.terminal);
      setTerminal(next.terminal);
      setTerminalInput(next.terminal);
      if (next.terminal !== prev.terminal) setLogs([]);
      saveJson(MES_MODBUS_KEY, next.scanner);
      setModbusCfg(next.scanner);
      if (scannerChanged) {
        lastSeenRef.current = "";
        setModbusForm(next.scanner ? { ...EMPTY_MODBUS_FORM, ...next.scanner } : EMPTY_MODBUS_FORM);
        setTestResult(null);
      }
      setStations(next.stations);
      saveJson(MES_QUAL_KEY, next.qualStations);
      setQualStations(next.qualStations);
      saveJson(MES_SEND_KEY, next.sendOptions);
      setSendOptions(next.sendOptions);
      setDelayInput(String(next.sendOptions.delay_sec));
      setStationForm(null);
      terminalConfigRef.current = next;
      saveSync(rev, JSON.stringify(next));
      const who = by?.name || by?.employee_id;
      setMessage({
        type: unlocked.length ? "error" : "ok",
        text: `ค่าตั้งของเครื่องนี้ถูกแก้จากหน้า Home${who ? ` โดย ${who}` : ""}${
          woChanged ? ` — WO เปลี่ยนเป็น ${next.wo ? `${next.wo.mo}${next.wo.model ? ` (${next.wo.model})` : ""}` : "(ยังไม่เลือก)"}` : ""}${
          unlocked.length ? ` — Unlock ${unlocked.map((s) => s.label || s.station).join(", ")} แล้ว กด Lock ใหม่` : ""
        }`,
      });
    },
    [setStations, setWoProgress]
  );

  const syncTerminal = useCallback(async () => {
    if (syncBusyRef.current) {
      syncAgainRef.current = true;
      return;
    }
    syncBusyRef.current = true;
    try {
      do {
        syncAgainRef.current = false;
        let authed = Boolean(mesAuthRef.current || staffRef.current);
        const sentJson = JSON.stringify(terminalConfigRef.current);
        const pending = () =>
          fetch(`${API_URL}/mes/terminals/pending?device=${encodeURIComponent(deviceId)}&rev=${syncRef.current.rev}&touch=1`);
        let res = authed
          ? await fetch(`${API_URL}/mes/terminals/report`, {
              method: "POST",
              headers: readHeadersRef.current(),
              body: JSON.stringify({
                deviceId, baseRev: syncRef.current.rev, config: terminalConfigRef.current, status: terminalStatusRef.current,
              }),
            })
          : await pending();
        // token ใช้ไม่ได้ (เช่น token dashboard เก่าค้างในเครื่องหน้าไลน์) → อย่างน้อยยังรับค่าตั้ง / ประกาศจากหน้า Home ได้
        if (authed && res.status === 401) {
          authed = false;
          res = await pending();
        }
        if (!res.ok) return; // server เก่า (ยังไม่มี API นี้) — รอบหน้าค่อยลองใหม่
        const data = (await res.json().catch(() => ({})))?.data;
        if (!data) return;
        if (Array.isArray(data.announcements)) setAnnouncements(data.announcements);
        if (data.config) applyRemoteConfig(data.config, data.rev, data.updatedBy);
        else if (authed) {
          saveSync(data.rev, sentJson); // server รับค่าของเครื่องแล้ว
          if (JSON.stringify(terminalConfigRef.current) !== sentJson) syncAgainRef.current = true; // แก้ระหว่างส่ง
        }
      } while (syncAgainRef.current);
    } catch {
      // ต่อ server ไม่ได้ — รอบหน้าค่อยส่ง (ค่าตั้งยังอยู่ในเบราว์เซอร์)
    } finally {
      syncBusyRef.current = false;
    }
  }, [applyRemoteConfig, setAnnouncements]);

  // ค่าตั้ง / สถานะเปลี่ยน → รายงานหลังนิ่ง 1.5 วิ / ทุก 60 วิ
  useEffect(() => {
    const timer = setTimeout(syncTerminal, 1500);
    return () => clearTimeout(timer);
  }, [terminalConfigJson, terminalStatusJson, mesAuth, staff, syncTerminal]);
  useEffect(() => {
    const timer = setInterval(syncTerminal, TERMINAL_REPORT_MS);
    return () => clearInterval(timer);
  }, [syncTerminal]);
  useEffect(() => {
    const join = () => socket.emit("mes:terminal");
    const onConfig = (evt) => {
      if (Number(evt?.rev) > syncRef.current.rev) syncTerminal();
    };
    const onAnnouncement = () => syncTerminal();
    if (socket.connected) join();
    socket.on("connect", join);
    socket.on("mes_terminal_config", onConfig);
    socket.on("mes_announcement", onAnnouncement);
    return () => {
      socket.off("connect", join);
      socket.off("mes_terminal_config", onConfig);
      socket.off("mes_announcement", onAnnouncement);
    };
  }, [syncTerminal]);

  // ---------- เว็บรุ่นใหม่ (server กด Restart หน้าเว็บ = build ใหม่) → รีเฟรชเอง (update/useAutoReload.js) ----------
  useAutoReload(sendingRef, showSettings || Boolean(defectPopup));

  // ---------- โหลดข้อมูล ----------
  const fetchLogs = useCallback(async () => {
    if ((!mesAuthRef.current && !staff) || !terminal) return;
    const q = `terminal=${encodeURIComponent(terminal)}`;
    try {
      const [logRes, sumRes] = await Promise.all([
        fetch(`${API_URL}/mes/logs?limit=30&${q}`, { headers: readHeaders() }),
        fetch(`${API_URL}/mes/shift-summary?${q}`, { headers: readHeaders() }),
      ]);
      const [data, sum] = await Promise.all([logRes.json(), sumRes.json()]);
      if (data.success) setLogs(data.data);
      if (sum.success) setShiftSummary(sum.data);
    } catch (err) {
      console.error("Fetch MES logs error:", err);
    }
  }, [readHeaders, staff, terminal]);

  const fetchLineInfo = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/mes/lineinfo`, { headers: readHeaders() });
      const data = await res.json();
      if (data.success) setLineInfo(data.data);
      else setMessage({ type: "error", text: data.message });
    } catch (err) {
      setMessage({ type: "error", text: `ดึง Line / Station จาก MES ไม่ได้: ${err.message}` });
    }
  }, [readHeaders]);

  const fetchMoList = useCallback(
    async (line) => {
      if (!line) return;
      try {
        const res = await fetch(`${API_URL}/mes/molist?line=${encodeURIComponent(line)}`, { headers: readHeaders() });
        const data = await res.json();
        if (data.success) setMoByLine((prev) => ({ ...prev, [line]: data.data }));
        else setMessage({ type: "error", text: data.message });
      } catch (err) {
        setMessage({ type: "error", text: `ดึง WO จาก MES ไม่ได้: ${err.message}` });
      }
    },
    [readHeaders]
  );

  useEffect(() => {
    if (!canRead) return;
    fetchLogs();
  }, [canRead, fetchLogs]);

  // ขึ้นกะใหม่ (07:40 / 19:40) -> ยอด OK / NG เริ่มนับใหม่
  useEffect(() => {
    if (!canRead || !shiftSummary?.end) return;
    const ms = new Date(shiftSummary.end).getTime() - Date.now() + 2000;
    const timer = setTimeout(fetchLogs, Math.max(1000, Math.min(ms, 2 ** 31 - 1)));
    return () => clearTimeout(timer);
  }, [canRead, shiftSummary?.end, fetchLogs]);

  const shiftCount = (st) =>
    shiftSummary?.stations?.find((s) => s.line === st.line && s.station === st.station) || { ok: 0, ng: 0 };

  // โหลด WO ของทุก Line ที่มี station
  useEffect(() => {
    if (!canRead) return;
    stationLines.forEach((line) => {
      if (!moByLine[line]) fetchMoList(line);
    });
  }, [canRead, stationLines, moByLine, fetchMoList]);

  // ---------- WO (เลือกครั้งเดียว ใช้ทุก station) + Progress จาก WMS ----------
  const setWo = (next) => {
    saveJson(MES_WO_KEY, next);
    setWoState(next);
    setWoProgress(null);
  };

  useEffect(() => {
    // server แจ้งทุกเครื่อง -> โหลด log ใหม่เฉพาะเครื่องที่เป็นคนส่ง (log ของเครื่องอื่นไม่ได้แสดงที่นี่อยู่แล้ว)
    const onUpdated = (evt) => {
      if (evt?.terminal && evt.terminal !== terminalRef.current) return;
      fetchLogs();
    };
    socket.on("mes_updated", onUpdated);
    return () => socket.off("mes_updated", onUpdated);
  }, [fetchLogs]);

  // token operator หมดอายุตอนเปลี่ยนกะ (07:40 / 19:40) -> กลับหน้า login อัตโนมัติ
  useEffect(() => {
    if (!mesAuth) return;
    const ms = new Date(mesAuth.expires_at).getTime() - Date.now();
    const timer = setTimeout(
      () => logoutOperator("หมดเวลากะแล้ว (07:40 / 19:40) กรุณาเข้าสู่ระบบใหม่"),
      Math.max(0, Math.min(ms, 2 ** 31 - 1))
    );
    return () => clearTimeout(timer);
  }, [mesAuth, logoutOperator]);

  // ---------- ส่ง QR 1 ตัว ไปทุก station ที่ Lock ตามลำดับบนลงล่าง ----------
  const setStationRuntime = (id, patch) => setRuntime((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));

  // defect = { stationId, defectId, code, description } -> งานเสีย: ส่ง station ที่ Lock ก่อนหน้าให้ผ่านก่อน
  //   แล้วส่ง FAIL + อาการที่ station นั้น และหยุด (station ก่อนหน้าไม่ผ่าน ก็ส่งต่อจนถึง FAIL เสมอ)
  const processScan = useCallback(
    async (rawSn, source, defect = null) => {
      // SN ตามที่สแกนได้ทั้งหมด (บาง model มีช่องว่าง เช่น "... Y" ห้ามตัด) ตัดแค่ Enter และ "}"
      const sn = String(rawSn || "").replace(/[}\r\n]/g, "").trim();
      if (!sn || sendingRef.current) return false;
      let targets = stationsRef.current.filter((s) => lockedRef.current.has(s.id));
      if (defect) {
        const idx = targets.findIndex((s) => s.id === defect.stationId);
        if (idx < 0) {
          setMessage({ type: "error", text: "station ที่จะส่งงานเสียยังไม่ได้ Lock" });
          return false;
        }
        targets = targets.slice(0, idx + 1);
      }
      if (targets.length === 0) {
        setMessage({ type: "error", text: "ยังไม่ได้ Lock station ใด — กด Lock station ที่จะส่งก่อน" });
        return false;
      }
      const currentWo = woRef.current;
      if (!currentWo?.mo) {
        setMessage({ type: "error", text: "ยังไม่ได้เลือก WO — เลือก WO ด้านบนก่อน" });
        return false;
      }
      sendingRef.current = true;
      setSending(true);
      setScan({ sn, source, at: new Date().toISOString() });
      setRuntime((prev) => {
        const next = { ...prev };
        targets.forEach((st) => {
          next[st.id] = { sn, status: "waiting", text: "รอส่ง" };
        });
        return next;
      });

      let allOk = true;
      let sentPass = false; // มี station ที่ส่ง PASS / INPUT สำเร็จจริง (ไม่นับที่ข้ามเพราะซ้ำ)
      const { delay_sec: delaySec, continue_on_error: sendOptContinue } = sendOptionsRef.current;
      // งานเสีย: station ก่อนหน้าไม่ผ่าน ก็ส่งต่อจนถึง station ที่เสียเสมอ (ไม่ขึ้นกับตั้งค่า)
      const continueOnError = defect ? true : sendOptContinue;
      let defectSent = false; // งานเสีย: ส่ง FAIL ที่ station ที่เสียสำเร็จ
      let calledMes = false; // station ก่อนหน้าเรียก MES จริง (ไม่ใช่ข้ามเพราะซ้ำ) -> ต้องรอ delay ก่อนส่ง station ถัดไป
      try {
        for (let i = 0; i < targets.length; i++) {
          const st = targets[i];
          if (calledMes && delaySec > 0) {
            setStationRuntime(st.id, { sn, status: "waiting", text: `รอ ${delaySec} วินาที ก่อนส่ง` });
            await wait(delaySec * 1000);
            if (!mesAuthRef.current) return false; // ออกจากระบบระหว่างรอ
          }
          const isDefect = Boolean(defect) && st.id === defect.stationId;
          // งานเสีย: station แบบ input ส่ง FAIL ที่ routing-input / station แบบ routing ส่ง routing-check -> routing-update FAIL
          const inputMode = isInputMode(st) && !isDefect;
          const result = isDefect ? "FAIL" : inputMode ? "INPUT" : "PASS";
          setStationRuntime(st.id, {
            sn,
            result,
            status: "sending",
            text: isDefect ? `กำลังส่งงานเสีย ${defect.code}...` : `กำลังส่ง ${result}...`,
          });
          let out;
          try {
            const upd = await fetch(`${API_URL}/mes/update-route`, {
              method: "POST",
              headers: operatorHeaders(),
              body: JSON.stringify({
                terminal: terminalRef.current,
                sn,
                result,
                mode: inputMode ? "input" : "routing",
                fail_via_input: isDefect && isInputMode(st) ? true : undefined,
                barcode_prefix: isInputMode(st) ? st.barcode_prefix || "" : undefined,
                barcode_length: isInputMode(st) ? Number(st.barcode_length) || 0 : undefined,
                line: st.line,
                station: st.station,
                group: st.group_name,
                mo: currentWo.mo, // WO เดียวกันทุก station
                defect_id: isDefect ? defect.defectId : undefined,
              }),
            });
            if (await handleOperator401(upd)) return false;
            out = await upd.json();
          } catch (err) {
            // ต่อ server ไม่ได้ / ตอบกลับผิดรูปแบบ -> นับเป็นไม่สำเร็จของ station นี้
            out = { success: false, message: `ส่งไป MES ไม่สำเร็จ: ${err.message}` };
          }
          setStationRuntime(st.id, {
            sn,
            result,
            status: out.success ? (out.skipped ? "skipped" : "ok") : "error",
            text: out.success
              ? out.message || "Update สำเร็จ"
              : `${out.message || "Update ไม่สำเร็จ"}${out.mes_response ? ` — ${out.mes_response}` : ""}`,
          });

          calledMes = !(out.success && out.skipped);
          const rest = targets.slice(i + 1);
          if (!out.success) {
            allOk = false;
            // ตั้งค่า "ส่งต่อแม้ไม่สำเร็จ" -> ส่ง station ถัดไปต่อ / ไม่ตั้ง -> หยุด
            if (continueOnError) continue;
            rest.forEach((r) =>
              setStationRuntime(r.id, {
                sn,
                status: "stopped",
                text: "ไม่ได้ส่ง (station ก่อนหน้าไม่สำเร็จ)",
              })
            );
            break;
          }
          if (result !== "FAIL" && !out.skipped) sentPass = true;
          if (result === "FAIL") {
            defectSent = true;
            // ชิ้นงาน FAIL ที่ station นี้ -> ไม่ส่ง station ถัดไป
            sentPass = false;
            rest.forEach((r) => setStationRuntime(r.id, { sn, status: "stopped", text: "ไม่ได้ส่ง (ชิ้นงาน FAIL ก่อนหน้า)" }));
            break;
          }
        }
      } catch (err) {
        allOk = false;
        setMessage({ type: "error", text: `ส่งไป MES ไม่สำเร็จ: ${err.message}` });
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
      if (allOk && sentPass) {
        // ส่ง MES ผ่านครบทุก station -> popup PASS 0.3 วินาที
        clearTimeout(passPopupTimerRef.current);
        setPassPopup(true);
        passPopupTimerRef.current = setTimeout(() => setPassPopup(false), PASS_POPUP_MS);
      }
      return defect ? defectSent : allOk;
    },
    [operatorHeaders, handleOperator401]
  );

  // ผลสแกน: popup งานเสียเปิดอยู่ -> ใส่ SN ใน popup (ยังไม่ส่ง) / ปกติ -> ส่งทุก station ที่ Lock
  const routeScan = useCallback(
    async (rawSn, source) => {
      if (defectPopupRef.current) {
        const sn = String(rawSn || "").replace(/[}\r\n]/g, "").trim();
        if (sn) setDefectPopup((prev) => (prev ? { ...prev, sn, source, error: null } : prev));
        return true;
      }
      return processScan(rawSn, source);
    },
    [processScan]
  );

  // อ่านเครื่องสแกน (ครั้งเดียวต่อรอบ ไม่ใช่ต่อ station)
  const modbusReady = scannerReady(modbusCfg);
  const hasLocked = locked.size > 0;

  // Scanner COM port: เบราว์เซอร์เปิด port ค้างไว้ระหว่าง Lock / SN เข้าคิว ส่งทีละชิ้นตามลำดับ (ไม่ทิ้งชิ้นที่สแกนระหว่างส่ง)
  const serialActive = Boolean(mesAuth) && modbusReady && hasLocked && isSerialMode(modbusCfg);
  useEffect(() => {
    if (!serialActive) return;
    let cancelled = false;
    let queue = Promise.resolve();
    const close = openSerialScanner(modbusCfgRef.current, {
      onSn: (sn) => {
        queue = queue
          .then(async () => {
            // กำลังส่งชิ้นอื่นอยู่ (เช่น ยิงลงช่องพิมพ์) -> รอให้เสร็จก่อน ไม่ทิ้ง SN นี้
            while (!cancelled && sendingRef.current) await new Promise((r) => setTimeout(r, 100));
            if (!cancelled) await routeScan(sn, "COM");
          })
          .catch(() => {});
      },
      onStatus: (s) => {
        if (!cancelled) setModbusStatus(s);
      },
    });
    return () => {
      cancelled = true;
      close(); // Unlock / ออกจากระบบ / เปลี่ยนการตั้งค่า / ปิดหน้า -> ปิด port ให้โปรแกรมอื่นใช้ได้
    };
  }, [serialActive, modbusCfg, routeScan]);

  useEffect(() => {
    if (!mesAuth || !modbusReady || !hasLocked || isSerialMode(modbusCfg)) return;
    let cancelled = false;
    let timer = null;
    tcpAfterRef.current = null; // เริ่มใหม่: ไม่ส่งค่าที่สแกนไว้ก่อน Lock
    tcpRunRef.current = null;

    // TCP data port: รับทุกครั้งที่สแกน (ชิ้นเดิมซ้ำก็นับ) ตามลำดับ
    const tickTcp = async () => {
      const cfg = modbusCfgRef.current;
      const data = await bridgeRead("/tcp/read", {
        host: cfg.modbus_host,
        port: Number(cfg.tcp_port),
        after: tcpAfterRef.current,
        run_id: tcpRunRef.current, // Bridge 1.4+: runId ไม่ตรง = Bridge นับ after ใหม่ตั้งแต่ 0 ให้
      });
      if (cancelled) return false;
      if (data.runId) tcpRunRef.current = data.runId;
      setModbusStatus({ ok: !data.error, text: data.error || "เชื่อมต่อแล้ว" });
      if (tcpAfterRef.current === null) {
        tcpAfterRef.current = data.seq;
        return true;
      }
      for (const item of data.items) {
        if (cancelled) return false;
        tcpAfterRef.current = item.seq;
        try {
          await routeScan(item.sn, "TCP");
        } finally {
          // ส่ง MES เสร็จแล้ว -> ให้ Bridge ส่ง QR นี้ต่อให้โปรแกรมอื่นที่ต่อ relay (Bridge รุ่นเก่าไม่มี endpoint นี้ ไม่เป็นไร)
          await bridgeRead("/tcp/release", { host: cfg.modbus_host, port: Number(cfg.tcp_port), seq: item.seq }).catch(() => {});
        }
      }
      // Bridge รุ่นเก่า (ไม่มี runId) เริ่มนับใหม่
      if (!data.runId && data.items.length === 0 && data.seq < tcpAfterRef.current) tcpAfterRef.current = data.seq;
      return true;
    };

    const tick = async () => {
      try {
        if (!sendingRef.current && scannerMode(modbusCfgRef.current) === "tcp") {
          if (!(await tickTcp())) return;
        } else if (!sendingRef.current) {
          const data = await bridgeRead("/modbus/read", modbusCfgRef.current);
          if (cancelled) return;
          {
            setModbusStatus({ ok: true, text: "เชื่อมต่อแล้ว" });
            const sn = data.sn;
            if (!sn) {
              // register ว่าง (ถูกล้างหลังอ่าน) -> สแกนครั้งถัดไปนับเป็นชิ้นใหม่ แม้ SN เดิม
              lastSeenRef.current = "";
            } else if (sn !== lastSeenRef.current) {
              lastSeenRef.current = sn;
              await routeScan(sn, "Modbus");
            }
          }
        }
      } catch (err) {
        if (!cancelled) setModbusStatus({ ok: false, text: err.message });
      }
      if (!cancelled) timer = setTimeout(tick, POLL_INTERVAL_MS);
    };
    tick();
    // ปิดหน้า / รีเฟรช ระหว่าง Lock -> ปล่อยเครื่องสแกนให้เครื่องอื่น
    const cfgAtStart = modbusCfgRef.current;
    const onPageHide = () => bridgeDisconnect(cfgAtStart);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("pagehide", onPageHide);
      // Unlock ทั้งหมด / ออกจากระบบ / เปลี่ยนการตั้งค่า -> ปิด connection ทันที
      bridgeDisconnect(cfgAtStart);
    };
  }, [mesAuth, modbusReady, hasLocked, modbusCfg, routeScan]);

  // ---------- operator actions ----------
  const applyOperatorAuth = (auth) => {
    saveJson(MES_AUTH_KEY, auth);
    setMesAuth(auth);
    setMessage(null);
  };

  const submitManual = async (e) => {
    e.preventDefault();
    if (sendingRef.current) {
      setMessage({ type: "error", text: "กำลังส่งชิ้นก่อนหน้าอยู่ รอสักครู่" });
      return;
    }
    const value = manualInput;
    setManualInput("");
    await routeScan(value, "Scanner");
    manualRef.current?.focus();
  };

  const resendLast = () => {
    if (scan?.sn) processScan(scan.sn, scan.source);
  };

  const toggleLock = (st) => {
    if (!locked.has(st.id) && !wo?.mo) {
      setMessage({ type: "error", text: "กรุณาเลือก WO ด้านบนก่อน Lock" });
      return;
    }
    if (locked.has(st.id) && defectPopup?.stationId === st.id) setDefectPopup(null);
    setLocked((prev) => {
      const next = new Set(prev);
      if (next.has(st.id)) next.delete(st.id);
      else next.add(st.id);
      saveJson(MES_LOCKED_KEY, [...next]);
      return next;
    });
  };

  // ---------- งานเสีย ----------
  const openDefect = async (st) => {
    if (sendingRef.current) {
      setMessage({ type: "error", text: "กำลังส่งชิ้นก่อนหน้าอยู่ รอสักครู่" });
      return;
    }
    const base = { stationId: st.id, station: st.station, label: st.label || st.station, sn: "", source: "Scanner", codes: [], loading: true, error: null, defectId: null };
    setDefectPopup(base);
    try {
      const res = await fetch(`${API_URL}/mes/defect-codes?station=${encodeURIComponent(st.station)}`, { headers: readHeaders() });
      if (mesAuthRef.current && (await handleOperator401(res))) return;
      const data = await res.json().catch(() => ({}));
      setDefectPopup((prev) =>
        prev?.stationId !== st.id
          ? prev
          : data.success
            ? { ...prev, codes: data.data, loading: false, error: data.data.length ? null : `ยังไม่มีอาการเสียของ Station ${st.station} — ให้ ME / Q เพิ่มในแท็บ Defect Code ของ dashboard` }
            : { ...prev, loading: false, error: data.message || `โหลดรายการอาการไม่ได้ (HTTP ${res.status})` }
      );
    } catch (err) {
      setDefectPopup((prev) => (prev?.stationId === st.id ? { ...prev, loading: false, error: `โหลดรายการอาการไม่ได้: ${err.message}` } : prev));
    }
  };

  const submitDefect = async () => {
    const p = defectPopupRef.current;
    const code = p?.codes.find((c) => c.id === p.defectId);
    if (!p?.sn || !code) return;
    setDefectPopup(null); // ปิดก่อน ให้ผลสแกนถัดไปกลับไปส่งปกติ — ผลแต่ละ station ดูในแถว station
    const ok = await processScan(p.sn, p.source, { stationId: p.stationId, defectId: code.id, code: code.defect_code, description: code.description });
    setMessage(
      ok
        ? { type: "ok", text: `ส่งงานเสีย ${p.sn} ที่ ${p.label} สำเร็จ (${code.defect_code} ${code.description})` }
        : { type: "error", text: `ส่งงานเสีย ${p.sn} ไม่สำเร็จ — ดูรายละเอียดในแถว station` }
    );
  };

  // เลือก WO ครั้งเดียว ใช้กับทุก station (เปลี่ยนได้เมื่อยังไม่ Lock)
  const changeWo = (mo) => {
    if (!mo) return setWo(null);
    const found = (moByLine[woLine] || []).find((m) => String(m.mo) === mo);
    setWo({ line: woLine, mo, model: found?.model || "" });
  };

  // ---------- staff (ME/admin) ----------
  const handleStaffLogin = async (e) => {
    e.preventDefault();
    try {
      const res = await fetch(`${API_URL}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...staffLogin, deviceId }),
      });
      const data = await res.json();
      const role = String(data?.user?.role || "").toLowerCase();
      if (!res.ok || !data.token) {
        setMessage({ type: "error", text: data.message || "เข้าสู่ระบบไม่สำเร็จ" });
        return;
      }
      if (!STAFF_ROLES.includes(role)) {
        setMessage({ type: "error", text: "การตั้งค่าแก้ไขได้เฉพาะ ME หรือ Admin เท่านั้น" });
        return;
      }
      // ถ้าเป็นบัญชีเดียวกับที่ login dashboard ในเครื่องนี้ อัปเดต token ให้ด้วย (token เดิมใช้ไม่ได้แล้ว)
      if (localStorage.getItem("employeeId") === String(data.user.employee_id)) {
        localStorage.setItem("token", data.token);
        localStorage.setItem("sessionToken", data.token);
      }
      setStaff({ token: data.token, role, name: data.user.name || "" });
      setStaffLogin({ employeeId: "", password: "" });
      setMessage(null);
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    }
  };

  // ออกจากระบบ ME/Admin (กด "เสร็จ" ในหน้าตั้งค่า) — ครั้งหน้าที่เปิดตั้งค่าต้อง login ใหม่
  //  token นี้เป็น token dashboard ที่เก็บในเครื่องด้วย (login dashboard ค้างไว้ / login จากหน้านี้บัญชีเดียวกัน) -> ล้างด้วย
  //  ไม่งั้นเปิดตั้งค่าครั้งหน้าจะเข้าได้เลยโดยไม่ถามรหัส
  const logoutStaff = () => {
    const token = staff?.token;
    setStaff(null);
    setStationForm(null);
    setShowSettings(false);
    if (!token) return;
    fetch(`${API_URL}/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ deviceId }),
    }).catch(() => {});
    if ((localStorage.getItem("token") || localStorage.getItem("sessionToken")) === token) {
      ["token", "sessionToken", "user", "userRole", "employeeId", "userName"].forEach((k) => localStorage.removeItem(k));
    }
  };

  // ---------- เกณฑ์ความสามารถ operator (Line / Station จาก MES, ข้อสอบตั้งในหน้า Lines & Station ของ dashboard) ----------
  const fetchQualExams = async (q) => {
    try {
      const res = await fetch(`${API_URL}/lines/${encodeURIComponent(q.line)}/stations/${encodeURIComponent(q.station)}/exams`);
      const data = await res.json();
      setQualExams((prev) => ({
        ...prev,
        [qualKey(q)]: data.success ? data.data.filter((e) => e.is_required !== false) : { error: data.message || "โหลดเกณฑ์ไม่ได้" },
      }));
    } catch (err) {
      setQualExams((prev) => ({ ...prev, [qualKey(q)]: { error: err.message } }));
    }
  };

  // Line / Station ให้เลือกมาจาก MES (lineInfo ชุดเดียวกับหน้าตั้งค่า station) — ตรงกับหน้า Lines & Station ที่ดึงจาก MES
  const loadQualSettings = () => {
    qualStations.forEach(fetchQualExams);
  };

  const changeQualLine = (line) => setQualForm({ line, station: "" });

  const saveQualStations = (next) => {
    saveJson(MES_QUAL_KEY, next);
    setQualStations(next);
  };

  const addQualStation = () => {
    const q = { line: qualForm.line, station: qualForm.station };
    if (!q.line || !q.station) return;
    if (qualStations.some((x) => qualKey(x) === qualKey(q))) {
      setMessage({ type: "error", text: `มีเกณฑ์ ${q.line} / ${q.station} อยู่แล้ว` });
      return;
    }
    saveQualStations([...qualStations, q]);
    setQualForm((p) => ({ ...p, station: "" }));
    fetchQualExams(q);
  };

  const removeQualStation = (q) => saveQualStations(qualStations.filter((x) => qualKey(x) !== qualKey(q)));

  const openSettings = () => {
    setShowSettings(true);
    setStationForm(null);
    setTestResult(null);
    setModbusForm(modbusCfg ? { ...EMPTY_MODBUS_FORM, ...modbusCfg } : EMPTY_MODBUS_FORM);
    loadQualSettings();
  };

  useEffect(() => {
    if (showSettings && staff && lineInfo.length === 0) fetchLineInfo();
  }, [showSettings, staff, lineInfo.length, fetchLineInfo]);

  // ตั้งชื่อเครื่องนี้ (ใช้ระบุในไฟล์ log)
  const applyTerminal = () => {
    const name = terminalInput.trim().slice(0, 100);
    if (!name) {
      setMessage({ type: "error", text: "กรุณาตั้งชื่อเครื่อง" });
      return;
    }
    saveJson(MES_TERMINAL_KEY, name);
    setTerminal(name);
    setLogs([]);
    setMessage({ type: "ok", text: `เครื่องนี้ใช้ชื่อ "${name}" แล้ว` });
  };

  // การส่งหลาย station (delay / ส่งต่อแม้ไม่สำเร็จ)
  const updateSendOptions = (patch) => {
    const next = loadSendOptions({ ...sendOptions, ...patch });
    saveJson(MES_SEND_KEY, next);
    setSendOptions(next);
    setDelayInput(String(next.delay_sec));
    return next;
  };
  const applyDelay = () => {
    const v = Number(delayInput);
    if (!Number.isFinite(v) || v < 0 || v > MAX_DELAY_SEC) {
      setMessage({ type: "error", text: `Delay ต้องเป็นตัวเลข 0 - ${MAX_DELAY_SEC} วินาที` });
      return;
    }
    const next = updateSendOptions({ delay_sec: Math.round(v * 10) / 10 });
    setMessage({ type: "ok", text: next.delay_sec > 0 ? `ส่ง station ถัดไปหลังรอ ${next.delay_sec} วินาที` : "ไม่รอ (ส่ง station ถัดไปทันที)" });
  };

  const saveModbus = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      // ทดลองเชื่อมต่อก่อนบันทึก (ตรวจ IP / port / register ที่ server)
      await testScannerRequest(modbusForm);
      const cfg = { ...modbusForm };
      saveJson(MES_MODBUS_KEY, cfg);
      setModbusCfg(cfg);
      lastSeenRef.current = "";
      setMessage({ type: "ok", text: "บันทึกการเชื่อมต่อเครื่องสแกนของเครื่องนี้แล้ว" });
    } catch (err) {
      setMessage({ type: "error", text: `ยังไม่บันทึก — ${err.message}` });
    } finally {
      setSaving(false);
    }
  };

  const disableModbus = () => {
    if (!window.confirm("ไม่เชื่อมต่อเครื่องสแกนกับเครื่องนี้? (สแกนด้วย scanner ลงช่องในหน้าเว็บแทน)")) return;
    saveJson(MES_MODBUS_KEY, null);
    setModbusCfg(null);
    setModbusForm(EMPTY_MODBUS_FORM);
    setMessage({ type: "ok", text: "ปิดการเชื่อมต่อเครื่องสแกนของเครื่องนี้แล้ว" });
  };

  // TCP: after -1 = ขอค่าที่เคยได้รับทั้งหมด (ดูค่าล่าสุด) / Modbus: อ่าน register ตอนนี้
  // ทดสอบจาก PC เครื่องนี้ผ่าน MES Bridge (ทดสอบไม่ล้าง register)
  // COM: waitMs 0 = เช็คแค่เปิด port ได้ (ตอนบันทึก) / ทดสอบ = รอสแกน 1 ครั้งไม่เกิน 10 วินาที
  const testScannerRequest = (form, waitMs = 0) =>
    isSerialMode(form)
      ? hasLocked && isSerialMode(modbusCfg)
        ? Promise.reject(new Error("COM port กำลังใช้งานอยู่ (มี station Lock) — Unlock ทุก station ก่อนทดสอบ"))
        : testSerialScanner(form, waitMs)
      : scannerMode(form) === "tcp"
      ? bridgeRead("/tcp/read", { host: form.modbus_host, port: Number(form.tcp_port), after: -1 })
      : bridgeRead("/modbus/read", { ...form, clear_after_read: false, close: true }); // ทดสอบเสร็จปิดทันที

  const testModbus = async () => {
    setTestResult({ loading: true });
    try {
      if (isSerialMode(modbusForm)) setTestResult({ loading: true, text: "เปิด COM port แล้ว — สแกน 1 ครั้งภายใน 10 วินาที..." });
      const data = await testScannerRequest(modbusForm, 10000);
      if (scannerMode(modbusForm) === "tcp" && !hasLocked) bridgeDisconnect(modbusForm); // ทดสอบเสร็จปล่อยเครื่องสแกน
      if (isSerialMode(modbusForm)) {
        setTestResult({
          ok: true,
          text: data.sn ? `เชื่อมต่อได้ — ค่าที่สแกน: ${data.sn}` : "เปิด COM port ได้ — แต่ไม่ได้รับค่าใน 10 วินาที (เช็ค Baud / ตัวจบบรรทัด / scanner ตั้งเป็นโหมด COM)",
        });
      } else if (scannerMode(modbusForm) === "tcp") {
        const last = data.items?.[data.items.length - 1];
        setTestResult({
          ok: true,
          text: last
            ? `เชื่อมต่อได้ — ค่าล่าสุดที่สแกน: ${last.sn}`
            : "เชื่อมต่อได้ — ยังไม่มีการสแกน (ลองสแกน 1 ครั้งแล้วกดทดสอบอีกครั้ง)",
        });
      } else {
        setTestResult({ ok: true, text: data.sn || "(ว่าง — ยังไม่มีค่าสแกน)", raw: data.raw });
      }
    } catch (err) {
      setTestResult({ ok: false, text: err.message });
    }
  };

  const lines = useMemo(() => [...new Set(lineInfo.map((r) => r.line))].sort(), [lineInfo]);
  // Station ของ Line ที่เลือกในเกณฑ์ความสามารถ (จาก MES)
  const qualLineStations = useMemo(
    () => [...new Set(lineInfo.filter((r) => r.line === qualForm.line).map((r) => r.station))].map((id) => ({ id: String(id), name: "" })),
    [lineInfo, qualForm.line]
  );
  const formLine = stationForm?.line;
  const stationsOfFormLine = useMemo(
    () =>
      lineInfo
        .filter((r) => r.line === formLine)
        .sort((a, b) => String(a.station).localeCompare(String(b.station))),
    [lineInfo, formLine]
  );

  const saveStation = (e) => {
    e.preventDefault();
    const { id, label: name, line, section_name, group_name, station, send_mode, barcode_prefix, barcode_length } = stationForm;
    const data = {
      label: name?.trim() || "", line, section_name, group_name, station,
      send_mode: send_mode === "input" ? "input" : "routing",
      barcode_prefix: String(barcode_prefix || "").trim(),
      barcode_length: Math.max(0, Math.floor(Number(barcode_length) || 0)),
    };
    if (id) {
      // เปลี่ยน Line แล้ว WO เดิมใช้ไม่ได้
      setStations((prev) =>
        prev.map((s) => (s.id === id ? { ...s, ...data, ...(s.line !== line ? { mo: null, model_name: null } : {}) } : s))
      );
    } else {
      const newId = `st_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      setStations((prev) => [...prev, { id: newId, ...data, mo: null, model_name: null }]);
    }
    setStationForm(null);
    setMessage({ type: "ok", text: "บันทึก station แล้ว" });
  };

  const deleteStation = (st) => {
    if (!window.confirm(`ลบ station "${st.label || st.station}" (${st.line}) ?`)) return;
    setStations((prev) => prev.filter((s) => s.id !== st.id));
    setLocked((prev) => {
      const next = new Set(prev);
      next.delete(st.id);
      saveJson(MES_LOCKED_KEY, [...next]);
      return next;
    });
  };

  const moveStation = (index, dir) => {
    setStations((prev) => {
      const next = [...prev];
      const target = index + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const scannerAddr = scannerAddrOf(modbusCfg);

  // ---------- styles ----------
  const { card, input, textMain, label, btnPrimary, btnGhost } = mesStyles(isDarkMode);

  const messageBar = message && (
    <div
      className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
        message.type === "ok"
          ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-500"
          : "bg-rose-500/10 border-rose-500/30 text-rose-500"
      }`}
    >
      <span>{message.text}</span>
      <button type="button" onClick={() => setMessage(null)} className="opacity-60 hover:opacity-100">
        ✕
      </button>
    </div>
  );


  // ---------- render: settings ----------
  const renderSettings = () => {
    if (!staff) {
      return (
        <form onSubmit={handleStaffLogin} className={`rounded-2xl border p-5 space-y-3 max-w-sm ${card}`}>
          <div className={`text-sm font-bold ${textMain}`}>เข้าสู่ระบบ ME / Admin</div>
          <p className="text-[11px] text-gray-400">
            การตั้งค่าชื่อเครื่อง / Modbus / station ทำได้เฉพาะ ME หรือ Admin
            (ถ้าบัญชีนี้เปิด dashboard ค้างไว้ที่เครื่องอื่น จะถูกออกจากระบบที่เครื่องนั้น)
          </p>
          <input className={`${input} w-full`} placeholder="รหัสพนักงาน" value={staffLogin.employeeId}
            onChange={(e) => setStaffLogin((p) => ({ ...p, employeeId: e.target.value }))} autoFocus />
          <input className={`${input} w-full`} type="password" placeholder="รหัสผ่าน" value={staffLogin.password}
            onChange={(e) => setStaffLogin((p) => ({ ...p, password: e.target.value }))} />
          <div className="flex gap-2">
            <button type="submit" className={btnPrimary}>เข้าสู่ระบบ</button>
            <button type="button" className={btnGhost} onClick={() => setShowSettings(false)}>ปิด</button>
          </div>
        </form>
      );
    }

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-gray-400">
            ตั้งค่าโดย <span className="font-bold text-blue-400">{staff.name || "-"}</span> ({staff.role.toUpperCase()})
          </div>
          <button type="button" className={btnPrimary} onClick={logoutStaff} title="ปิดหน้าตั้งค่าและออกจากระบบ ME / Admin">
            เสร็จ (ออกจากระบบ ME / Admin)
          </button>
        </div>

        {/* 1) ชื่อเครื่อง */}
        <div className={`rounded-2xl border p-4 space-y-2 ${card}`}>
          <div className={`text-sm font-bold ${textMain}`}>
            1. ชื่อเครื่องนี้ {terminal ? <span className="text-blue-400">: {terminal}</span> : <span className="text-rose-500">(ยังไม่ได้ตั้ง)</span>}
          </div>
          <p className="text-[11px] text-gray-400">
            ใช้ระบุเครื่องในไฟล์ประวัติ (D:\MES logs) — การตั้งค่าทั้งหมดในหน้านี้เก็บในเบราว์เซอร์ของเครื่องนี้
            และส่งขึ้น server ด้วย: ME / Admin ดูและแก้ได้จากหน้า Home แท็บ <b>MES Terminals</b>
            (ล้างข้อมูลเบราว์เซอร์ = ได้รหัสเครื่องใหม่ ใช้ "คัดลอกค่าตั้งจากเครื่องเดิม" ในแท็บนั้นได้)
            <br />รหัสเครื่องนี้ (Device ID): <span className="font-mono font-bold">{deviceId}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <input className={`${input} w-64`} placeholder="เช่น STF32-PC1"
              value={terminalInput} onChange={(e) => setTerminalInput(e.target.value)} />
            <button type="button" className={btnPrimary} onClick={applyTerminal}
              disabled={!terminalInput.trim() || terminalInput.trim() === terminal}>
              ใช้ชื่อนี้กับเครื่องนี้
            </button>
          </div>
        </div>

        {/* 2) Modbus ของเครื่อง (ตั้งครั้งเดียว) */}
        <form onSubmit={saveModbus} className={`rounded-2xl border p-4 space-y-3 ${card}`}>
          <div className={`text-sm font-bold ${textMain}`}>
            2. การเชื่อมต่อเครื่องสแกนของเครื่องนี้{" "}
            {modbusCfg
              ? <span className="text-emerald-500">— ใช้งานอยู่ {scannerAddrOf(modbusCfg)}</span>
              : <span className="text-gray-400">— ยังไม่ได้ตั้ง (ใช้สแกนลงช่องในหน้าเว็บได้)</span>}
          </div>
          <p className="text-[11px] text-gray-400">
            ตั้งครั้งเดียว ใช้กับทุก station ของเครื่องนี้ — สแกน 1 ครั้งส่งให้ทุก station ที่ Lock ตามลำดับ
          </p>
          {/* ประเภทอุปกรณ์: กล้อง Keyence (ผ่าน MES Bridge) / Scanner ต่อ COM port (เบราว์เซอร์อ่านเอง) */}
          <div className="flex flex-wrap gap-2">
            {[
              ["camera", "📷 กล้อง Keyence"],
              ["serial", "🔌 Scanner (COM port)"],
            ].map(([key, text]) => {
              const active = key === "serial" ? isSerialMode(modbusForm) : !isSerialMode(modbusForm);
              return (
                <button key={key} type="button"
                  onClick={() => {
                    if (active) return;
                    setModbusForm({ ...modbusForm, mode: key === "serial" ? "serial" : "tcp" });
                    setTestResult(null);
                  }}
                  className={`px-4 py-2 rounded-xl text-sm font-bold border ${active
                    ? "bg-indigo-600 border-indigo-600 text-white" : "border-gray-400/40 text-gray-400"}`}>
                  {text}
                </button>
              );
            })}
          </div>
          {isSerialMode(modbusForm) && (
            <div className="space-y-3">
              {!serialSupported() && (
                <div className="text-xs p-2 rounded-lg border text-rose-500 border-rose-500/30 font-bold">{serialUnsupportedReason()}</div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={btnGhost} disabled={!serialSupported()}
                  onClick={async () => {
                    try {
                      const picked = await pickSerialPort();
                      setModbusForm((f) => ({ ...f, ...picked }));
                      setTestResult(null);
                    } catch (err) {
                      setTestResult({ ok: false, text: err.message });
                    }
                  }}>
                  เลือก COM port
                </button>
                <span className={`text-xs font-bold ${scannerReady(modbusForm) ? textMain : "text-gray-400"}`}>
                  {scannerReady(modbusForm) ? serialPortLabel(modbusForm) : "ยังไม่ได้เลือก port"}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div>
                  <label className={label}>Baud rate</label>
                  <select className={`${input} w-full`} value={modbusForm.baud_rate}
                    onChange={(e) => setModbusForm({ ...modbusForm, baud_rate: Number(e.target.value) })}>
                    {SERIAL_BAUDS.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                </div>
                <div>
                  <label className={label}>Data bits</label>
                  <select className={`${input} w-full`} value={modbusForm.data_bits}
                    onChange={(e) => setModbusForm({ ...modbusForm, data_bits: Number(e.target.value) })}>
                    <option value={8}>8</option>
                    <option value={7}>7</option>
                  </select>
                </div>
                <div>
                  <label className={label}>Parity</label>
                  <select className={`${input} w-full`} value={modbusForm.parity}
                    onChange={(e) => setModbusForm({ ...modbusForm, parity: e.target.value })}>
                    <option value="none">None</option>
                    <option value="even">Even</option>
                    <option value="odd">Odd</option>
                  </select>
                </div>
                <div>
                  <label className={label}>Stop bits</label>
                  <select className={`${input} w-full`} value={modbusForm.stop_bits}
                    onChange={(e) => setModbusForm({ ...modbusForm, stop_bits: Number(e.target.value) })}>
                    <option value={1}>1</option>
                    <option value={2}>2</option>
                  </select>
                </div>
                <div>
                  <label className={label}>ตัวจบ SN</label>
                  <select className={`${input} w-full`} value={modbusForm.terminator}
                    onChange={(e) => setModbusForm({ ...modbusForm, terminator: e.target.value })}>
                    <option value="auto">Auto (CR / LF)</option>
                    <option value="CR">CR</option>
                    <option value="LF">LF</option>
                    <option value="CRLF">CR+LF</option>
                  </select>
                </div>
              </div>
              <p className="text-[11px] text-gray-400">
                ใช้ Google Chrome / Microsoft Edge — ไม่ต้องเปิด MES Bridge / Scanner ต้องตั้งเป็นโหมด <b>USB-COM (Virtual COM)</b> ไม่ใช่โหมดคีย์บอร์ด
                <br />
                เลือก port ครั้งแรกครั้งเดียว เบราว์เซอร์จำไว้ / เปิด port ระหว่าง Lock station เท่านั้น (เปิดหน้า /MES ได้ทีละแท็บ)
              </p>
            </div>
          )}
          {!isSerialMode(modbusForm) && (
          <p className="text-[11px] text-gray-400">
            PC เครื่องนี้เป็นตัวต่อกล้องเอง ต้องเปิดโปรแกรม <b>MES Bridge</b> (start-mes-bridge.bat) ค้างไว้
          </p>
          )}
          {!isSerialMode(modbusForm) && (
          <div className="flex flex-wrap gap-2">
            {[
              ["tcp", "TCP data port (แนะนำ)"],
              ["modbus", "Modbus TCP"],
            ].map(([key, text]) => (
              <button key={key} type="button"
                onClick={() => { setModbusForm({ ...modbusForm, mode: key }); setTestResult(null); }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${scannerMode(modbusForm) === key
                  ? "bg-blue-600 border-blue-600 text-white" : "border-gray-400/40 text-gray-400"}`}>
                {text}
              </button>
            ))}
          </div>
          )}
          {scannerMode(modbusForm) === "tcp" && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="col-span-2">
                <label className={label}>IP เครื่องสแกน</label>
                <input className={`${input} w-full`} value={modbusForm.modbus_host} required placeholder="192.168.0.10"
                  onChange={(e) => setModbusForm({ ...modbusForm, modbus_host: e.target.value })} />
              </div>
              <div>
                <label className={label}>Data port</label>
                <input type="number" className={`${input} w-full`} value={modbusForm.tcp_port ?? 9004}
                  onChange={(e) => setModbusForm({ ...modbusForm, tcp_port: e.target.value })} />
              </div>
              <p className="col-span-2 sm:col-span-4 text-[11px] text-gray-400">
                เครื่องสแกนส่งผลอ่านมาเองทุกครั้งที่สแกน (สแกนชิ้นเดิมซ้ำก็ส่ง) ไม่ต้องตั้ง register
              </p>
            </div>
          )}
          {scannerMode(modbusForm) === "modbus" && (<>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
            <div className="col-span-2">
              <label className={label}>IP เครื่องสแกน</label>
              <input className={`${input} w-full`} value={modbusForm.modbus_host} required placeholder="192.168.0.10"
                onChange={(e) => setModbusForm({ ...modbusForm, modbus_host: e.target.value })} />
            </div>
            <div>
              <label className={label}>Port</label>
              <input type="number" className={`${input} w-full`} value={modbusForm.modbus_port}
                onChange={(e) => setModbusForm({ ...modbusForm, modbus_port: e.target.value })} />
            </div>
            <div>
              <label className={label}>Unit ID</label>
              <input type="number" className={`${input} w-full`} value={modbusForm.unit_id}
                onChange={(e) => setModbusForm({ ...modbusForm, unit_id: e.target.value })} />
            </div>
            <div>
              <label className={label}>Register</label>
              <select className={`${input} w-full`} value={modbusForm.register_type}
                onChange={(e) => setModbusForm({ ...modbusForm, register_type: e.target.value })}>
                <option value="holding">Holding (4x)</option>
                <option value="input">Input (3x)</option>
              </select>
            </div>
            <div>
              <label className={label}>Address เริ่ม</label>
              <input type="number" className={`${input} w-full`} value={modbusForm.start_address}
                onChange={(e) => setModbusForm({ ...modbusForm, start_address: e.target.value })} />
            </div>
            <div>
              <label className={label}>จำนวน word</label>
              <input type="number" className={`${input} w-full`} value={modbusForm.word_count}
                onChange={(e) => setModbusForm({ ...modbusForm, word_count: e.target.value })} />
            </div>
            <div>
              <label className={label}>ลำดับ byte</label>
              <select className={`${input} w-full`} value={modbusForm.byte_order}
                onChange={(e) => setModbusForm({ ...modbusForm, byte_order: e.target.value })}>
                <option value="BE">Hi-Lo (BE)</option>
                <option value="LE">Lo-Hi (LE)</option>
              </select>
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-gray-400">
            <input type="checkbox" checked={modbusForm.clear_after_read}
              onChange={(e) => setModbusForm({ ...modbusForm, clear_after_read: e.target.checked })} />
            อ่านแล้วล้าง register เป็น 0 (Holding เท่านั้น — สแกนชิ้นเดิมซ้ำได้ เช่น ส่ง FAIL หลัง PASS)
          </label>
          </>)}
          {testResult && (
            <div className={`text-xs p-2 rounded-lg border ${testResult.loading ? "text-gray-400 border-gray-500/30"
              : testResult.ok ? "text-emerald-500 border-emerald-500/30" : "text-rose-500 border-rose-500/30"}`}>
              {testResult.loading ? testResult.text || "กำลังอ่าน..." : (
                <>
                  <div className="font-bold break-all">{testResult.text}</div>
                  {testResult.raw && <div className="text-[10px] opacity-70 break-all">raw: [{testResult.raw.join(", ")}]</div>}
                </>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary}
              disabled={saving || (isSerialMode(modbusForm) && (!serialSupported() || !scannerReady(modbusForm)))}>
              {saving ? "กำลังทดสอบ..." : "ทดสอบแล้วบันทึก"}
            </button>
            <button type="button" className={btnGhost} onClick={testModbus}
              disabled={!scannerReady(modbusForm) || testResult?.loading}>ทดสอบเชื่อมต่อ</button>
            {modbusCfg && (
              <button type="button" className="px-3 py-2 rounded-xl text-xs font-bold border border-rose-500/40 text-rose-500 hover:bg-rose-500/10"
                onClick={disableModbus}>
                ไม่เชื่อมต่อเครื่องสแกน
              </button>
            )}
          </div>
        </form>

        {/* 3) Station (แค่ Line / Station) */}
        <div className={`rounded-2xl border ${card}`}>
          <div className="p-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className={`text-sm font-bold ${textMain}`}>3. Station ของเครื่องนี้ (เรียงตามลำดับที่ส่ง บน → ล่าง)</div>
              <p className="text-[11px] text-gray-400">เลือกแค่ Line / Station จาก MES</p>
            </div>
            <div className="flex gap-2">
              <button type="button" className={btnGhost} onClick={fetchLineInfo}>↻ โหลด Line จาก MES</button>
              <button type="button" className={btnPrimary} onClick={() => setStationForm({ ...EMPTY_STATION_FORM })}>
                + เพิ่ม station
              </button>
            </div>
          </div>

          {stationForm && (
            <form onSubmit={saveStation} className={`mx-4 mb-4 rounded-xl border p-4 space-y-3 ${isDarkMode ? "border-slate-700" : "border-gray-200"}`}>
              <div className={`text-sm font-bold ${textMain}`}>{stationForm.id ? "แก้ไข station" : "เพิ่ม station"}</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className={label}>Line (MES)</label>
                  <select className={`${input} w-full`} value={stationForm.line} required
                    onChange={(e) => setStationForm({ ...stationForm, line: e.target.value, station: "", section_name: "", group_name: "" })}>
                    <option value="">— เลือก Line —</option>
                    {stationForm.line && !lines.includes(stationForm.line) && <option value={stationForm.line}>{stationForm.line}</option>}
                    {lines.map((l) => <option key={l} value={l}>{l}</option>)}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className={label}>Station (MES)</label>
                  <select className={`${input} w-full`} required
                    value={stationForm.station ? `${stationForm.section_name}|${stationForm.group_name}|${stationForm.station}` : ""}
                    onChange={(e) => {
                      const r = stationsOfFormLine.find((x) => `${x.section}|${x.group}|${x.station}` === e.target.value);
                      setStationForm({ ...stationForm, station: r?.station || "", section_name: r?.section || "", group_name: r?.group || "" });
                    }}>
                    <option value="">— เลือก Station —</option>
                    {stationForm.station && !stationsOfFormLine.some((x) => x.station === stationForm.station) && (
                      <option value={`${stationForm.section_name}|${stationForm.group_name}|${stationForm.station}`}>{stationForm.station}</option>
                    )}
                    {stationsOfFormLine.map((r) => (
                      <option key={`${r.section}|${r.group}|${r.station}`} value={`${r.section}|${r.group}|${r.station}`}>
                        {r.station} · {r.section} / {r.group}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={label}>ชื่อเรียก (ไม่บังคับ)</label>
                  <input className={`${input} w-full`} value={stationForm.label || ""}
                    onChange={(e) => setStationForm({ ...stationForm, label: e.target.value })} />
                </div>
                <div>
                  <label className={label}>วิธีส่ง MES</label>
                  <select className={`${input} w-full`} value={stationForm.send_mode || "routing"}
                    onChange={(e) => setStationForm({ ...stationForm, send_mode: e.target.value })}>
                    <option value="routing">routing-update (PASS / FAIL)</option>
                    <option value="input">input-update</option>
                  </select>
                </div>
                {stationForm.send_mode === "input" && (
                  <>
                    <div>
                      <label className={label}>Barcode Prefix</label>
                      <input className={`${input} w-full`} value={stationForm.barcode_prefix || ""}
                        onChange={(e) => setStationForm({ ...stationForm, barcode_prefix: e.target.value })} />
                    </div>
                    <div>
                      <label className={label}>Barcode Length (0 = ไม่กำหนด)</label>
                      <input type="number" min="0" className={`${input} w-full`} value={stationForm.barcode_length ?? 0}
                        onChange={(e) => setStationForm({ ...stationForm, barcode_length: e.target.value })} />
                    </div>
                  </>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={btnPrimary}>บันทึก</button>
                <button type="button" className={btnGhost} onClick={() => setStationForm(null)}>ยกเลิก</button>
              </div>
            </form>
          )}

          <div className={`divide-y border-t ${isDarkMode ? "divide-slate-700/60 border-slate-700/60" : "divide-gray-100 border-gray-100"}`}>
            {stations.length === 0 && <div className="p-6 text-center text-xs text-gray-400">ยังไม่มี station</div>}
            {stations.map((st, i) => (
              <div key={st.id} className="p-3 flex flex-wrap items-center gap-3">
                <div className="flex flex-col">
                  <button type="button" className="text-xs text-gray-400 hover:text-blue-500 disabled:opacity-20" disabled={i === 0}
                    onClick={() => moveStation(i, -1)}>▲</button>
                  <button type="button" className="text-xs text-gray-400 hover:text-blue-500 disabled:opacity-20"
                    disabled={i === stations.length - 1} onClick={() => moveStation(i, 1)}>▼</button>
                </div>
                <span className="w-6 h-6 shrink-0 rounded-full bg-blue-600 text-white text-[11px] font-black flex items-center justify-center">
                  {i + 1}
                </span>
                <div className="flex-1 min-w-0">
                  <div className={`text-sm font-bold truncate ${textMain}`}>{st.label || st.station}</div>
                  <div className="text-[11px] text-gray-400">
                    <span className="text-blue-400 font-semibold">{st.line}</span> · {st.station} · {st.section_name}/{st.group_name} ·{" "}
                    <span className={isInputMode(st) ? "text-amber-500 font-semibold" : ""}>
                      {isInputMode(st) ? "input-update" : "routing-update"}
                    </span>
                  </div>
                </div>
                <button type="button" className={btnGhost} onClick={() => setStationForm({ ...EMPTY_STATION_FORM, ...st })}>
                  แก้ไข
                </button>
                <button type="button" className="px-3 py-2 rounded-xl text-xs font-bold border border-rose-500/40 text-rose-500 hover:bg-rose-500/10"
                  onClick={() => deleteStation(st)}>
                  ลบ
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* 4) เกณฑ์ความสามารถ operator (Line / Station จาก MES, ข้อสอบจาก Lines & Station ของ dashboard) */}
        <div className={`rounded-2xl border p-4 space-y-3 ${card}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className={`text-sm font-bold ${textMain}`}>
                4. เกณฑ์ความสามารถ operator ของเครื่องนี้{" "}
                {qualStations.length === 0 && <span className="text-gray-400">— ยังไม่ตั้ง (เช็คแค่เคยทำข้อสอบ)</span>}
              </div>
              <p className="text-[11px] text-gray-400">
                operator ต้องผ่านข้อสอบบังคับของ <b>ทุก</b> Line / Station ที่เลือก ถึงจะ login ได้
                (ข้อสอบและคะแนนขั้นต่ำ ตั้งในหน้า Lines &amp; Stations ของ dashboard)
              </p>
            </div>
            <button type="button" className={btnGhost} onClick={() => { loadQualSettings(); fetchLineInfo(); }}>↻ โหลดใหม่</button>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className={label}>Line (MES)</label>
              <select className={`${input} w-40`} value={qualForm.line} onChange={(e) => changeQualLine(e.target.value)}>
                <option value="">— เลือก Line —</option>
                {lines.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
            <div>
              <label className={label}>Station</label>
              <select className={`${input} w-72`} value={qualForm.station} disabled={!qualForm.line}
                onChange={(e) => setQualForm((p) => ({ ...p, station: e.target.value }))}>
                <option value="">— เลือก Station —</option>
                {qualLineStations.map((s) => (
                  <option key={s.id} value={s.id}>{s.id}{s.name ? ` — ${s.name}` : ""}</option>
                ))}
              </select>
            </div>
            <button type="button" className={btnPrimary} onClick={addQualStation} disabled={!qualForm.line || !qualForm.station}>
              + เพิ่มเกณฑ์
            </button>
          </div>

          <div className="space-y-2">
            {qualStations.map((q) => {
              const exams = qualExams[qualKey(q)];
              return (
                <div key={qualKey(q)} className={`flex flex-wrap items-start justify-between gap-2 p-3 rounded-xl ${isDarkMode ? "bg-slate-900" : "bg-gray-50"}`}>
                  <div className="text-xs space-y-1">
                    <div className={`font-bold ${textMain}`}>{q.line} / {q.station}</div>
                    <div className="text-gray-400">
                      {!exams
                        ? "กำลังโหลดเกณฑ์..."
                        : exams.error
                          ? <span className="text-rose-500">{exams.error}</span>
                          : exams.length === 0
                            ? "ไม่มีข้อสอบบังคับ — เช็คแค่เคยทำข้อสอบ"
                            : exams.map((e) => `${String(e.file_name || e.config_key).replace(".xlsx", "")} ≥ ${Number(e.min_score) || 80}`).join(", ")}
                    </div>
                  </div>
                  <button type="button" className="px-3 py-2 rounded-xl text-xs font-bold border border-rose-500/40 text-rose-500 hover:bg-rose-500/10"
                    onClick={() => removeQualStation(q)}>
                    ลบ
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* 5) การส่งหลาย station */}
        <div className={`rounded-2xl border p-4 space-y-3 ${card}`}>
          <div className={`text-sm font-bold ${textMain}`}>5. การส่งไปหลาย station</div>
          <p className="text-[11px] text-gray-400">
            สแกน 1 ครั้งส่งให้ทุก station ที่ Lock ตามลำดับบนลงล่าง — ตั้งเวลารอระหว่าง station และให้ส่งต่อเมื่อ station ก่อนหน้าไม่สำเร็จ
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className={label}>Delay ก่อนส่ง station ถัดไป (วินาที)</label>
              <input className={`${input} w-40`} type="number" min="0" max={MAX_DELAY_SEC} step="0.1"
                value={delayInput} onChange={(e) => setDelayInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") applyDelay(); }} />
            </div>
            <button type="button" className={btnPrimary} onClick={applyDelay}
              disabled={delayInput === "" || Number(delayInput) === sendOptions.delay_sec}>
              บันทึก Delay
            </button>
            <span className="text-[11px] text-gray-400 pb-2">
              ตอนนี้: {sendOptions.delay_sec > 0 ? `รอ ${sendOptions.delay_sec} วินาที` : "ไม่รอ"} (0 = ส่งทันที)
            </span>
          </div>
          <label className={`flex items-start gap-2 text-xs cursor-pointer ${textMain}`}>
            <input type="checkbox" className="mt-0.5" checked={sendOptions.continue_on_error}
              onChange={(e) => {
                const next = updateSendOptions({ continue_on_error: e.target.checked });
                setMessage({ type: "ok", text: next.continue_on_error ? "station ไม่สำเร็จ จะส่ง station ถัดไปต่อ" : "station ไม่สำเร็จ จะหยุดไม่ส่ง station ถัดไป" });
              }} />
            <span>
              ส่ง station ถัดไปต่อ แม้ station ก่อนหน้าส่งไม่สำเร็จ
              <span className="block text-[11px] text-gray-400">
                ไม่ติ๊ก = หยุดที่ station ที่ไม่สำเร็จ
              </span>
            </span>
          </label>
        </div>
      </div>
    );
  };

  // ---------- render ----------
  const wrapper = `min-h-screen p-4 sm:p-6 space-y-5 ${isDarkMode ? "bg-[#0F172A]" : "bg-[#F4F6F8]"}`;

  const header = (
    <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
      <div>
        <h2 className={`text-2xl font-bold ${isDarkMode ? "text-white" : "text-gray-900"}`}>MES Update</h2>
        <p className={`text-xs mt-1 ${isDarkMode ? "text-slate-400" : "text-gray-500"}`}>
          เลือก WO ครั้งเดียว → สแกน QR 1 ครั้ง → ส่ง update route ไปทุก station ที่ Lock ตามลำดับบนลงล่าง (WO เดียวกันทุก station)
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className={`px-3 py-2 rounded-xl border text-xs ${card}`}>
          <span className="text-gray-400">เครื่อง </span>
          <span className={`font-bold ${terminal ? "text-blue-400" : "text-rose-500"}`}>{terminal || "ยังไม่ได้ตั้ง"}</span>
        </div>
        {mesAuth && (
          <div className={`px-3 py-2 rounded-xl border text-xs ${card}`}>
            <span className={`font-bold ${textMain}`}>{mesAuth.operator?.name || mesAuth.operator?.employee_id}</span>
            <span className="text-gray-400"> · #{mesAuth.operator?.employee_id} · หมดเวลา {formatTime(mesAuth.expires_at)}</span>
          </div>
        )}
        {!showSettings && (
          <button type="button" className={btnGhost} onClick={openSettings}>⚙ ตั้งค่า (ME/Admin)</button>
        )}
        {mesAuth && (
          <button type="button" className={btnGhost} onClick={() => logoutOperator()}>ออกจากระบบ</button>
        )}
      </div>
    </div>
  );

  if (showSettings) {
    return (
      <div className={wrapper}>
        <AnnouncementPopup announcement={currentAnnouncement} queue={announcementQueue} left={announcementLeft}
          onAck={ackAnnouncement} isDarkMode={isDarkMode} />
        {header}
        {messageBar}
        {renderSettings()}
      </div>
    );
  }

  if (!mesAuth) {
    return (
      <>
        <AnnouncementPopup announcement={currentAnnouncement} queue={announcementQueue} left={announcementLeft}
          onAck={ackAnnouncement} isDarkMode={isDarkMode} />
        <MesLogin
          onLoggedIn={applyOperatorAuth}
          onOpenSettings={openSettings}
          terminal={terminal}
          qualStations={qualStations}
          message={message?.type === "error" ? message.text : ""}
        />
      </>
    );
  }

  return (
    <div className={wrapper}>
      <AnnouncementPopup announcement={currentAnnouncement} queue={announcementQueue} left={announcementLeft}
          onAck={ackAnnouncement} isDarkMode={isDarkMode} />
      {passPopup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center pointer-events-none">
          <div className="px-16 py-8 rounded-3xl bg-emerald-600 text-white text-7xl font-black shadow-2xl">PASS</div>
        </div>
      )}
      <DefectPopup popup={defectPopup} stations={stations} locked={locked} wo={wo} sending={sending}
        setDefectPopup={setDefectPopup} onSubmit={submitDefect} isDarkMode={isDarkMode} />
      {header}
      {messageBar}

      {/* WO เลือกครั้งเดียว + Progress (อยู่บนสุด เลือกก่อนสแกน) */}
      <WoPanel isDarkMode={isDarkMode} wo={wo} woLine={woLine} stationLines={stationLines} mos={moByLine[woLine] || []}
        hasLocked={hasLocked} woProgress={woProgress} onSelectLine={setWoLine} onChangeWo={changeWo}
        onReloadMo={() => fetchMoList(woLine)} onReloadProgress={() => fetchWoProgress(wo.mo)} />

      {/* QR ที่อ่านได้ล่าสุด + ช่องสแกนด้วย scanner */}
      <div className={`rounded-2xl border p-4 space-y-3 ${card}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className={`text-sm font-bold ${textMain}`}>QR Code ที่อ่านได้</div>
          <div className="text-[11px]">
            {!modbusReady ? (
              <span className="text-gray-400">เครื่องสแกน: ไม่ได้เชื่อมต่อ (สแกนด้วย scanner ลงช่องด้านล่าง)</span>
            ) : !hasLocked ? (
              <span className="text-gray-400">เครื่องสแกน {scannerAddr} — รอ Lock station</span>
            ) : modbusStatus?.ok === false ? (
              <span className="text-rose-500 font-bold">เครื่องสแกน {scannerAddr}: {modbusStatus.text}</span>
            ) : (
              <span className="text-emerald-500 font-bold">● เครื่องสแกน {scannerAddr} พร้อมรับค่า</span>
            )}
          </div>
        </div>

        <div className={`flex flex-wrap items-center gap-3 p-3 rounded-xl ${isDarkMode ? "bg-slate-900" : "bg-gray-50"}`}>
          {scan ? (
            <>
              <span className={`px-2 py-0.5 rounded-md text-[10px] font-black ${scan.source === "Scanner" ? "bg-violet-600 text-white" : "bg-blue-600 text-white"}`}>
                {SOURCE_LABEL[scan.source] || scan.source}
              </span>
              <span className={`text-lg font-mono font-black break-all ${textMain}`}>{scan.sn}</span>
              <span className="text-[11px] text-gray-400">{formatTime(scan.at)}</span>
              <button type="button" className={`${btnGhost} ml-auto`} onClick={resendLast} disabled={sending}>
                ↻ ส่งอีกครั้ง
              </button>
            </>
          ) : (
            <span className="text-xs text-gray-400">ยังไม่มีการสแกน</span>
          )}
        </div>

        <form onSubmit={submitManual} className="flex gap-2">
          <input
            ref={manualRef}
            className={`${input} flex-1 text-sm font-mono`}
            placeholder="สแกนด้วย scanner หรือพิมพ์ QR แล้วกด Enter"
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            disabled={!hasLocked}
          />
          <button type="submit" className={btnPrimary} disabled={!manualInput.trim() || sending || !hasLocked}>
            {sending ? "กำลังส่ง..." : "ส่ง"}
          </button>
        </form>
      </div>

      {stations.length === 0 ? (
        <div className={`rounded-2xl border p-10 text-center text-xs text-gray-400 ${card}`}>
          เครื่องนี้ยังไม่มี station — ให้ ME / Admin กด "⚙ ตั้งค่า" เพื่อเพิ่ม
        </div>
      ) : (
        <div className="space-y-3">
          {stations.map((st, i) => {
            const isLocked = locked.has(st.id);
            const rt = runtime[st.id];
            return (
              <div
                key={st.id}
                className={`rounded-2xl border p-4 flex flex-col lg:flex-row lg:items-center gap-3 ${card} ${
                  isLocked ? "ring-2 ring-emerald-500/60" : ""
                }`}
              >
                <div className="flex items-center gap-3 lg:w-72 min-w-0">
                  <span className="w-7 h-7 shrink-0 rounded-full bg-blue-600 text-white text-xs font-black flex items-center justify-center">
                    {i + 1}
                  </span>
                  <div className="min-w-0">
                    <div className={`text-sm font-bold truncate ${textMain}`}>{st.label || st.station}</div>
                    <div className="text-[11px] text-gray-400 truncate">
                      <span className="text-blue-400 font-semibold">{st.line}</span> · {st.station}
                      {isInputMode(st) && <span className="text-amber-500 font-semibold"> · INPUT</span>}
                    </div>
                  </div>
                </div>

                {/* WO มาจากกล่องด้านบน (เลือกครั้งเดียวใช้ทุก station) */}
                <div className="lg:w-56 text-xs">
                  <span className="text-gray-400">WO </span>
                  {wo?.mo
                    ? <span className={`font-mono font-bold ${textMain}`}>{wo.mo}</span>
                    : <span className="text-rose-500 font-bold">ยังไม่เลือก</span>}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    {isLocked ? statusPill(rt) : <span className="text-[11px] text-gray-400">ยังไม่ Lock (ไม่ส่ง)</span>}
                    {isLocked && rt?.sn && <span className={`text-xs font-mono font-bold truncate ${textMain}`}>{rt.sn}</span>}
                  </div>
                  {isLocked && rt?.text && (
                    <div className={`text-[11px] truncate ${rt.status === "error" ? "text-rose-500" : "text-gray-400"}`} title={rt.text}>
                      {rt.text}
                    </div>
                  )}
                </div>

                {/* ยอด OK / NG ของ station นี้ในกะนี้ (ส่ง MES สำเร็จ) */}
                <div className="flex gap-2 shrink-0"
                  title={`ยอดส่ง MES สำเร็จของ station นี้ใน${shiftSummary?.shift === "night" ? "กะดึก (19:40 - 07:40)" : "กะเช้า (07:40 - 19:40)"}`}>
                  <div className="w-24 py-1.5 rounded-xl bg-emerald-600 text-white text-center">
                    <div className="text-[11px] font-black opacity-80 leading-none">OK</div>
                    <div className="text-3xl font-black leading-tight tabular-nums">{shiftCount(st).ok}</div>
                  </div>
                  <div className="w-24 py-1.5 rounded-xl bg-rose-600 text-white text-center">
                    <div className="text-[11px] font-black opacity-80 leading-none">NG</div>
                    <div className="text-3xl font-black leading-tight tabular-nums">{shiftCount(st).ng}</div>
                  </div>
                </div>

                {/* ส่งงานเสียที่ station นี้ (station ที่ Lock ก่อนหน้าจะถูกส่งผ่านให้ก่อน) */}
                {isLocked && (
                  <button
                    type="button"
                    onClick={() => openDefect(st)}
                    disabled={sending}
                    className="px-5 py-2.5 self-stretch rounded-xl text-sm font-black shrink-0 bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-40"
                  >
                    ✖ งานเสีย
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => toggleLock(st)}
                  className={`px-5 py-2.5 self-stretch rounded-xl text-sm font-black shrink-0 ${
                    isLocked ? "bg-emerald-600 hover:bg-emerald-700 text-white" : "bg-slate-500/15 text-gray-500 hover:bg-slate-500/25"
                  }`}
                >
                  {isLocked ? "🔒 Locked" : "🔓 Lock"}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className={`rounded-2xl border ${card}`}>
        <div className={`px-4 py-3 text-sm font-bold ${textMain}`}>ประวัติล่าสุด</div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-gray-400 text-left">
              <tr>
                <th className="px-4 py-2">เวลา</th>
                <th className="px-4 py-2">Line / Station</th>
                <th className="px-4 py-2">WO</th>
                <th className="px-4 py-2">SN</th>
                <th className="px-4 py-2">ผู้สแกน</th>
                <th className="px-4 py-2">ผล</th>
              </tr>
            </thead>
            <tbody className={textMain}>
              {logs.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-6 text-center text-gray-400">ยังไม่มีประวัติ</td></tr>
              )}
              {logs.map((l, idx) => (
                <tr key={`${l.time}-${idx}`} className={`border-t ${isDarkMode ? "border-slate-700/60" : "border-gray-100"}`}>
                  <td className="px-4 py-2 whitespace-nowrap">{l.time}</td>
                  <td className="px-4 py-2 whitespace-nowrap">{l.line} / {l.station}</td>
                  <td className="px-4 py-2">{l.mo}</td>
                  <td className="px-4 py-2 font-mono">{l.sn}</td>
                  <td className="px-4 py-2 whitespace-nowrap">{l.emp_name || l.emp_no}</td>
                  <td className="px-4 py-2 whitespace-nowrap" title={l.mes_response || ""}>
                    <span className="inline-flex items-center gap-1">
                      {resultBadge(l.result || "PASS")}
                      {l.success
                        ? <span className="px-2 py-0.5 rounded-md text-[10px] font-black bg-emerald-600 text-white">ส่งแล้ว</span>
                        : <span className="px-2 py-0.5 rounded-md text-[10px] font-black bg-rose-600 text-white">ส่งไม่สำเร็จ</span>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
