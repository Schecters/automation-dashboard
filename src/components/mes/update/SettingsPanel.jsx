import { useMemo } from "react";
import { deviceId } from "../../../socket";
import { SERIAL_BAUDS, serialSupported, serialUnsupportedReason, serialPortLabel, pickSerialPort, testSerialScanner } from "../serialScanner";
import { MAX_DELAY_SEC } from "../../../shared/mesTerminalConfig";
import {
  API_URL, MES_LOCKED_KEY, MES_TERMINAL_KEY, MES_MODBUS_KEY, MES_QUAL_KEY, MES_SEND_KEY, STAFF_ROLES,
  qualKey, loadSendOptions, saveJson, EMPTY_STATION_FORM, isInputMode,
} from "./storage";
import { scannerMode, isSerialMode, scannerReady, scannerAddrOf, bridgeRead, bridgeDisconnect, EMPTY_MODBUS_FORM } from "./scanner";
import { mesStyles } from "./styles";

// ⚙️ หน้าตั้งค่าของเครื่อง /MES (ME / Admin): login ME/Admin, ชื่อเครื่อง, เครื่องสแกน, station, เกณฑ์ความสามารถ, การส่งหลาย station
//  state ทั้งหมดอยู่ใน MesUpdate (ค่าจากหน้า Home / เปิดหน้าตั้งค่าใหม่ต้องรีเซ็ตฟอร์มได้) — ไฟล์นี้มีแค่ handler + หน้าจอ
//  lastSeenRef = ref ตัวเดียวกับที่ MesUpdate ใช้อ่าน Modbus (ล้างเมื่อบันทึกเครื่องสแกนใหม่)
export default function SettingsPanel({
  isDarkMode = false,
  staff, setStaff, setShowSettings, setMessage, staffLogin, setStaffLogin,
  terminal, setTerminal, terminalInput, setTerminalInput, setLogs,
  modbusCfg, setModbusCfg, modbusForm, setModbusForm, testResult, setTestResult, saving, setSaving, lastSeenRef, hasLocked,
  stations, setStations, setLocked, stationForm, setStationForm, lineInfo, fetchLineInfo,
  qualStations, setQualStations, qualForm, setQualForm, qualExams, fetchQualExams, loadQualSettings,
  sendOptions, setSendOptions, delayInput, setDelayInput,
}) {
  const { card, input, textMain, label, btnPrimary, btnGhost } = mesStyles(isDarkMode);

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
}
