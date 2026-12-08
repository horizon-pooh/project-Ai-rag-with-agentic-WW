# Search-System Dev Console (Commit 34)

โครงหน้า Dev Console แบบ React + TypeScript + Vite แยก `package.json` และ lockfile จาก Backend ใช้ Node.js 24

```bash
cd Search-System/frontend
npm ci
npm run dev
```

เปิด `http://localhost:5173/console/` (หรือพอร์ตที่ Vite แจ้ง) เพื่อดูหน้าทางเข้า แล้วกด **Explore the console preview** ไม่ต้องเปิด Search API, PostgreSQL หรือเซิร์ฟเวอร์จริง

## เมนูและเส้นทาง

| กลุ่ม | หน้าและ path ภายใต้ `/console` |
|---|---|
| Monitor | Overview & System Health (`/overview`), System Logs (`/logs`) |
| Search | Playground (`/playground`), Requests (`/requests`) |
| Data | Products & Categories (`/catalog`), Transformation (`/transformation`), Aliases (`/aliases`) |
| System | Configuration (`/configuration`) |

`/login` เป็นหน้าทางเข้า **พรีวิว** ไม่มีฟอร์มรับ credentials หรือการยืนยันตัวตน Deep link เปิดได้บน Vite และไม่แสดงข้อมูลจริง การต่อ session gate และ auth client เป็นงานของ Commit 36 ส่วนการเสิร์ฟ SPA ผ่าน Fastify ใน production เป็นงานของ Commit 61

- สลับ EN/TH ได้จากแถบบนหรือหน้าทางเข้า ภาษาจะคงอยู่หลัง reload
- Draft JSON และ draft filter คงอยู่ในหน่วยความจำขณะสลับภาษา/เปลี่ยนหน้า ไม่ถูกส่งหรือบันทึกหลัง reload
- ขนาด ≥1200px ใช้ Sidebar เต็ม; 768–1199px ใช้ rail พร้อมปุ่มเปิดเมนู; ต่ำกว่า 768px ใช้ drawer และคอลัมน์เดียว ปิด drawer ด้วย Escape ได้
- หน้าที่ไม่มี API adapter แสดง **Unavailable** ไม่แสดงข้อมูลจำลองเหมือนข้อมูลจริง `api-resource.ts` แยก Loading สำหรับ loader ที่กำลังทำงานและคืน Unavailable เมื่อเรียกไม่สำเร็จ

## ตรวจและสาธิต

```bash
npm run typecheck
npm test
npm run build
```

ลองเปิด Overview → Playground กรอก JSON แล้วสลับภาษา จากนั้นเปิด Requests กรอก filter แล้วสลับภาษาอีกครั้ง ย่อจอเหลือ 390px เปิดเมนูด้วย Enter แล้วกด Escape หรือเลือกหน้าใหม่ `dist/` คือไฟล์สำหรับ deploy ภายหลัง ไม่ต้อง commit
