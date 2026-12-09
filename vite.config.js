/* global process */
import { readFileSync, existsSync } from 'fs';
import { execFileSync } from 'child_process';
import { X509Certificate } from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import tailwindcss from '@tailwindcss/vite';

// Proxy ไป backend แต่ละส่วน ตาม services.json (ใช้ร่วมกันทั้งโหมด dev และ preview)
//  - เรียงตาม services.json: เฉพาะเจาะจงก่อน (เช่น /api/mes → MES 5004) ที่เหลือ /api → data 5000
//  - API_MODE=single (รัน node src/api/server.js ตัวเดียว) → ทุกอย่างไป 5000 แบบเดิม
const servicesConfig = JSON.parse(readFileSync(new URL('./services.json', import.meta.url), 'utf8'));
const singleMode = process.env.API_MODE === 'single';
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const apiProxy = {};
for (const svc of servicesConfig.services) {
  const target = `http://127.0.0.1:${singleMode ? 5000 : svc.port}`;
  for (const prefix of svc.prefixes) {
    // ตรงทั้งท่อน: /api/mes ตรง /api/mes/logs แต่ไม่ตรง /api/messages
    apiProxy[`^${escapeRegex(prefix)}(?=/|\\?|$)`] = {
      target,
      changeOrigin: true,
      secure: false,
      xfwd: true,
      ws: svc.id === 'realtime',
    };
  }
}

// 🔐 HTTPS: ใช้ certificate ของ server เอง (อายุ 10 ปี) ถ้ามีไฟล์ — fingerprint คงที่
//  คอมเทส Chroma (C# Station App) pin SHA-256 ของ cert นี้ไว้ตอนส่ง log ขึ้น server → cert เปลี่ยน = คอมเทสส่งไม่ได้
//  basicSsl สร้าง cert ใหม่ทุก 30 วัน จึงใช้เป็นตัวสำรองเท่านั้น (ยังไม่ได้สร้างไฟล์ / เครื่อง dev)
//  ตำแหน่งไฟล์: HTTPS_KEY_FILE / HTTPS_CERT_FILE ใน .env หรือค่าเริ่มต้น <โฟลเดอร์แม่ของโปรเจกต์>\certs\dashboard.key|crt (นอก repo)
//  ยังไม่มีไฟล์ (ที่ตำแหน่งเริ่มต้น) → สร้างให้อัตโนมัติตอนเปิดหน้าเว็บครั้งแรก (tools/make-https-cert.cjs) — มีแล้วไม่สร้างทับ
//  SHA-256 ของ cert ดูได้ที่หน้า Chroma Tester (ตอนลงทะเบียนเครื่อง) หรือ log ของหน้าเว็บใน launcher
const projectRoot = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(projectRoot, '.env'), quiet: true });
const certDir = path.resolve(projectRoot, '..', 'certs');
const keyFile = process.env.HTTPS_KEY_FILE || path.join(certDir, 'dashboard.key');
const certFile = process.env.HTTPS_CERT_FILE || path.join(certDir, 'dashboard.crt');
const useDefaultPaths = !process.env.HTTPS_KEY_FILE && !process.env.HTTPS_CERT_FILE;
if (useDefaultPaths && !(existsSync(keyFile) && existsSync(certFile))) {
  try {
    execFileSync(process.execPath, [path.join(projectRoot, 'tools', 'make-https-cert.cjs'), '--out', certDir], { stdio: 'inherit' });
  } catch (err) {
    console.warn(`⚠️ สร้าง certificate อัตโนมัติไม่ได้ (${err.message}) — ใช้ cert ชั่วคราวของ basicSsl แทน`);
  }
}
const ownCert = existsSync(keyFile) && existsSync(certFile)
  ? { key: readFileSync(keyFile), cert: readFileSync(certFile) }
  : null;
if (ownCert) {
  const fp = new X509Certificate(ownCert.cert).fingerprint256.replace(/:/g, '');
  console.log(`🔐 HTTPS certificate: ${certFile}\n   SHA-256 (ใส่ที่คอมเทส Chroma ช่อง "Server cert SHA-256"): ${fp}`);
}
const httpsOption = ownCert || true;

// 🧪 npm run dev:chroma (vite --mode chroma): หน้า Chroma Tester แบบไม่ต้อง login / ไม่ใช้ Database (เครื่อง dev เท่านั้น)
//  /api/chroma และ /socket.io ไปที่ tools/chroma-mock/dev-api.mjs (port 5016) แทน service จริง
//  หน้า ChromaPage ข้ามการเช็ค login เฉพาะ import.meta.env.DEV && MODE === "chroma" (vite build ไม่มีโค้ดส่วนนี้)
const chromaDevProxy = {
  '^/api/chroma(?=/|\\?|$)': { target: 'http://127.0.0.1:5016', changeOrigin: true, secure: false },
  '^/socket\\.io(?=/|\\?|$)': { target: 'http://127.0.0.1:5016', changeOrigin: true, secure: false, ws: true },
};

// 🔄 รหัส build: ทุกครั้งที่ build ใหม่ (launcher กด Restart หน้าเว็บ) ได้รหัสใหม่ → เขียน dist/version.json
//  หน้า /MES เทียบกับรหัสที่ฝังในตัวเอง ไม่ตรง = มีเว็บรุ่นใหม่ → รีเฟรชเอง (ตอนไม่ได้ส่งงานอยู่)
const BUILD_ID = Date.now().toString(36);
const buildIdPlugin = {
  name: 'build-id',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID }) });
  },
};

export default defineConfig(({ mode }) => ({
  define: {
    'import.meta.env.VITE_BUILD_ID': JSON.stringify(BUILD_ID),
  },
  plugins: [
    buildIdPlugin,
    react(),
    ...(ownCert ? [] : [basicSsl()]),
    tailwindcss(),
  ],
  build: {
    // 🛡️ ไม่สร้าง source map -> เปิด DevTools แล้วไม่เห็นซอร์สโค้ดต้นฉบับ
    sourcemap: false,
  },
  // โหมดพัฒนา (npm run dev) - ใช้ตอนแก้โค้ดบนเครื่อง dev
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    https: httpsOption,
    watch: {
      ignored: ['**/node_modules/**', '**/.git/**'],
    },
    hmr: {
      protocol: 'wss',
    },
    // molist ต้องมาก่อน /api/mes (proxy จับตามลำดับ key) — หน้า Thermistor ดึง MO ของ Line จาก dev-api
    proxy: mode === 'chroma'
      ? { '^/api/mes/molist(?=/|\\?|$)': { target: 'http://127.0.0.1:5016', changeOrigin: true, secure: false }, ...apiProxy, ...chromaDevProxy }
      : apiProxy,
  },
  // โหมดใช้งานจริง (npm run build แล้ว npm run preview) - URL เดิม https://<ip>:5173
  preview: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    https: httpsOption,
    proxy: apiProxy,
  },
}));
