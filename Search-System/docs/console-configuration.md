# Console API จัดการฉบับร่าง Configuration

ใช้ฐาน `search_console` ที่ลง migration ถึง `0009_configuration_activation` แล้ว ทุกคำขอใช้ Console session และ `POST` ต้องส่ง `Origin` ให้ตรงกับ Console พร้อม `X-CSRF-Token` ของ session คำตอบใช้ `Cache-Control: no-store` และมี `request_id` ตรงกับ `X-Request-ID`

## ค่าและขอบเขต

| ฟิลด์ใน `settings` | ช่วงจำนวนเต็ม | ตัวอ่านค่าในระบบ | วิธีนำไปใช้ |
|---|---:|---|---|
| `catalog_pool_max` | 1–5 | `SEARCH_DATABASE_POOL_MAX` | controlled restart |
| `query_cache_ttl_ms` | 1–300,000 ms | `SEARCH_QUERY_CACHE_TTL_MS` | rebuild runtime |
| `query_cache_max_entries` | 1–1,024 | `SEARCH_QUERY_CACHE_MAX_ENTRIES` | rebuild runtime |

`effective` คือข้อมูลที่โปรเซส API อ่านตอนเริ่มทำงาน หากไม่มี pool หรือ cache ที่โปรเซสจัดการเอง `values` ในส่วนที่เกี่ยวข้องจะเป็นค่าเริ่มต้นของระบบ ให้ดู `managed_catalog` และ `query_cache_enabled` ประกอบ (`null` หมายถึงไม่มี cache ที่อ่านค่าจาก configuration ของโปรเซส) สถานะ Search และโปรไฟล์โมเดลอ่านได้อย่างเดียว นโยบาย worker และประวัติยังควบคุมจากการตั้งค่าระบบ

API แสดงเฉพาะสถานะ credential ว่าตั้งค่าแล้วหรือยัง ไม่คืนรหัสผ่าน token หรือ URL ฐานข้อมูล โมเดลที่ไม่ได้ใช้จะไม่รายงาน API key ว่าตั้งค่าแล้ว

## เส้นทาง

ทุกเส้นทางต่อจาก `/admin/api/v1/configuration`

| Method | Path | JSON body | ผล |
|---|---|---|---|
| GET | `/` | — | `effective`, metadata `fields`, `active`, `draft`, `diff`, `matches_effective`, `activation`, `activation_supported` |
| GET | `/versions` | — | ประวัติสูงสุด 50 รายการ เรียงจากใหม่ไปเก่า ส่ง `?before=<next_before>` เพื่อเปิดหน้าถัดไป |
| POST | `/drafts` | `{}` | เปิดฉบับร่างจาก `active` ครั้งแรกจะสร้าง baseline จากค่าของโปรเซส |
| POST | `/drafts/:id/edit` | `{ "revision": 1, "settings": { ... } }` | แทนที่ค่าครบทั้งสามฟิลด์ เพิ่ม revision และล้างผลตรวจเดิม |
| POST | `/drafts/:id/validate` | `{ "revision": 2 }` | ตรวจช่วงและ diff ผลอยู่ที่ `draft.validation` หากผ่านจะสร้างเวอร์ชัน immutable หนึ่งรายการต่อ revision |
| POST | `/drafts/:id/discard` | `{ "revision": 2 }` | ปิดฉบับร่าง โดยประวัติเวอร์ชันเดิมยังอยู่ |
| POST | `/versions/:id/restore` | `{}` | คัดลอกค่าของเวอร์ชันมาเป็นฉบับร่างใหม่ พร้อม `restored_from` และยังไม่ผ่านการตรวจ |
| POST | `/drafts/:id/activate` | `{ "revision": 2, "version_id": "…", "mode": "runtime_rebuild", "confirm": true }` | รับคำขอเปิดใช้เวอร์ชันที่ผ่านการตรวจและสร้างรายการรอการยืนยัน |

ก่อนเปิดฉบับร่างครั้งแรก `active` เป็น `null`; การอ่านอย่างเดียวไม่สร้าง baseline มีฉบับร่างร่วมได้หนึ่งรายการ หากมีฉบับร่างอยู่แล้ว หรือ `id`/`revision` ไม่ตรง จะได้ `409 configuration_conflict` ให้โหลด workspace ล่าสุดก่อนทำต่อ เวอร์ชันต้นทางที่ไม่พบให้ `404 not_found`

ค่าที่ออกนอกช่วงของฟิลด์แต่ยังอยู่ในขอบเขต schema ของฉบับร่างเก็บไว้ตรวจได้ ผลตรวจไม่ผ่านคืน `200` พร้อม `ok: false` และรหัส `out_of_range`, `no_changes` หรือ `effective_drift` ส่วน JSON ผิด schema เช่น ส่งรหัสผ่านมาใน `settings` หรือส่งตัวเลขเป็นข้อความ จะได้ `400 invalid_request`

## การเปิดใช้

การตรวจและ restore ไม่เปลี่ยนค่าที่ใช้จริง ต้องส่ง `/activate` หลังตรวจ diff และยืนยัน `mode` ให้ตรง (`controlled_restart` หากขนาด pool เปลี่ยน มิฉะนั้นเป็น `runtime_rebuild`) คำตอบ `200` หมายถึงบันทึกคำขอแล้ว ให้ดู `activation` จาก `GET` เพื่อติดตาม:

- `runtime_rebuild`: API ตรวจความพร้อมแค็ตตาล็อก สร้าง cache และ Search service ใหม่บน pool เดิม แล้วให้คำขอใหม่ใช้บริการใหม่ คำขอที่เริ่มแล้วใช้ชุดเดิมจนจบ API จึงบันทึก `api_ack_at`
- `controlled_restart`: โปรเซสที่รับคำขอยังใช้ค่าเดิม ให้หยุด API อย่างเป็นปกติแล้วเริ่มใหม่ โปรเซสใหม่จะอ่าน candidate จากฐานและตรวจ pool ก่อนเปิดใช้ วิธีนี้ไม่สั่ง restart เอง หากเริ่มตอนอ่านฐาน Console ไม่ได้ ให้เริ่มใหม่หลังฐานพร้อมเพื่อรับ candidate แบบ restart
- Worker บันทึก `worker_ack_at` ระหว่างงาน งานที่ส่งแล้วมี `configuration_version` ตรึงไว้ตั้งแต่เข้าคิว (เป็น `null` หากยังไม่มี baseline) การ retry หรือ resume ไม่เปลี่ยนค่า งาน Embedding ยังใช้ตัวเลือกและโปรไฟล์ที่บันทึกไว้เดิม
- เมื่อครบสองฝั่ง API จึงเลื่อน `active` และบันทึก `completed_at` พร้อมปิดฉบับร่าง `effective.version_id` แสดงค่าที่ API โปรเซสนี้ใช้ระหว่างรอ จึงอาจต่างจาก `active.id` ชั่วคราว

หาก candidate ยังไม่พร้อม API จะลองใหม่: แบบ rebuild คง runtime เดิมไว้ ส่วนแบบ restart โปรเซสใหม่จะรอจน pool พร้อม ระหว่างรอจะเปิดหรือแก้ฉบับร่างอื่นไม่ได้ ชุดสาธิตนี้รองรับ **API หนึ่งโปรเซสและ worker หนึ่งโปรเซส** ต่อฐาน Console; timestamp ยืนยันของแต่ละฝั่งไม่ใช่การรับรองทุก replica เมื่อเปิดใช้ Console กับ Search แบบ managed โปรเซสใหม่ต้องอ่านสถานะจากฐาน Console ก่อนให้บริการ Search เพื่อไม่กลับไปใช้ค่าเริ่มต้นผิดเวอร์ชัน `/health` ยังใช้ตรวจว่าโปรเซสทำงานได้
