# Commit 34 — โครงหน้า Dev Console และเมนูสองภาษา

- วันที่อัปเดต: 8 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ Chrome — พร้อม review
- ประเภท: Frontend
- Parent Git hash: `b9ae4f93a2fc806e65687facca9a3c2528325d1a` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): scaffold bilingual frontend shell`

## เป้าหมาย

ทำเฉพาะ Commit 34 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ต่อจากโครง backend ของ Commit 30 ตั้ง frontend แยก มี base `/console`, ธีม Dark + Blue, หน้าเริ่มต้น Login และเมนู 8 หน้าใน 4 กลุ่ม อิง HTML ตัวอย่าง `docs/dev-console/reference/console-preview.html` และ design tokens แต่ไม่แสดงข้อมูลจำลองเหมือนเชื่อม API จริง

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `frontend/package.json`, `frontend/package-lock.json`, `frontend/vite.config.ts`, `frontend/tsconfig.json`, `frontend/index.html` | ตั้ง React 19.3.1, Vite 8.4.1, React Router 7.18.7 และ TypeScript 7.0.2 พร้อม lockfile แยก | รันพรีวิว Console ที่ `/console/` โดยไม่ต้องเปิด Backend |
| `frontend/src/main.tsx`, `frontend/src/app.tsx`, `frontend/src/navigation.ts` | เพิ่ม route หน้าทางเข้าและทั้ง 8 หน้า, deep links และ 404 ของ frontend | เปิดเมนูครบ มี draft JSON และ filter ให้ทดลองโดยไม่ส่งคำขอ |
| `frontend/src/console-shell.tsx`, `frontend/src/components.tsx`, `frontend/src/styles.css` | สร้าง Sidebar/rail/drawer, header, panel และสถานะกลาง ใช้ focus ring และ native dialog | ใช้เมนูบนมือถือและคีย์บอร์ดได้ |
| `frontend/src/i18n.ts`, `frontend/src/api-resource.ts`, `frontend/tests/foundation.test.ts` | เพิ่มคำแปลแบบตรวจ key ด้วย TypeScript; แยก Loading/Unavailable/Ready และยกเลิกผลจาก loader เก่า | เปลี่ยนภาษาโดยไม่ล้าง draft/filter; หน้าไม่อ้างว่ามีข้อมูลจริงเมื่อยังไม่เชื่อม |
| `frontend/README.md`, `docs/dev-console/commit-roadmap-th.md` | เพิ่มวิธีรันและบันทึกสถานะ | เปิดสาธิตและตรวจได้จากเครื่องตนเอง |

## ผลตรวจ

| คำสั่งหรือกรณี | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| Backend `npm run typecheck`, `npm test` ก่อนแก้ | typecheck ผ่าน; ผ่าน 1,290 ข้าม 2 (native opt-in) | Node 24, fixtures และ PGlite |
| Frontend `npm ci`, `npm run typecheck`, `npm run build`, `npm test` | ติดตั้งซ้ำและ build ผ่าน, tests 4/4 | Node 24; npm มีคำเตือน install script ของ optional `fsevents` แต่ไม่บล็อก build |
| Chrome smoke | ผ่านที่ความกว้าง 1440, 900 และ 390 CSS px | Vite บน loopback, Chrome ผ่าน Playwright |
| Backend `npm run test:docker` | ผ่าน 11/11 | Docker tooling tests ไม่ได้เปิด stack |

Chrome ตรวจหน้าแรกไม่แสดงเมนู, เปิดครบ 8 ลิงก์ใน Sidebar, สลับภาษาโดยคง JSON draft และ request filter, เปิด deep link ซ้ำหลัง reload และคงภาษา, เปิด drawer ด้วย Enter/ปิดด้วย Escape และคืน focus; เมื่อเลือกหน้าจะย้าย focus ไปที่หัวข้อ ตรวจแล้วไม่พบ page error, horizontal overflow ในหน้าที่ทดสอบบนมือถือ หรือคำขอ Search/Admin API จากพรีวิว

## การสาธิตให้อาจารย์

รันตาม [คู่มือ frontend](../../frontend/README.md) แล้วเปิด `/console/` → **Explore the console preview** → **Playground** พิมพ์ JSON แล้วกด TH → ไป **คำขอ** กรอก filter แล้วสลับกลับ EN → ย่อจอให้เห็น drawer ทำซ้ำได้โดยไม่ใช้ credentials หรือเซิร์ฟเวอร์

## งานค้างและชุดถัดไป

- หน้า Login เป็นพรีวิวเท่านั้น ยังไม่มี session gate, การรับ credentials หรือการเชื่อม feature API
- ยังไม่ deploy หรือทดสอบผ่าน Fastify/Compose และยังไม่ได้ตรวจครบทุก browser, screen reader หรือ zoom 200%
- งานถัดไปคือ Commit 35 (readiness/dependency recovery)
