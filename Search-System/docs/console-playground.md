# Console Search Playground API v1

Playground ส่ง JSON เข้า Search v1 โดยใช้ service, catalog, engine, validation และ deadline เดียวกับ `POST /api/search` ตัวเลือก keyword/hybrid ขึ้นกับ runtime และข้อมูลที่ใช้งานอยู่ การเรียกสองครั้งมี Request ID คนละค่า และผลอาจเปลี่ยนเมื่อข้อมูลหรือ runtime เปลี่ยนระหว่างคำขอ

| คำขอ | เงื่อนไข | ผลสำเร็จ |
|---|---|---|
| `GET /admin/api/v1/playground/reference` | Console session cookie ที่ใช้ได้ | เอกสาร OpenAPI 3.1 พร้อม schema และ examples จากสัญญา Search v1; อ่านได้แม้ Search ปิด |
| `POST /admin/api/v1/playground/search` | Console session cookie, `Origin` ตรงกับ `CONSOLE_ORIGIN`, `X-CSRF-Token` จาก login/session และ `Content-Type: application/json` | Search v1 response โดย `request_id` ตรงกับ `X-Request-ID` |

ใช้ browser แบบ same-origin โดยส่ง cookie เดิม (`credentials: "same-origin"`) ตัว POST รับ JSON Search v1 โดยตรง สูงสุด 64 KiB ไม่มี wrapper, mode override หรือ query parameters ตัวอย่าง:

```json
{
  "version": "1",
  "query": "ทีวี",
  "semantic_query": "ทีวีสำหรับดูหนังในห้องนั่งเล่น",
  "limit": 5
}
```

| HTTP | วิธีอ่านผล |
|---|---|
| `200` | ตรวจ `status` ว่าเป็น `ok`, `no_matches` หรือ `needs_clarification` |
| `400`, `409` | อ่าน `issues` หรือรายละเอียดตาม Search v1; JSON ไม่ถูกต้องจะได้ `invalid_request` |
| `401` | Console session ไม่ถูกต้อง หมดอายุ หรือถูกเพิกถอน; เข้าระบบใหม่ก่อนให้ผู้ใช้กดส่งอีกครั้ง |
| `403` | `Origin` หรือ CSRF ไม่ตรง |
| `413`, `415` | เกินขนาดหรือ media type ไม่ใช่ JSON |
| `503` | `search_unavailable`; `issues[].code` อาจเป็น `search_disabled` เมื่อ runtime ปิด, `console_unavailable` เมื่อยืนยัน session ไม่ได้ หรือ `search_unavailable` เมื่อการค้นหาล้มเหลวหรือถึง deadline |

### ประวัติ

ใช้ `request_id` ไปเปิด `/admin/api/v1/logs/:request_id` ได้หลังเขียนสำเร็จ ประวัติระบุ `source: "playground"` และบันทึกเพียงสรุปที่ปิดบังตาม [นโยบาย telemetry](search-telemetry.md) การได้คำตอบ Search ไม่รับประกันว่าประวัติถูกบันทึกแล้ว Playground ใช้เพดานประวัติร่วมกับ Public Search แต่แยกออกจากตัวชี้วัด Public Search

ก่อนรัน Backend ชุดนี้กับฐาน Console ให้ใช้ [Console migration CLI](console-database.md) apply `0004_playground_history_source` รายการเดิมจะได้ `source: "public"` และ metrics เดิมยังใช้ได้

### สาธิตจาก fixture

รันจาก `Search-System/`:

```bash
node --import tsx --test tests/console-playground.test.ts tests/tool-api.test.ts
CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts
```

ชุดแรกเปรียบเทียบผล Public API/Playground บน catalog เดียวกัน ตรวจ auth, deadline และตัวอย่างใน OpenAPI ชุด native แสดงประวัติ Playground ด้วย Request ID เดิมและยอด Public Search ที่ไม่เพิ่ม อ่านวิธีใช้ editor และ response viewer ที่ [คู่มือ frontend](../frontend/README.md#playground)
