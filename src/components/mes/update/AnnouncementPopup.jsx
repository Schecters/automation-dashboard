import { formatTime } from "./storage";

// popup ประกาศจากหน้า Home (ข้อมูล / การกดรับทราบอยู่ใน useAnnouncements)
export default function AnnouncementPopup({ announcement: a, queue, left, onAck, isDarkMode = false }) {
  if (!a) return null;
  const urgent = a.level === "urgent";
  return (
    <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4">
      <div className={`w-full max-w-xl rounded-3xl border-4 p-6 space-y-4 shadow-2xl ${urgent ? "border-rose-500" : "border-blue-500"} ${
        isDarkMode ? "bg-[#1E293B]" : "bg-white"}`}>
        <div className={`flex items-center gap-2 text-xl font-black ${urgent ? "text-rose-500" : "text-blue-500"}`}>
          {urgent ? "🚨 ประกาศด่วน" : "📢 ประกาศ"}
          {queue > 1 && <span className="text-xs font-bold text-gray-400">(อีก {queue - 1} ประกาศ)</span>}
        </div>
        <div className={`text-2xl font-bold whitespace-pre-wrap break-words ${isDarkMode ? "text-white" : "text-gray-900"}`}>{a.text}</div>
        <div className="text-xs text-gray-400">
          จาก {a.by?.name || a.by?.employee_id || "-"} · {formatTime(a.at)}
          {left !== null && <span className="font-bold"> · ปิดเองใน {left} วินาที</span>}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {a.reload && (
            <button type="button" className="px-6 py-3 rounded-xl text-base font-black bg-amber-500 hover:bg-amber-600 text-white"
              onClick={() => onAck(a.id, { reload: true })}>
              ↻ รีเฟรชหน้าจอตอนนี้
            </button>
          )}
          <button type="button" className={`px-6 py-3 rounded-xl text-base font-black text-white ${urgent ? "bg-rose-600 hover:bg-rose-700" : "bg-blue-600 hover:bg-blue-700"}`}
            onClick={() => onAck(a.id)}>
            รับทราบ
          </button>
        </div>
      </div>
    </div>
  );
}
