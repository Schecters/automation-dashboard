import { useState, useEffect, useCallback } from "react";
import { deviceId } from "../../../socket";
import { API_URL, MES_ACKED_KEY, loadJson, saveJson } from "./storage";

// ---------- ประกาศจากหน้า Home (popup จนกว่าจะกดรับทราบ) ----------
//  รายการประกาศมาจากการซิงก์ค่าตั้ง (setAnnouncements ส่งให้ useConfigSync / MesUpdate)
//  auto = ปิดเองเมื่อครบเวลา (durationSec) — ไม่แย่ง focus ช่องสแกน scanner แบบคีย์บอร์ดจึงสแกนต่อได้ระหว่าง popup
export default function useAnnouncements() {
  const [announcements, setAnnouncements] = useState([]); // ประกาศที่ server บอกว่าเครื่องนี้ยังไม่รับทราบ
  const [ackedAnnouncements, setAckedAnnouncements] = useState(() => loadJson(MES_ACKED_KEY, []));

  const ackAnnouncement = useCallback((id, { reload = false, auto = false } = {}) => {
    setAckedAnnouncements((prev) => {
      const next = [...prev.filter((x) => x !== id), id].slice(-100);
      saveJson(MES_ACKED_KEY, next);
      return next;
    });
    fetch(`${API_URL}/mes/announcements/${encodeURIComponent(id)}/ack`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId, auto }),
      keepalive: true,
    })
      .catch(() => {})
      .finally(() => {
        if (reload) window.location.reload();
      });
  }, []);
  const currentAnnouncement = announcements.find((a) => !ackedAnnouncements.includes(a.id));
  const announcementQueue = announcements.filter((a) => !ackedAnnouncements.includes(a.id)).length;
  const annId = currentAnnouncement?.id;
  const annDuration = Number(currentAnnouncement?.durationSec) || 0;
  const [annLeft, setAnnLeft] = useState({ id: null, left: 0 });
  useEffect(() => {
    if (!annId || annDuration <= 0) return;
    const start = Date.now();
    const iv = setInterval(() => setAnnLeft({ id: annId, left: Math.max(0, annDuration - Math.floor((Date.now() - start) / 1000)) }), 1000);
    const to = setTimeout(() => ackAnnouncement(annId, { auto: true }), annDuration * 1000);
    return () => {
      clearInterval(iv);
      clearTimeout(to);
    };
  }, [annId, annDuration, ackAnnouncement]);

  // วินาทีที่เหลือก่อนปิดเอง (null = ไม่ปิดเอง)
  const left = currentAnnouncement && annDuration > 0 ? (annLeft.id === currentAnnouncement.id ? annLeft.left : annDuration) : null;
  return { setAnnouncements, currentAnnouncement, announcementQueue, left, ackAnnouncement };
}
