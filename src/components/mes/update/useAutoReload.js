import { useEffect, useRef } from "react";
import { socket } from "../../../socket";

// ---------- เว็บรุ่นใหม่ (server กด Restart หน้าเว็บ = build ใหม่) → รีเฟรชเอง ----------
//  เทียบ /version.json กับรหัส build ที่ฝังในหน้านี้ ทุก 20 วิ + ตอน socket ต่อใหม่ / กลับมาที่แท็บ
//  รอให้ว่างก่อน: ไม่ได้ส่งงานอยู่ (sendingRef), ไม่ได้เปิด popup งานเสีย / หน้าตั้งค่า (busy) — กันค่าที่กรอกค้างหาย
//  Lock / operator / WO เก็บใน localStorage อยู่แล้ว รีเฟรชแล้วทำงานต่อได้ทันที
//  sendingRef = ref ตัวเดียวกับที่ MesUpdate ใช้กันส่งซ้อน (ห้ามสร้างใหม่)
export default function useAutoReload(sendingRef, busy) {
  const uiBusyRef = useRef(false);
  useEffect(() => {
    uiBusyRef.current = busy;
  }, [busy]);
  useEffect(() => {
    const mine = import.meta.env.VITE_BUILD_ID;
    if (import.meta.env.DEV || !mine) return undefined;
    let newBuild = false;
    let retry = null;
    let stopped = false;
    const check = async () => {
      if (stopped) return;
      if (!newBuild) {
        try {
          const res = await fetch(`/version.json?t=${Date.now()}`, { cache: "no-store" });
          if (!res.ok) return; // หน้าเว็บกำลังสลับ build (~2 วิ) — รอบหน้าค่อยดู
          const build = (await res.json())?.build;
          if (build && build !== mine) newBuild = true;
        } catch {
          return;
        }
      }
      if (!newBuild || stopped) return;
      if (sendingRef.current || uiBusyRef.current) {
        clearTimeout(retry);
        retry = setTimeout(check, 2000);
        return;
      }
      window.location.reload();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    const timer = setInterval(check, 20000);
    socket.on("connect", check);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      clearTimeout(retry);
      socket.off("connect", check);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sendingRef]); // ref object ไม่เปลี่ยน = รันครั้งเดียวเหมือนเดิม
}
