import { useState, useEffect, useCallback } from "react";
import { API_URL, WO_PROGRESS_POLL_MS } from "./storage";

// ---------- Progress ของ WO (Output / Target) จาก WMS ----------
//  โหลดทันทีที่เลือก WO แล้วโหลดใหม่ทุก 30 วินาที
//  mesAuthRef / woRef = ref ตัวเดียวกับใน MesUpdate (ค่าล่าสุดของ operator / WO)
export default function useWoProgress({ canRead, woMo, readHeaders, handleOperator401, mesAuthRef, woRef }) {
  const [woProgress, setWoProgress] = useState(null); // { data, error, loading, at }

  const fetchWoProgress = useCallback(
    async (mo) => {
      if (!mo) return;
      setWoProgress((prev) => ({ ...(prev?.data?.mo === mo ? prev : {}), loading: true }));
      try {
        const res = await fetch(`${API_URL}/mes/wo-progress?mo=${encodeURIComponent(mo)}`, { headers: readHeaders() });
        if (mesAuthRef.current && (await handleOperator401(res))) return;
        const data = await res.json().catch(() => ({}));
        if (woRef.current?.mo !== mo) return; // เปลี่ยน WO ไปแล้วระหว่างโหลด
        if (data.success) setWoProgress({ data: data.data, error: null, loading: false, at: new Date().toISOString() });
        else setWoProgress((prev) => ({ ...prev, error: data.message || `โหลด Progress ไม่ได้ (HTTP ${res.status})`, loading: false }));
      } catch (err) {
        setWoProgress((prev) => ({ ...prev, error: `โหลด Progress ไม่ได้: ${err.message}`, loading: false }));
      }
    },
    [readHeaders, handleOperator401, mesAuthRef, woRef]
  );

  useEffect(() => {
    if (!canRead || !woMo) return;
    fetchWoProgress(woMo);
    const timer = setInterval(() => fetchWoProgress(woMo), WO_PROGRESS_POLL_MS);
    return () => clearInterval(timer);
  }, [canRead, woMo, fetchWoProgress]);

  return { woProgress, setWoProgress, fetchWoProgress };
}
