// ค่าตั้งของเครื่อง /MES 1 เครื่อง — ใช้ร่วมกันทั้งหน้าเว็บ (MesUpdate, MesTerminalsContent) และ API (lib/mesTerminals.js)
// normalizeConfig ต้อง idempotent (normalize ซ้ำได้ค่าเดิม) เพราะใช้ JSON ของผลลัพธ์เทียบว่าค่าเปลี่ยนไหม
//  { terminal, scanner, stations, qualStations, sendOptions, wo }
//  - scanner: null = ไม่ต่อเครื่องสแกน / { mode: "tcp" | "modbus" | "serial", ... } (ช่องเดียวกับ mesModbus ในเบราว์เซอร์)
//  - stations: เรียงบนลงล่าง = ลำดับที่ส่ง

export const MAX_DELAY_SEC = 60;
export const MAX_STATIONS = 30;
export const MAX_QUAL_STATIONS = 20;
export const DEFAULT_SEND_OPTIONS = { delay_sec: 0, continue_on_error: true };

const str = (v, max) => String(v ?? "").trim().slice(0, max);
const num = (v, def, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const int = (v, def, min, max) => Math.round(num(v, def, min, max));
const pick = (v, allowed, def) => (allowed.includes(v) ? v : def);

export const normalizeSendOptions = (v) => ({
  delay_sec: Math.round(num(v?.delay_sec, DEFAULT_SEND_OPTIONS.delay_sec, 0, MAX_DELAY_SEC) * 10) / 10,
  continue_on_error: typeof v?.continue_on_error === "boolean" ? v.continue_on_error : DEFAULT_SEND_OPTIONS.continue_on_error,
});

export const normalizeScanner = (s) => {
  if (!s || typeof s !== "object" || Array.isArray(s)) return null;
  const usbId = (v) => (v === null || v === undefined || v === "" ? null : int(v, null, 0, 65535));
  return {
    mode: pick(s.mode, ["tcp", "modbus", "serial"], "modbus"), // รุ่นแรกไม่มี mode = modbus
    modbus_host: str(s.modbus_host, 100),
    tcp_port: int(s.tcp_port, 9004, 1, 65535),
    modbus_port: int(s.modbus_port, 502, 1, 65535),
    unit_id: int(s.unit_id, 1, 0, 255),
    register_type: pick(s.register_type, ["holding", "input"], "holding"),
    start_address: int(s.start_address, 0, 0, 65535),
    word_count: int(s.word_count, 20, 1, 125),
    byte_order: pick(s.byte_order, ["BE", "LE"], "BE"),
    clear_after_read: s.clear_after_read !== false,
    baud_rate: int(s.baud_rate, 9600, 300, 4000000),
    data_bits: pick(Number(s.data_bits), [7, 8], 8),
    parity: pick(s.parity, ["none", "even", "odd"], "none"),
    stop_bits: pick(Number(s.stop_bits), [1, 2], 1),
    terminator: pick(s.terminator, ["auto", "CR", "LF", "CRLF"], "auto"),
    usb_vendor_id: usbId(s.usb_vendor_id),
    usb_product_id: usbId(s.usb_product_id),
    port_label: str(s.port_label, 80),
  };
};

export const newStationId = () => `st_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

// id ว่าง (ข้อมูลรุ่นเก่า) → id คงที่จากลำดับ + Line / Station (ห้ามสุ่ม: normalize ต้องได้ค่าเดิมทุกครั้ง ไม่งั้นค่าตั้ง "เปลี่ยน" ตลอด)
const fallbackStationId = (s, index) =>
  `st_${index}_${`${s?.line ?? ""}_${s?.station ?? ""}`.replace(/[^\w-]/g, "").slice(0, 40)}`;

export const normalizeStation = (s, index = 0) => ({
  id: str(s?.id, 60) || fallbackStationId(s, index),
  label: str(s?.label, 100),
  line: str(s?.line, 100),
  section_name: str(s?.section_name, 100),
  group_name: str(s?.group_name, 100),
  station: str(s?.station, 100),
  send_mode: s?.send_mode === "input" ? "input" : "routing",
  barcode_prefix: str(s?.barcode_prefix, 50),
  barcode_length: int(s?.barcode_length, 0, 0, 500),
});

const normalizeStations = (raw) => {
  const seen = new Set();
  const list = [];
  for (const [index, item] of (Array.isArray(raw) ? raw : []).entries()) {
    if (!item || typeof item !== "object") continue;
    const st = normalizeStation(item, index);
    if (!st.line || !st.station || seen.has(st.id)) continue;
    seen.add(st.id);
    list.push(st);
    if (list.length >= MAX_STATIONS) break;
  }
  return list;
};

export const qualKey = (q) => `${q.line}|${q.station}`;

const normalizeQual = (raw) => {
  const seen = new Set();
  const list = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const q = { line: str(item?.line, 100), station: str(item?.station, 100) };
    if (!q.line || !q.station || seen.has(qualKey(q))) continue;
    seen.add(qualKey(q));
    list.push(q);
    if (list.length >= MAX_QUAL_STATIONS) break;
  }
  return list;
};

// WO ที่เลือก (ใช้กับทุก station) — null = ยังไม่เลือก / ค่าเดียวกับ mesWo ในเบราว์เซอร์
export const normalizeWo = (w) => {
  const mo = str(w?.mo, 50);
  return mo ? { line: str(w?.line, 100), mo, model: str(w?.model, 100) } : null;
};

export const normalizeConfig = (c) => ({
  terminal: str(c?.terminal, 100),
  scanner: normalizeScanner(c?.scanner),
  stations: normalizeStations(c?.stations),
  qualStations: normalizeQual(c?.qualStations),
  sendOptions: normalizeSendOptions(c?.sendOptions),
  wo: normalizeWo(c?.wo),
});

export const configJson = (c) => JSON.stringify(normalizeConfig(c));

// ที่อยู่เครื่องสแกนแบบอ่านง่าย
export const scannerSummary = (s) => {
  if (!s) return "";
  if (s.mode === "serial") return `COM ${s.port_label || (s.usb_vendor_id != null ? "USB" : "(ยังไม่เลือก port)")} @${s.baud_rate || 9600}`;
  if (s.mode === "tcp") return `TCP ${s.modbus_host}:${s.tcp_port}`;
  return `Modbus ${s.modbus_host}:${s.modbus_port}`;
};

// station ที่ค่าเปลี่ยน / ถูกลบ (ใช้ตอนรับค่าใหม่จากหน้า Home → Unlock เฉพาะ station เหล่านั้น)
export const changedStationIds = (oldCfg, newCfg) => {
  const next = new Map(newCfg.stations.map((s) => [s.id, JSON.stringify(s)]));
  return oldCfg.stations.filter((s) => next.get(s.id) !== JSON.stringify(s)).map((s) => s.id);
};
