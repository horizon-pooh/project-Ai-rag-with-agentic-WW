# Console Monitoring API v1

เส้นทางทั้งหมดอยู่ใต้ `/admin/api/v1` และต้องใช้ [Console session cookie](console-auth.md) ที่ยังใช้งานได้ คำตอบ JSON มี `version`, `request_id` และ `status` โดย `request_id` ตรงกับ `X-Request-ID` ของคำขออ่าน API ส่วน `item.request_id` คือ ID ของคำขอ Search ต้นทาง

| GET | ข้อมูลที่คืน |
|---|---|
| `/status` | `status: "ok"`, `readiness` (สถานะรวมและสถานะราย dependency เหมือน `/readiness`) และ `stream` (`status`: `available`, `busy` หรือ `disabled`; `scope: "process"`; `replay_limit: 200`) |
| `/metrics?minutes=60` | `window`, `totals`, `by_route`, `by_status_class`, `latency` และ `series` จากข้อมูลที่บันทึกสำเร็จ |
| `/logs` | `items` เรียงจากล่าสุด และ `next_cursor` สำหรับหน้าถัดไป หรือ `null` เมื่อหมด |
| `/logs/:request_id` | `item` ที่เก็บไว้สำหรับ Request ID นั้น |
| `/logs/:request_id/trace` | [Pipeline/Ranking trace](console-search-trace.md) และสถานะ capture ของคำขอนั้น |
| `/events` | SSE สำหรับรายการ telemetry ของ Search ที่เพิ่งบันทึกสำเร็จในโปรเซสนี้ |

`available` หมายถึง endpoint SSE รับ connection เพิ่มได้ สถานะนี้แยกจาก readiness ของ dependency และสถานะ connected/reconnecting ที่ browser ตรวจเอง `/health`, `/ready` และ `/admin/api/v1/readiness` ยังคงใช้สัญญาเดิม

### Metrics

`minutes` รองรับจำนวนเต็ม `1–1440` ค่าเริ่มต้น 60 นาที `window.from` คือจุดเริ่มต้นของ bucket นาทีแรก ส่วน `window.to` คือเวลาที่อ่าน snapshot จากฐาน (นาทีปัจจุบันจึงอาจยังไม่เต็ม) เวลาเป็น UTC

- `totals.requests` และ `totals.semantic_requests` นับคำขอที่บันทึกสำเร็จ โดยตัวหลังนับผลที่ระบุ `semantic_available: true`
- `by_route` แยก `search` กับ `details`; index ของ `by_status_class` คือ status class `0–5` โดย `0` หมายถึง client disconnect (`499` ใน history)
- `latency` มีผลรวม ค่าสูงสุด และ histogram; `p95_bucket` คือ index ของ bucket ที่ครอบคลุม p95 โดยช่วงคือ `[from_ms, to_ms)` และ `to_ms: null` หมายถึงไม่มีเพดาน ถ้าไม่มีตัวอย่าง `max_ms` กับ `p95_bucket` เป็น `null`
- `series` เรียงตามเวลาและมีเฉพาะนาทีที่มีรายการ โดยแต่ละจุดมี `minute`, `requests` และ `server_errors` (`5xx`)

Metrics เป็นแบบ best effort เมื่อ queue/write มีปัญหายอดอาจต่ำกว่าปริมาณจริง และยังมี metric หลังรายการเดียวกันหลุดจากเพดาน history 200 รายการ

### Logs

ใช้ตัวกรอง `route`, `outcome`, `http_status`, `request_id`, `from` และ `to` ร่วมกันได้ `from` รวมขอบล่าง `to` ไม่รวมขอบบน; ส่งเวลาเป็น UTC ตามรูปแบบ `2026-12-09T12:00:00.000Z` หากส่งทั้งคู่ `from` ต้องก่อน `to`

`limit` มีค่าเริ่มต้น 50 และอยู่ในช่วง `1–100` ส่ง `next_cursor` กลับเป็น `cursor` โดยคงตัวกรองเดิม แต่ละหน้าอ่านประวัติที่ยังอยู่ใน retention ขณะนั้น รายละเอียดที่หาไม่พบตอบ `404 not_found` ซึ่งอาจเกิดจากหมด retention หรือไม่เคย capture ส่วนรายการว่างจาก list ที่อ่านสำเร็จตอบ `200` พร้อม `items: []`

`source` แยก `public` และ `playground` ใน log item และ SSE; metrics รวมเฉพาะ `public` ส่วน `request_summary` และ `response_summary` เป็นข้อมูลย่อแบบ `capture: "redacted"` หรือ `null` หากไม่มี summary ที่บันทึกไว้ ช่องนี้ไม่คืน payload ดิบหรือข้อความ error ดิบ เมื่ออ่านฐานไม่ได้ให้ใช้สถานะ `503 console_unavailable` แยกจากผลว่าง

### SSE

เปิด stream ด้วย session cookie ของ origin เดียวกัน และฟัง named events ต่อไปนี้:

| Event | `data` | พฤติกรรม |
|---|---|---|
| `ready` | `{"version":"1"}` | เปิดใหม่โดยไม่มี cursor; `id` คือจุดเริ่มรับ event สด |
| `request` | `{"version":"1","item":…}` | รายการที่บันทึกสำเร็จ มีโครงเดียวกับ Logs; ใช้ `item.request_id` เชื่อมและ deduplicate |
| `gap` | `{"version":"1","action":"reload_logs"}` | cursor เก่าเกินบัฟเฟอร์, มาจากคนละโปรเซส/ก่อน restart หรืออยู่เลยตำแหน่งล่าสุด ให้โหลด `/logs` ใหม่ และรับ event สดต่อจาก `id` ของ `gap` |

`id` ของ SSE เป็น cursor ทึบคนละค่ากับ Request ID เบราว์เซอร์ส่ง `Last-Event-ID` เมื่อ reconnect หรือส่ง `?after=...` เมื่อต้องสร้าง connection ใหม่เอง (`Last-Event-ID` มีสิทธิ์ก่อน) เมื่อ cursor ยังใช้ได้จะ replay เฉพาะรายการถัดไปแบบเรียงลำดับ เหตุการณ์ที่ถูกทิ้งก่อนเขียนไม่อยู่ในบัฟเฟอร์ และ instance อื่นจะปรากฏในประวัติ DB เมื่ออ่าน `/logs`

Server แนะนำ reconnect หลัง 2 วินาที ส่ง comment heartbeat และตรวจ session ซ้ำทุกประมาณ 10 วินาที ยุติ stream เมื่อ session หมดอายุหรือถูก revoke เปิดพร้อมกันได้สูงสุด 16 streams ต่อโปรเซส (`429` พร้อม `Retry-After` เมื่อเต็ม) หาก socket ไม่ drain ภายใน 2 วินาที จะตัด connection เพื่อให้ reconnect และ replay; เมื่อโปรเซสปิดจะปิด stream ที่ค้างด้วย ก่อนเปิด stream จะได้ JSON error ตามปกติ เช่น `400 invalid_request`, `401 unauthorized`, `403 forbidden` หรือ `503 console_unavailable`

### สาธิตด้วย fixture

จาก `Search-System/`:

```bash
node --import tsx --test tests/console-telemetry.test.ts
CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts
```

ชุดแรกเปิด HTTP บน loopback เพื่อแสดง ready → request → reconnect/replay → gap และตรวจสิทธิ์/การคืน connection ชุดที่สองอ่าน log และ metric จริงจาก PostgreSQL ชั่วคราวด้วย Console role
