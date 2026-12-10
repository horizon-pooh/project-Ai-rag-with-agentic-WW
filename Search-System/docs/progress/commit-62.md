# Commit 62 — ตรวจ Search Console ครบวงจรกับขอบเขต 34 ข้อ

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: พร้อม review พร้อมระบุข้อจำกัดรายข้อ
- ประเภท: Full stack / E2E
- Parent Git hash: `5b3942e667e27bc3ed1dc15516f971316608e896` (`feature/search-dev-console`)
- ชื่อ commit: `test(console): verify end-to-end demo scope on PostgreSQL`

## วิธีรันซ้ำ

จาก `Search-System` ติดตั้ง dependencies ของ Backend และ Frontend (`npm ci`, `npm --prefix frontend ci`) ใช้ Node 24 และ PostgreSQL CLI (`initdb`, `pg_ctl`) ที่มี `vector`, `pg_trgm`, `pgcrypto`:

```bash
npm run build:console
npm run console:e2e:fixture
```

เปิด URL ที่แสดง (`http://127.0.0.1:3192/console/`) ใช้บัญชี fixture `console-e2e` และรหัส `console-e2e-fixture-only` คำสั่งสร้างฐาน Console และแค็ตตาล็อกใหม่ใน directory ชั่วคราว ใช้ HTTP loopback, browser จาก build จริง, role ฐานข้อมูลจริง และ worker process จริงที่ต่อ provider เวกเตอร์จำลอง ไฟล์ราคาสาธิตและ model identifiers แสดงใน `console_fixture_ready`; ใช้ `kill -USR1 <pid จากข้อความ>` เพื่อหยุด/เริ่ม worker และ `kill -USR2 <pid จากข้อความ>` เพื่อเพิกถอน fixture sessions กด `Ctrl+C` เพื่อปิดและเก็บกวาด Fixture จะหยุดเองหลัง 20 นาที

## หลักฐาน E2E

| เส้นทาง | ผลที่สังเกต |
|---|---|
| Playground → Requests → Pipeline/Ranking → Logs | Request ID `64dc92c5-c936-44e8-a3d3-f76bdf0ef8e6` ตรงกัน เห็น `hybrid-v2`, อันดับ keyword/vector, ค่า RRF และ `eq` ของ `AT0048`; อีกการรันด้วย coverage ไม่ครบแสดง fallback `product_hybrid_coverage_incomplete` |
| Sync → Transform → ฐานสินค้า | Sync Request ID `4ceec593-9647-418d-bbf2-770adf8df91d` เปลี่ยน `100000` จาก `20000` เป็น `20100` โดย hash เดิมและเวกเตอร์ยัง `ready`; `100001` ที่ราคาเดิมและ `100002` ที่ไม่อยู่ในไฟล์ไม่เปลี่ยน Transform ต่อแล้วได้ `demo-product-v1` พร้อม alias ใน keyword text เท่านั้น; hash เปลี่ยนและเวกเตอร์เป็น `stale` |
| Browser → คิว PostgreSQL → worker → Browser | Dry-run `4502f4e7-d989-4889-8a68-e185e2f59698` ค้าง `queued` ตอนหยุด worker แล้ว `completed` เมื่อเริ่มใหม่ สแกน 4 เอกสาร 16 โทเคน เขียน 0 เวกเตอร์; ยืนยัน write แยกเป็น `6cd52591-1859-4dce-a0bc-1c1ce6175f55` ได้เวกเตอร์ 4 รายการ ฐานยืนยัน `100000` กลับ `ready` มิติ 3 และ hash ตรงเอกสาร |
| Configuration + session recovery | เพิกถอน session ระหว่างเปิด Review แล้วเข้าสู่ระบบกลับ `?tab=versions` โดยไม่ส่ง activation; หลังยืนยันด้วยตนเอง Request ID `4b0226b1-025c-4936-abdc-2e183a184662` แสดง API ใช้ candidate ก่อน แต่ `active` ยังเป็นเวอร์ชัน 1 จน worker กลับมายืนยัน แล้วจึงเป็นเวอร์ชัน 2 |
| Catalog และการใช้งานหน้าจอ | เดินจากหมวด `TV0108` ไปสินค้า `100000` เปิด `Fresh` และกลับโดยคง `category_id=TV0108` ใช้ Enter เดิน flow และยืนยันใน Chromium; จอจำลอง 390 px เปิดเมนูแบบสัมผัสได้ ไม่มี scroll แนวนอน และสลับภาษาไทยแล้วยังคง URL หมวด |

ระหว่างตรวจพบว่า Overview นับเฉพาะ Public Search API แต่ข้อความเดิมอ่านได้ว่าอาจรวม Playground จึงปรับข้อความทั้งสองภาษาให้ตรงกับนโยบายเดิม และยืนยันกับ fixture รอบใหม่ว่า Overview เห็น 1 คำขอจาก Public API พร้อมช่วง p95

## เทียบขอบเขต 34 ข้อ

สถานะ **E2E** หมายถึงตรวจใน Browser ต่อ Fastify/ฐาน fixture, **Regression** คือมีหลักฐานจากชุดทดสอบเฉพาะ และ **บางส่วน** คือยังมีข้อย่อยที่ไม่ได้ทำหรือไม่ได้ยืนยันในสภาพแวดล้อมจริง

| ข้อ | ขอบเขต | สถานะและหลักฐาน |
|---:|---|---|
| 1 | API/DB/Embedding status | **E2E** — Overview แสดง Catalog, Console DB และ provider fixture Ready แยกจาก stream Connected |
| 2 | Live monitoring SSE | **บางส่วน** — Overview/Logs/Requests ใช้ SSE; ทดสอบ replay/gap ใน `console-telemetry.test.ts`; Jobs ใช้ polling |
| 3 | Health/readiness/connections | **บางส่วน** — API/DB/provider มี readiness และเวลา; worker ไม่มี readiness จาก Overview ใช้ดูการยืนยัน Configuration และสถานะงาน |
| 4 | Request metrics/latency/errors | **E2E + Regression** — Overview มี window สถิติ Public API แยกจาก Playground; Native test วัด aggregates และขอบเขตอายุ |
| 5 | System Logs/status | **E2E** — เปิด log จาก Requests ด้วย Request ID เดียวกัน |
| 6 | Search/response modes | **E2E + Regression** — Hybrid v2 และ Keyword fallback ใน Browser; ข้อกำกวม/ผลว่างมีชุด `search-evaluation-integration.test.ts` |
| 7 | Request/response JSON | **บางส่วน** — Playground แสดง JSON ของคำขอที่เพิ่งส่ง; ประวัติเก็บ safe summary และ bounded trace ไม่มี raw capture ย้อนหลังเต็ม |
| 8 | Request history/detail | **E2E** — คำขอ Playground ลง history และเปิดรายละเอียดได้ |
| 9 | Validation/retry | **E2E** — JSON ผิดคงฉบับร่าง; แก้แล้วกด Send เอง |
| 10 | Pipeline category/feature/candidates/MC | **E2E ตามขอบเขตที่ตกลง** — มีหมวด/ตัวกรองและจำนวนผลจาก trace; ตัด MC เพราะแหล่งข้อมูลเดิมไม่มี mapping |
| 11 | Parse/stage times | **E2E** — เวลาจาก validation ถึง response; ไม่มีขั้น LLM parser |
| 12 | Keyword/vector/RRF/eq | **E2E** — เห็นทั้งสามคะแนนและหลักฐาน `eq` ใน Browser |
| 13 | Product/category browser | **E2E** — หมวด → รายการสินค้า → รายละเอียด → กลับพร้อมตัวกรอง |
| 14 | Source product/category sync | **บางส่วน** — Sync ราคาเพียงรายการ mock ที่มีอยู่; ไม่มี connector ต้นทางหรือ category import ตามขอบเขตเดโม |
| 15 | Raw/transformed inspection | **E2E** — Preview แสดง raw facts, mapping, output และฟิลด์ที่ต่าง |
| 16 | Hierarchy/parent/path | **E2E + Regression** — เปิด category path และ filter ตามหมวด; descendants ตรวจในชุด Catalog |
| 17 | SearchText generation | **E2E** — ตรวจ `demo-product-v1` และ keyword/embedding text ในฐาน |
| 18 | Aliases/sync preservation | **E2E + Regression** — เพิ่ม alias และ Transform อ่านแยก provenance; ทดสอบชื่อซ้ำ/รุ่นแข่ง และตัวเขียนราคาไม่แตะ alias |
| 19 | New/changed/discontinued | **บางส่วน** — Preview ราคาแสดง Changed/Unchanged และ Transform มี New; ไม่มี product lifecycle หรือ discontinue |
| 20 | Manual product/category sync | **บางส่วน** — ยืนยัน Sync ราคาเองและแยกจาก Transform; ไม่มี manual category sync หรือ durable job สำหรับ Sync ราคา |
| 21 | Product/category embeddings | **E2E + Regression** — Browser ทดสอบสินค้า dry-run/write; category adapter อยู่ในชุด regression; ไม่ได้ทดสอบ Qwen จริง |
| 22 | ContentHash detection | **E2E** — price-only ไม่เปลี่ยน hash; Transform เปลี่ยน hash และทำ vector `stale` |
| 23 | Model/dimension/vector status | **E2E** — Catalog แสดง `EM0001`, มิติ 3 และ Fresh ตรงกับแถว PostgreSQL |
| 24 | Stale prevention | **E2E + Regression** — dry-run คง `stale`; write คืน `ready` ด้วย hash ปัจจุบัน; coverage ไม่ครบใช้ Keyword fallback |
| 25 | Batch/checkpoint/resume | **E2E + Regression** — Browser เห็นคิวเดิมหลัง restart และ checkpoint; รัน native test ยืนยัน Resume หลัง lease หมด |
| 26 | Duplicate/scope conflict/errors/job history | **E2E + Regression** — Browser เห็น attempts/events; Native test ยืนยัน deduplication และ scope lock |
| 27 | Worker concurrency | **บางส่วน** — worker หนึ่งโปรเซสพร้อม scope lock; Worker Limits แสดง deployment-managed ไม่มีตัวแก้ concurrency ในฉบับร่าง |
| 28 | Search/SQL/Embedding config | **E2E** — เห็นค่าปิดบังและใช้ cache TTL ใหม่; pool/SQL settings อื่นและ model profile มีขอบเขตตาม API |
| 29 | Validate before activation | **E2E + Regression** — Preview/Validate/Confirm แยกกัน; Browser เห็น pending worker และ Native test ครอบคลุม controlled restart |
| 30 | API Explorer/OpenAPI | **E2E + Regression** — Playground โหลดตัวอย่างและ schema จาก API; `console-playground.test.ts` ตรวจ contract |
| 31 | Separate admin auth | **E2E + Regression** — login และ revocation กลับ URL เดิม; Native test แยก public token กับ admin session |
| 32 | Secret masking | **Regression** — masked fields, log redaction และ mounted config ใน Native test; ตรวจ bundle ด้วยค่า fixture ใน Commit 61 |
| 33 | History 200/log rotation | **บางส่วน** — Native test ตรวจ cap 200; Compose กำหนด rotation แต่ยังไม่รัน Docker Engine |
| 34 | Timeout/cancellation/pool safety | **Regression** — Search deadline/caller disconnect, lifecycle/pool และ worker cancellation มีชุดทดสอบแยก |

## ผลตรวจและสิ่งที่ยังไม่ยืนยัน

- Backend **1,326 ผ่าน / 2 native opt-in ข้าม**, Frontend **43/43**, Native PostgreSQL **17/17**, typecheck และ `build:console` ผ่าน
- หลักฐานข้างต้นใช้ข้อมูลสังเคราะห์ในเครื่อง ไม่ใช่ benchmark โมเดลจริงหรือ deployment บน BPLUTONIX; Docker build/up และความพร้อมของ source ภายนอกยังไม่ได้ยืนยัน
- งานถัดไปคือ Commit 63: คู่มือและรายงานส่งอาจารย์
