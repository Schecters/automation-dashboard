// ==========================================
// 📊 สรุปข้อมูลโปรเจกต์จาก Database (ใช้ทำรายงาน) — อ่านอย่างเดียว ไม่แก้ข้อมูล
//  ใช้ (บน server): node tools/project-stats.mjs
//  แสดง: จำนวนผู้ใช้แยก role, ชื่อ / รุ่น / ขนาด Database, ขนาดแต่ละ schema, ตารางที่ใหญ่ที่สุด
//  ไม่แสดงข้อมูลส่วนตัว (ชื่อ / รหัสผ่าน / token) — แค่จำนวน
// ==========================================
import { pool } from '../src/api/lib/db.js';

const q = async (sql) => (await pool.query(sql)).rows;

try {
  const [db] = await q(`SELECT current_database() AS name, pg_size_pretty(pg_database_size(current_database())) AS size,
                               pg_database_size(current_database())::bigint AS bytes, split_part(version(), ',', 1) AS version`);
  const users = await q(`SELECT COALESCE(NULLIF(LOWER(TRIM(role)), ''), '(ไม่มี role)') AS role, COUNT(*)::int AS n
                         FROM auth.users GROUP BY 1 ORDER BY 2 DESC`);
  const total = users.reduce((s, u) => s + u.n, 0);
  const active = await q(`SELECT COUNT(*)::int AS n FROM auth.users WHERE current_session_token IS NOT NULL`).catch(() => [{ n: null }]);
  const schemas = await q(`SELECT schemaname AS schema, COUNT(*)::int AS tables,
                                  pg_size_pretty(SUM(pg_total_relation_size(relid))::bigint) AS size
                           FROM pg_stat_user_tables GROUP BY 1 ORDER BY SUM(pg_total_relation_size(relid)) DESC`);
  const tables = await q(`SELECT schemaname || '.' || relname AS table, n_live_tup::bigint AS rows,
                                 pg_size_pretty(pg_total_relation_size(relid)) AS size
                          FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 15`);

  console.log('===== Database =====');
  console.log(`ชื่อ: ${db.name} · ${db.version} · ขนาดรวม ${db.size} (${db.bytes} bytes)`);
  console.log('\n===== ผู้ใช้ (auth.users) =====');
  console.log(`ทั้งหมด ${total} บัญชี${active[0].n != null ? ` · login ค้างอยู่ตอนนี้ ${active[0].n}` : ''}`);
  console.table(users);
  console.log('===== ขนาดแต่ละ schema =====');
  console.table(schemas);
  console.log('===== 15 ตารางที่ใหญ่ที่สุด =====');
  console.table(tables);
} catch (err) {
  console.error('อ่านข้อมูลไม่ได้:', err.message);
} finally {
  await pool.end();
}
