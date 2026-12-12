# Commit 35 — แยก readiness และรองรับการกู้คืน dependency

- วันที่อัปเดต: 8 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL ทดสอบ — พร้อม review
- ประเภท: Backend
- Parent Git hash: `b5799020f4cc011fc7a3173cba9d93f33c34d281` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): report readiness and recover dependencies`

## เป้าหมาย

ทำเฉพาะ Commit 35 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ต่อจาก deadline, ฐานแยก และ session ใน Commit 31–33 ให้ผู้ดูแลที่ยืนยันตัวตนแล้วตรวจสถานะระบบได้แม้โมเดลล่ม โดยคง `/health` เป็น liveness และไม่ยอมใช้ฐานที่ identity ไม่ตรง

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `src/app.ts`, `src/runtime/dependency-readiness.ts`, `src/http/console-auth.routes.ts` | เพิ่ม `/ready` และ `/admin/api/v1/readiness`; ตรวจแบบ on-demand รวมการตรวจซ้ำและระบุเวลา | ตรวจความพร้อม keyword ได้แยกจาก liveness; ผู้ดูแลเห็นสถานะฐานและโมเดลโดยไม่เปิดเผยค่าตั้ง |
| `src/runtime/search-runtime.ts`, `src/database/postgres.ts`, `src/database/catalog-transaction.ts`, `src/repositories/postgres-catalog.repository.ts` | ตรวจ identity ของฐาน catalog ใน transaction ก่อนใช้ข้อมูล ภายใต้ deadline เดิม; ใช้ probe แยกสำหรับ schema และโมเดล | ปฏิเสธฐานผิดและทิ้ง connection ที่ยืนยันไม่ได้; โมเดลล่มไม่ปิด keyword |
| `src/database/console-postgres.ts`, `src/repositories/console-auth.repository.ts` | ตรวจ identity ของ Console ก่อนใช้ connection สำหรับ auth รวมถึงหลังเชื่อมต่อใหม่ | ฐาน Console ล่มแล้ว login/session ตอบ `503` และกลับมาตรวจได้เมื่อฐานพร้อม |
| `compose.yaml`, `deploy/docker-start.mjs`, `src/scripts/start-server-release.ts` | ถอดการรอ embedding/DB จาก startup ของ release แต่ยังตรวจ config และคง `server:check` เป็นคำสั่งตรวจแยก | API เริ่มรับ HTTP ได้โดยไม่รอโมเดล; Compose healthcheck เดิมยังตรวจ `/health` |
| `tests/readiness.test.ts`, `tests/console-database-native.test.ts`, `docs/readiness.md` | เพิ่ม regression และสัญญาสถานะพร้อมวิธีสาธิต | ตรวจกรณีขัดข้อง/กลับมาทำงานได้โดยไม่เปิด production |

## ผลตรวจ

| คำสั่งหรือกรณี | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| `npm run typecheck`, `npm test` ก่อนแก้ | typecheck ผ่าน; ผ่าน 1,290 ข้าม 2 | Node 24, fixture และ PGlite |
| `npm run typecheck`, `npm run build`, `npm test` หลังแก้ | typecheck/build ผ่าน; ผ่าน 1,293 ข้าม 2 (native opt-in) | Node 24, fixture และ PGlite |
| ชุด native Console และ deadline | ผ่าน 15/15 (Console 10, deadline 5) | PostgreSQL แยกในเครื่อง ไม่ใช้ฐานจริง |
| `npm run test:docker` | ผ่าน 11/11 | Docker tooling tests; เครื่องนี้ไม่มี Docker CLI |

ชุด fixture ยืนยันว่า Console ตรวจสถานะโมเดลที่ล่มตั้งแต่แรกและล่มระหว่างรันได้พร้อม recover โดยต้องมี session ที่ใช้ได้ ชุด native ใช้ ACL และ lifecycle ของ PostgreSQL จริงจำลองการปิดทางเข้า DB ก่อนและระหว่างรัน รวมถึง role ผิดหลัง pool ถูกใช้งาน ผลคือฐานผิดถูกปฏิเสธและ `/ready` ฟื้นหลังคืนการเชื่อมต่อโดยไม่ restart

## การสาธิตให้อาจารย์

จาก `Search-System/`:

```bash
node --import tsx --test tests/readiness.test.ts
CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts
```

ชี้ให้ดูผล `/health` `200` คู่กับ `/ready` `503` ตอนฐานไม่พร้อม การฟื้นของ `/ready` หลังคืนสิทธิ์ และผลสถานะโมเดลใน Console เมื่อใช้ session เทียบกับ Bearer token ดูรายละเอียดที่ [คู่มือ readiness](../readiness.md)

## งานค้างและชุดถัดไป

- ยังไม่ได้เปิด Docker stack, ทดสอบกับโมเดลจริง หรือวัดต้นทุน identity check บนเส้นทาง production เซิร์ฟเวอร์จริงยังปิดไว้ได้
- หน้าจอยังไม่เชื่อม readiness; Commit 36 ทำ session gate และ Commit 39 เชื่อม Overview กับสถานะจริง
- งานถัดไปคือ Commit 36: เชื่อมหน้า Login และ session gate
