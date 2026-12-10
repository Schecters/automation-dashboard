import { normalizeSendOptions } from "../../../shared/mesTerminalConfig";

// 💾 ค่าที่หน้า /MES เก็บในเบราว์เซอร์ของเครื่องนี้ (localStorage) + ค่าคงที่ที่ใช้ร่วมกันใน MesUpdate
//  ห้ามเปลี่ยนชื่อ key — เครื่องหน้าไลน์ทุกเครื่องเก็บค่าด้วยชื่อเหล่านี้อยู่แล้ว
export const API_URL = "/api";
export const MES_AUTH_KEY = "mesAuth";
export const MES_LOCKED_KEY = "mesLockedStations";
export const MES_TERMINAL_KEY = "mesTerminal"; // ชื่อเครื่องนี้ (ใช้ระบุในไฟล์ log)
export const MES_STATIONS_KEY = "mesStations"; // station ของเครื่องนี้ เรียงบนลงล่าง
export const MES_MODBUS_KEY = "mesModbus"; // การเชื่อมต่อเครื่องสแกน (null = ไม่ใช้ Modbus)
// เกณฑ์ความสามารถ operator ของเครื่องนี้ [{ line, station }] จาก Lines & Stations ของ dashboard (ว่าง = เช็คแค่เคยทำข้อสอบ)
export const MES_QUAL_KEY = "mesQualStations";
export const MES_WO_KEY = "mesWo"; // WO ที่เลือก { line, mo, model } ใช้กับทุก station
export const WO_PROGRESS_POLL_MS = 30000;
export const qualKey = (q) => `${q.line}|${q.station}`;
// การส่งหลาย station ของเครื่องนี้: delay_sec = รอกี่วินาทีก่อนส่ง station ถัดไป,
// continue_on_error = station ไหนส่งไม่สำเร็จ ก็ส่ง station ถัดไปต่อ
export const MES_SEND_KEY = "mesSendOptions";
// rev / ค่าตั้งล่าสุดที่ตรงกับ server { rev, json } (หน้า Home แท็บ MES Terminals)
export const MES_SYNC_KEY = "mesConfigSync";
export const TERMINAL_REPORT_MS = 60000;
export const MES_ACKED_KEY = "mesAnnouncementsAcked"; // id ประกาศที่เครื่องนี้กดรับทราบแล้ว
export const loadSendOptions = normalizeSendOptions;
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const POLL_INTERVAL_MS = 700;
export const STAFF_ROLES = ["admin", "me"];
export const PASS_POPUP_MS = 300; // popup PASS หลังส่ง MES ผ่าน

// ค่าในเบราว์เซอร์ผิดรูปแบบ (เช่นแก้มือ / รุ่นเก่า) -> ใช้ค่าเริ่มต้น ไม่ให้ทั้งหน้าพัง
export const loadJson = (key, fallback) => {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    if (v === null || v === undefined) return fallback;
    if (Array.isArray(fallback)) return Array.isArray(v) ? v : fallback;
    if (typeof fallback === "string") return typeof v === "string" ? v : fallback;
    if (fallback === null) return typeof v === "object" && !Array.isArray(v) ? v : null;
    return v;
  } catch {
    return fallback;
  }
};
export const saveJson = (key, value) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // localStorage ใช้ไม่ได้ ก็ทำงานต่อได้ (แค่ไม่จำค่า)
  }
};

export const loadMesAuth = () => {
  const a = loadJson(MES_AUTH_KEY, null);
  if (!a?.token || !a?.expires_at || new Date(a.expires_at).getTime() <= Date.now()) return null;
  return a;
};

// token dashboard ในเครื่องนี้ ถ้าเป็น ME/admin ใช้ตั้งค่าได้เลย
export const loadDashboardStaff = () => {
  const token = localStorage.getItem("token") || localStorage.getItem("sessionToken");
  const role = String(localStorage.getItem("userRole") || "").toLowerCase();
  if (!token || !STAFF_ROLES.includes(role)) return null;
  return { token, role, name: localStorage.getItem("userName") || "" };
};

export const formatTime = (v) =>
  v
    ? new Date(v).toLocaleString("th-TH", {
        timeZone: "Asia/Bangkok",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "-";

// send_mode: "routing" = routing-check + routing-update (PASS/FAIL), "input" = input-update (ไม่มี PASS/FAIL)
export const EMPTY_STATION_FORM = {
  id: null, label: "", line: "", section_name: "", group_name: "", station: "",
  send_mode: "routing", barcode_prefix: "", barcode_length: 0,
};
export const isInputMode = (st) => st?.send_mode === "input";
