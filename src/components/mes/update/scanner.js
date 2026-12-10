import { serialPortLabel } from "../serialScanner";

// 📷 การเชื่อมต่อเครื่องสแกนของหน้า /MES + เรียก MES Bridge (ใช้ใน MesUpdate และหน้าตั้งค่า)
// การเชื่อมต่อเครื่องสแกน: mode "tcp" = Keyence ส่งผลอ่านมาทาง TCP data port, "modbus" = อ่าน register
// (ค่าที่บันทึกไว้รุ่นก่อนไม่มี mode = modbus)
// mode "serial" = Scanner ต่อ COM port อ่านด้วย Web Serial ของเบราว์เซอร์ (ไม่ผ่าน Bridge, serialScanner.js)
export const scannerMode = (cfg) => cfg?.mode || "modbus";
export const isSerialMode = (cfg) => scannerMode(cfg) === "serial";
export const scannerReady = (cfg) => (isSerialMode(cfg) ? cfg?.usb_vendor_id != null || Boolean(cfg?.port_label) : Boolean(cfg?.modbus_host));
export const scannerAddrOf = (cfg) =>
  !cfg ? ""
    : isSerialMode(cfg) ? `COM ${serialPortLabel(cfg)} @${cfg.baud_rate || 9600}`
      : scannerMode(cfg) === "tcp" ? `TCP ${cfg.modbus_host}:${cfg.tcp_port}`
        : `Modbus ${cfg.modbus_host}:${cfg.modbus_port}`;
// เครื่องสแกนต่อกับ PC หน้าไลน์ (network แยก) -> PC เครื่องนี้ต่อเอง ผ่านโปรแกรม MES Bridge
// (tools/mes-bridge/start-mes-bridge.bat) เพราะเบราว์เซอร์ต่อ TCP / Modbus เองไม่ได้
export const BRIDGE_URL = "http://127.0.0.1:18080";
const BRIDGE_MISSING = "ไม่พบโปรแกรม MES Bridge บนเครื่องนี้ — เปิด start-mes-bridge.bat ก่อน";

export const bridgeRead = async (path, body) => {
  let res;
  try {
    res = await fetch(`${BRIDGE_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(BRIDGE_MISSING);
  }
  const data = await res.json().catch(() => ({}));
  if (!data.success) throw new Error(data.message || `MES Bridge ตอบ HTTP ${res.status}`);
  return data;
};

// ปิด connection เครื่องสแกนที่ Bridge ทันที (Keyence รับ client ได้จำกัด ถ้าไม่ปิดเครื่องอื่นต่อไม่ได้)
// ใช้ keepalive ให้ส่งได้แม้กำลังปิดหน้า — ไม่สำเร็จก็ไม่เป็นไร Bridge ปิดเองเมื่อไม่มีใครใช้
export const bridgeDisconnect = (cfg) => {
  if (isSerialMode(cfg)) return; // COM port เบราว์เซอร์เปิดเอง ไม่เกี่ยวกับ Bridge
  const port = scannerMode(cfg) === "tcp" ? Number(cfg?.tcp_port) : Number(cfg?.modbus_port ?? 502);
  const body = JSON.stringify(cfg?.modbus_host ? { host: cfg.modbus_host, port } : {});
  try {
    fetch(`${BRIDGE_URL}/disconnect`, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true })
      .catch(() => {});
  } catch {
    // Bridge ไม่ได้เปิดอยู่
  }
};

export const SOURCE_LABEL = { TCP: "จาก Keyence (TCP)", Modbus: "จาก Modbus", COM: "จาก Scanner (COM)", Scanner: "จาก Scanner" };

export const EMPTY_MODBUS_FORM = {
  mode: "tcp",
  tcp_port: 9004,
  modbus_host: "",
  modbus_port: 502,
  unit_id: 1,
  register_type: "holding",
  start_address: 0,
  word_count: 20,
  byte_order: "BE",
  clear_after_read: true,
  // Scanner COM port (mode "serial")
  baud_rate: 9600,
  data_bits: 8,
  parity: "none",
  stop_bits: 1,
  terminator: "auto",
  usb_vendor_id: null,
  usb_product_id: null,
  port_label: "",
};
