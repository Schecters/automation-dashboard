import { useEffect, useCallback, useMemo, useRef } from "react";
import { socket, deviceId } from "../../../socket";
import { normalizeConfig } from "../../../shared/mesTerminalConfig";
import { API_URL, MES_SYNC_KEY, TERMINAL_REPORT_MS, loadJson, saveJson } from "./storage";

// ---------- ซิงก์ค่าตั้งกับ server (หน้า Home แท็บ "MES Terminals" ดู / แก้ได้) ----------
//  เครื่องรายงานค่าตั้ง + สถานะ (ค่าเปลี่ยน / ทุก 60 วิ) — server ใหม่กว่า (มีคนแก้จากหน้า Home) = ใช้ค่าของ server
//  ยังไม่ login: ถามแค่ "มีค่าใหม่ไหม" (pending) เพราะหน้า login ก็ใช้เกณฑ์ความสามารถของเครื่อง
//  ค่าจาก server → onRemoteConfig(next, prev, by) (MesUpdate เอาไปใช้กับ state ของหน้า) แล้ว hook นี้จำ rev ใหม่
//  ประกาศที่ server ส่งมาด้วย → setAnnouncements (useAnnouncements)
//  mesAuthRef = ref ตัวเดียวกับใน MesUpdate
export default function useConfigSync({
  terminal, modbusCfg, stations, qualStations, sendOptions, savedWo,
  showSettings, mesAuth, wo, locked, modbusStatus,
  staff, readHeaders, mesAuthRef, onRemoteConfig, setAnnouncements,
}) {
  const terminalConfig = useMemo(
    () => normalizeConfig({ terminal, scanner: modbusCfg, stations, qualStations, sendOptions, wo: savedWo }),
    [terminal, modbusCfg, stations, qualStations, sendOptions, savedWo]
  );
  const terminalConfigJson = useMemo(() => JSON.stringify(terminalConfig), [terminalConfig]);
  const woMo = wo?.mo;
  const woLine = wo?.line;
  const woModel = wo?.model;
  const terminalStatus = useMemo(
    () => ({
      page: showSettings ? "settings" : mesAuth ? "work" : "login",
      operator: mesAuth?.operator ? { employee_id: mesAuth.operator.employee_id, name: mesAuth.operator.name || "" } : null,
      wo: woMo ? { line: woLine || "", mo: woMo, model: woModel || "" } : null,
      locked: stations.filter((s) => locked.has(s.id)).map((s) => s.id),
      scanner: locked.size > 0 && modbusStatus ? { ok: modbusStatus.ok !== false, text: modbusStatus.text || "" } : null,
    }),
    [showSettings, mesAuth, woMo, woLine, woModel, stations, locked, modbusStatus]
  );
  const terminalStatusJson = JSON.stringify(terminalStatus);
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

  // ค่าตั้งจากหน้า Home → ให้ MesUpdate ใช้ทันที แล้วจำว่าตรงกับ server rev นี้
  const applyRemoteConfig = useCallback(
    (raw, rev, by) => {
      const next = normalizeConfig(raw);
      const prev = terminalConfigRef.current;
      onRemoteConfig(next, prev, by);
      terminalConfigRef.current = next;
      saveSync(rev, JSON.stringify(next));
    },
    [onRemoteConfig]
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
  }, [applyRemoteConfig, setAnnouncements, mesAuthRef]);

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
}
