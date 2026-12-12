# แผนพัฒนา Search-System และ Dev Console ราย Commit

อัปเดต 8 ธันวาคม 2569 · สถานะ **วางแผนแล้ว**

เอกสารหลักสำหรับ OpenCode และรายงานความคืบหน้าต่ออาจารย์

## ฐานงานและวิธีนับ

ตรวจโค้ดใน branch search-system ที่ e84ce25 เมื่อ 8 ธันวาคม 2569 พบ Public Search API, PostgreSQL search, Qwen Embedding และ Docker Compose สำหรับ API/Embedding แล้ว ยังไม่มี frontend package และ Console modules ในเส้นทางที่เสนอ

| ชุดงานเสร็จใน Git | Hash | เนื้อหา |
|---|---|---|
| 27 | aae7627 | คู่มือและส่งมอบ Search Tool API |
| 28 | 3b8e819 | Docker deployment สำหรับ API |
| 29 | e84ce25 | Embedding ใน Compose และถอน deployment systemd เดิมจาก repository |

Commit 30–63 ด้านล่างเป็นเลขชุดงานที่วางแผนต่อจากเดิม ใช้ร่วมกับ Git hash จริงเมื่อทำเสร็จ เลข 30–47 ในแผน Backend ฉบับ 10 พฤศจิกายนถูกจัดลำดับใหม่ให้ Frontend แทรกตาม API ที่พร้อม เอกสารฉบับนี้ใช้เป็นลำดับหลักตั้งแต่วันที่อัปเดต รายการที่ยังไม่มีรายงานผลมีสถานะ **วางแผน**

ผลทดสอบในวันที่ 10 พฤศจิกายน 2569 คือ typecheck ผ่าน, Node fixture tests 1,274/1,274 และ Docker tooling tests 11/11 เป็นหลักฐานในอดีต ให้รันทดสอบฐานเดิมใหม่ก่อนเริ่ม Commit 30 การตรวจวันที่ 8 ธันวาคมเป็นการอ่านโค้ดและจัดเอกสาร ผล production cutover ยังต้องตรวจบนเซิร์ฟเวอร์

## สถาปัตยกรรมและแบบหน้าจอ

- Fastify Backend เดียว ใช้ Public API เดิมและเพิ่ม /admin/api/v1 สำหรับ Console หน้าเว็บอยู่ /console บนเซิร์ฟเวอร์เดียวกัน
- เสนอ React + TypeScript + Vite ใน frontend/ แยก package/lockfile จาก Backend และใช้ static build ใน production รุ่น dependencies ให้ตรวจตอนเริ่ม Commit 34
- แยกฐาน search_console สำหรับ admin/session/history/jobs/config/audit ออกจากฐานสินค้า ใช้ pool/role/migration ledger ตามขอบเขต
- API, Embedding และ worker ใช้ Compose release เดียวกัน แยก process และเจ้าของ credentials
- ธีม Dark + Blue, ไทย/อังกฤษ, Sidebar 4 กลุ่ม 8 หน้า Login เป็นหน้าทางเข้า
- Overview รวม System Health; Playground รวม API Reference และแก้ JSON โดยตรง; Requests มี Pipeline/Ranking; Products/Categories อยู่หน้าเดียว; Transformation มี Sync/Transform/Embeddings/Jobs; Aliases; Configuration 6 แท็บ
- ใช้ [พรีวิวรวม](reference/console-preview.html), [ตาราง 34 ข้อ](reference/scope-review.csv) และ [tokens](reference/design-tokens.json) ประกอบ พรีวิวใช้ข้อมูลจำลอง ให้อิงรูปแบบและ flow แล้วเชื่อม contract จริง
- Figma มีเฟส 1–4 ส่วนเฟส 5–7 อยู่ในพรีวิว การผูก Components และ Prototype ข้ามหน้าใน Figma ยังมีงานค้าง ใช้พรีวิวใน repository เป็นจุดอ้างอิงที่ OpenCode อ่านได้

## ประเด็นจากภาพตรวจโปรเจกต์

1. เพิ่ม deadline ครอบคลุมทั้งคำขอใน Commit 31 โค้ดปัจจุบันตั้ง Fastify requestTimeout แต่ CatalogGateway.search ยังรับเพียง input จึงต้องตรวจการส่ง signal ผ่าน service/repository/model/cache และ SQL ให้ครบ ทดสอบกับ driver จริงว่า SQL หยุดและ connection กลับมาใช้ได้ ห้ามใช้เพียง Promise.race แล้วปล่อย SQL ทำต่อโดยไม่มีขอบเขต
2. Readiness ทำใน Commit 35 แยกจาก /health ที่ใช้ตรวจว่า process ยังอยู่ ทดสอบกรณี DB/model ล่มทั้งก่อนเริ่มและระหว่างใช้งาน โดยยังตรวจ identity ตามสิทธิ์
3. ขยาย evaluation ใน Commit 59 ผลเดิมวัด 90 สินค้าใน 6 หมวด มี 112 คำขอและ 16 กรณีจัดอันดับ จึงต้องเก็บชุดคำถาม/เฉลยเพิ่มตามขอบเขตที่จะสาธิตจริง

ภาพเป็นข้อสังเกตที่ต้องตรวจจากโค้ดและทดสอบซ้ำ ผล 145/145 ที่แสดงในภาพเป็นชุดทดสอบที่ผู้ตรวจภาพเลือกใช้

## แผนรวม Backend และ Frontend

แต่ละแถวคือหนึ่งชุดงานและหนึ่ง Git commit ที่เสนอ ทำตามลำดับเมื่อ dependencies พร้อม บันทึกรายงานไทยใน docs/progress/commit-NN.md ในรอบเดียวกัน

| Commit | ฝั่ง / รอก่อน | เป้าหมายและตำแหน่งโดยประมาณ | เกณฑ์ตรวจและสิ่งที่ให้อาจารย์ดู |
|---|---|---|---|
| 30 | Backend · ฐาน 29 | แยก Search plugin และ shared runtime ใน src/app.ts, src/http/ และไฟล์ runtime ตามโครงที่อ่านได้จริง | API v1/auth/error/404 รวม unknown /api paths และ API ปิดยังถูกต้อง pool/cache ปิดครั้งเดียว |
| 31 | Backend · 30 | เพิ่ม deadline ทั้งคำขอและ cancellation ใน HTTP/service/repository/model/cache | คำขอหลายขั้นหยุดตามงบเดียว ทดสอบ caller disconnect และการคืน connection คำขอหนึ่งไม่ยกเลิก shared cache work ของผู้อื่น ส่ง error ตาม contract ที่ตรวจแล้ว |
| 32 | Backend · 30 | เพิ่ม Console database config, pool, identity, migration CLI และ ledger แยก | migration ซ้ำได้และหยุดเมื่อผิดฐาน/role ตรวจสองฐานบน PostgreSQL สำหรับงานที่ต้องใช้ข้ามฐาน |
| 33 | Backend · 32 | เพิ่ม admin plugin, bootstrap CLI, session/login/logout, CSRF และ audit | token ของ Search กับ session ของ Admin ใช้คนละขอบเขต expiry/revocation/login throttling ผ่าน |
| 34 | Frontend · 30 | ตั้ง frontend/, Router/base /console, theme/components, Sidebar ครบ 8 หน้า และระบบคำแปลไทย/อังกฤษ | build/typecheck ผ่าน สลับภาษาโดยคง draft/filter, จอ compact/mobile ใช้ navigation ได้ API client ระบุ Loading/Unavailable เมื่อ contract ยังไม่พร้อม |
| 35 | Backend · 31–33 | readiness/dependency recovery ใน Console และ startup/Compose gate | เปิด Console ได้ตามสิทธิ์เมื่อ model ล่ม dependency status มีเวลาตรวจ ตัวตนฐานผิดต้องไม่ใช้ฐานนั้น |
| 36 | Frontend · 33–35 | Login/session gate, logout/expired return path, typed client และ error handling | Sign in → protected page → expired → sign in กลับ context เดิม และต้องกดยืนยัน mutation ใหม่ |
| 37 | Backend · 31–33 | telemetry, safe capture, request history เริ่ม 200 รายการ และ metric aggregates | public request มี correlation คิว/ขนาด/อายุจำกัด การบันทึก Console ล้มเหลวแล้ว Search ยังทำงาน |
| 38 | Backend · 35,37 | status/metrics/log API และ SSE | ทดสอบ replay/gap/reconnect, auth, backpressure และ cleanup แยกสถานะ stream จาก readiness |
| 39 | Frontend · 36,38 | Overview & System Health เชื่อม API จริง | แสดง current readiness แยก metrics window และ Last known/Unknown แทนค่าที่ดึงไม่ได้ |
| 40 | Frontend · 36,38 | System Logs พร้อม Incoming Payload/Response/Error/Related Events | จาก Overview เปิด event เดิม กรองและตาม Request ID ได้ ข้อมูล redacted/truncated/expired แสดงเหตุผล |
| 41 | Backend · 30–33,37 | admin JSON Playground ใช้ execution path เดิม พร้อม OpenAPI/reference | input เดียวกันให้ผลตาม engine เดิมภายใต้ snapshot/config เดียวกัน browser ใช้ session |
| 42 | Frontend · 36,41 | Playground JSON-only, examples, schema/reference, Send และ response viewer | โหลด/แก้/ส่งเอง JSON ผิดไม่หาย ผลอ้าง submitted snapshot และ Request ID เดิม |
| 43 | Backend · 31,37,41 | Pipeline/Ranking admin trace, actual engine/fallback, stage times/counts และ SQL evidence | public contract เดิมอยู่ครบ trace bounded และตรง execution จริง เพิ่ม SQL ผ่าน migration ใหม่เมื่อจำเป็น |
| 44 | Frontend · 37,40,42,43 | Requests list/detail รวม Pipeline/Ranking | Request ID เดียวเชื่อม Logs และ Playground เป็น draft trace ที่ไม่มีแสดง Not captured/Not applicable |
| 45 | Backend · 32–33 | catalog/category/hierarchy/document/embedding inspection API | ตรวจ published scope, role, pagination, descendant counts และ model/hash ที่ใช้ตัดสิน freshness |
| 46 | Frontend · 36,45 | Products & Categories และรายละเอียดแต่ละชนิด | เลือกหมวด → กรองสินค้า → detail → กลับ filter เดิม แสดง false/0/unknown ถูกต้อง |
| 47 | Backend · 32–33,37 | durable jobs/worker, idempotency, scope locks, checkpoint/attempts/events และ controls | crash/restart recovery ผ่าน Cancelled หลัง ack Resume/Retry ตาม state ส่งคำขอซ้ำไม่สร้างงานซ้ำ |
| 48 | Backend · 31,45,47 | embedding job adapter ใช้ backfill runner เดิม พร้อม dry-run/budget | dry-run ไม่เขียน vector ทดสอบ hash guards และกรณี vector commit ก่อน checkpoint |
| 49 | Frontend · 36,47–48 | Transformation แท็บ Jobs และ Embeddings | ยืนยัน dry-run → job เดิม ดู progress/attempts/errors Unknown total ไม่เดา percent และ worker ack แยกชัด |
| 50 | เอกสาร/ข้อมูลทดสอบ · 45 | กำหนดไฟล์สาธิตจากสินค้าจำลองเดิม ใช้ Article ID และ Category ID เดิม เปลี่ยนเฉพาะราคา | เทียบกับแค็ตตาล็อกแบบอ่านอย่างเดียว และมีไฟล์ที่แสดงรายการราคาเปลี่ยน/คงเดิม |
| 51 | Backend · 33,50 | อ่านไฟล์สาธิต, Sync Preview และยืนยันอัปเดตราคาในฐานทดสอบผ่าน Console API | แสดงราคาเดิมและราคาใหม่ ตรวจข้อมูลอีกครั้งก่อน apply และคงรายการที่ไม่อยู่ในไฟล์ |
| 52 | Backend · 45,51 | Preview raw/mapping/output/diff และ Apply เอกสารสินค้าจำลองตาม template/hash ระบุที่มาของชื่อเรียกจากหมวด | ทำซ้ำได้ ราคาอย่างเดียวไม่เปลี่ยน hash รักษา alias และใช้ trigger เดิมตรวจสถานะเวกเตอร์ |
| 53 | Backend · 45,50,52 | scoped alias CRUD/provenance/merge/audit | normalize ตาม resolver ตรวจ duplicate และ concurrent edit Sync/Transform ไม่ทับค่าผู้ดูแล |
| 54 | Frontend · 49,51–52 | Transformation แท็บ Sync/Transform และยืนยันผลกระทบผ่าน API ของชุดสาธิต | เปลี่ยน input ต้อง Preview ใหม่ เริ่มแต่ละ operation เอง เห็นจำนวนรายการที่เปลี่ยนและ Request ID หลังยืนยัน |
| 55 | Frontend · 46,53 | Aliases target/scope/provenance และ add/edit/deactivate | Source/legacy readonly duplicate คง draft ได้ การเปลี่ยน Alias ไม่เริ่ม Embedding เอง |
| 56 | Backend · 32–33,47 | config masked reads, drafts/versions/diff/validation และ restore-as-draft | ทุก editable field มี validator/consumer ชัด แก้ draft invalidate ผลตรวจ secret ไม่ออกใน response/log |
| 57 | Backend · 30–31,35,48,56 | candidate runtime activation/drain/API-worker acknowledgements/restart modes | คำขอเดียวใช้ version เดียว งานเดิมคง config เดิม pending จน ack แยกจากบันทึก DB สำเร็จ |
| 58 | Frontend · 36,56–57 | Configuration ครบ 6 แท็บ เชื่อม validation/diff/review/activation | active/draft/effective/pending ชัดเจน session expiry ไม่ auto-activate และ credentials ปิดบัง |
| 59 | ทดสอบคุณภาพ · 31,43 | ขยาย evaluation แยก keyword/hybrid/category resolution | แยก regression กับ holdout และรายกลุ่ม; ผลรอบนี้มาจาก fixture เพราะยังไม่มีคำค้นและเฉลยผู้ใช้จริงชุดใหม่ |
| 60 | Backend/Deploy · Backend ที่ผ่านใน 30–59 | Compose worker, Console config mounts, migration แยกและ rollback · [พร้อม review](../progress/commit-60.md) | ตรวจ Compose config และกู้คิว/แยก role กับ PostgreSQL ชั่วคราวแล้ว; การ build/up บน Docker Engine ยังไม่ได้ตรวจ |
| 61 | Full stack/Deploy · Frontend 34–58,60 | เสิร์ฟ static frontend บน Fastify เดิม ปรับ build/package/SPA fallback/API/SSE/private HTTPS | /console และ deep links เปิดได้ assets cache ถูกต้อง /api และ /admin/API errors ไม่ถูก SPA กลืน ตรวจ bundle ด้วย credential จำลอง |
| 62 | Full stack · 59–61 | E2E เทียบ scope 34 ข้อ ไทย/อังกฤษ keyboard/mobile และ failure recovery · [push แล้ว `1eca698`](../progress/commit-62.md) | ตรวจ Browser → API → PostgreSQL → worker → Browser ในเครื่อง ระบุข้อจำกัดของ source/โมเดลจริงและ deployment รายข้อ |
| 63 | เอกสาร/ส่งมอบ · 62 | คู่มือไทย การเปิดระบบ สาธิต backup/restore/rollback และรายงานอาจารย์ · [push แล้ว `97535e7`](../progress/commit-63.md) | ซ้อมกู้ฐานแยกและย้อนรุ่น backend ตรวจผลตามหลักฐาน ต้องได้รับอนุมัติก่อน production cutover |
| 64 | ปรับก่อนส่งขึ้น server · 63 | รวม `.env` และจัดโครงสร้าง Frontend · [ผลตรวจ](../progress/commit-64.md) | ใช้แม่แบบเดียวทั้งเครื่องพัฒนาและ BPLUTONIX; สร้าง mount แยกตาม role และคงเส้นทางหน้าเดิม |
| 65 | Full stack · 64 | ตรวจความพร้อมของสินค้าจากหน้า Transformation · [push แล้ว `8a96572`](../progress/commit-65.md) | แสดง 4 สถานะและรายชื่อจากแค็ตตาล็อกในโหมดอ่านอย่างเดียว |
| 66 | Full stack · 65 | เลือกจากรายการ → ตรวจตัวอย่าง → ยืนยัน · [พร้อม review](../progress/commit-66.md) | เลือกโมเดลอัตโนมัติ เขียนเวกเตอร์เฉพาะชุดที่ผ่าน dry-run และตรวจ Transform บนฐานสาธิต |
| 67 | CI · 66 | Build runtime และ Console migration image ไป GHCR · [ผลตรวจ](../progress/commit-67.md) | ตรวจบน `feature/search-dev-console`; deploy ผ่าน Arcane แยกจากขั้น build |
| 68 | Full stack · 67 | คิวจัดการข้อมูลและสถานะระบบค้นหาจริง · [ผลตรวจ](../progress/commit-68.md) | ทั้งสองงานรันต่อหลังปิดเว็บ; ติดตาม Request ID จาก Search และ heartbeat ของ worker; รอ deploy ผ่าน Arcane |
| 69 | Deployment · 68 | แยกซอร์สและ image ของ Search API, Console API/worker และ frontend · [ผลตรวจ](../progress/commit-69.md) | Compose แยกสามโปรเจกต์; ตรวจ CI และ smoke test ก่อน merge |

## ตารางเทียบเลข Backend แผนเดิม

| เลขเก่า | เลขใหม่ |
|---|---|
| 30,31,32,33 | 30,32,33,35 ตามลำดับ |
| 34,35,36,37,38 | 37,38,41,43,45 ตามลำดับ |
| 39,40,41,42,43,44 | 47,48,50,51,52,53 ตามลำดับ |
| 45,46,47 | 56,57,60 ตามลำดับ |

31 เป็นงาน deadline ที่เพิ่มจากผลตรวจในภาพ 59 ขยาย evaluation ส่วน Frontend และ Full stack แทรกตาม dependencies ให้ติดตามทั้งโค้ดและสิ่งที่สาธิตได้

## จุดแสดงความคืบหน้าต่ออาจารย์

- หลัง 36 แสดง Login และเมนูไทย/อังกฤษ พร้อม API เดิมที่ผ่าน regression
- หลัง 44 แสดง Overview → Logs → Requests และ Playground จาก execution จริง
- หลัง 49 แสดง catalog และ embedding dry-run → job/checkpoint/recovery
- หลัง 55 แสดง Sync/Transform/Aliases เมื่อ source contract ยืนยันแล้ว
- หลัง 58 แสดงการตรวจและเปิดใช้ Configuration
- หลัง 62–63 ส่งผล E2E และรายการ 34 ข้อที่มีหลักฐานจริง

เอกสารส่งมอบชุดสุดท้าย: [คู่มือสาธิตและกู้คืน](demo-and-recovery-th.md) · [รายงานส่งอาจารย์](instructor-report-th.md)

## กติกาทำงานทีละ Commit

1. เริ่มจากตรวจ branch/status/log และอ่านโค้ดล่าสุด หาก hash เปลี่ยนให้เทียบกับงานในตารางแล้วบันทึกว่ารายการใดเสร็จแล้ว
2. ทำเฉพาะรายการที่ผู้ใช้เลือก พร้อม test ที่จับ regression ของงานนั้น ใช้ public schema/engine/repository เดิมเมื่อพฤติกรรมตรงกัน
3. migration เดิม 0001–0010 มี checksum เพิ่มไฟล์ถัดไปเมื่อจำเป็น แยก Console ledger จาก catalog
4. อัปเดตสถานะในเอกสารนี้และรายงานไทยจาก [แม่แบบ](../progress/commit-report-template-th.md) พร้อมผลจริง ห้ามเติมผล tests/database/model ที่ยังไม่ได้รัน
5. ถ้ารายงานจะอยู่ใน commit เดียวกับโค้ด ให้ระบุ parent hash และชื่อชุดงานก่อนสร้าง commit ดู final hash ด้วย git log หลัง commit แทนการแก้เอกสารเพื่อใส่ hash ของตัวมันเองวนซ้ำ
6. เมื่อผ่านแล้วสรุป diff, test, demo และงานถัดไป รอคำสั่งผู้ใช้เพื่อเริ่มชุดต่อไป การสร้าง Git commit หรือ push ทำตามคำสั่งเฉพาะที่ได้รับในรอบนั้น
7. ทุก API เพิ่ม schema/DTO และ error states ก่อนเชื่อม Frontend ใช้ sample data เฉพาะ fixture/preview/stories ที่ระบุชัด
8. งานที่ต้องใช้ source/server/database จริงและยังขาดข้อมูล ให้บันทึกเงื่อนไขที่ต้องการ แล้วทำงานที่ไม่พึ่งส่วนนั้นตาม dependency

สถานะปัจจุบัน: [Commit 30](../progress/commit-30.md) อยู่ใน Git ที่ `b9eaf3e`, [Commit 31](../progress/commit-31.md) ที่ `f56d632`, [Commit 32](../progress/commit-32.md) ที่ `8a84876`, [Commit 33](../progress/commit-33.md) ที่ `b9ae4f9`, [Commit 34](../progress/commit-34.md) ที่ `b579902`, [Commit 35](../progress/commit-35.md) ที่ `bb9fcec`, [Commit 36](../progress/commit-36.md) ที่ `ce88345`, [Commit 37](../progress/commit-37.md) ที่ `ba07e47`, [Commit 38](../progress/commit-38.md) ที่ `4e1b6c2`, [Commit 39](../progress/commit-39.md) ที่ `5267641`, [Commit 40](../progress/commit-40.md) ที่ `efa1b11`, [Commit 41](../progress/commit-41.md) ที่ `3e799e8`, [Commit 42](../progress/commit-42.md) ที่ `9718c7c`, [Commit 43](../progress/commit-43.md) ที่ `438aa71`, [Commit 44](../progress/commit-44.md) ที่ `b13bb9e`, [Commit 45](../progress/commit-45.md) ที่ `5d5c5e6`, [Commit 46](../progress/commit-46.md) ที่ `623499b`, [Commit 47](../progress/commit-47.md) ที่ `fe49b7d`, [Commit 48](../progress/commit-48.md) ที่ `490c605`, [Commit 49](../progress/commit-49.md) ที่ `1cc0428`, [Commit 50](../progress/commit-50.md) ที่ `e7a95e2`, [Commit 51](../progress/commit-51.md) ที่ `002f67c`, [Commit 52](../progress/commit-52.md) ที่ `18c52f8`, [Commit 53](../progress/commit-53.md) ที่ `e28fc34`, [Commit 54](../progress/commit-54.md) ที่ `5573b4c`, [Commit 55](../progress/commit-55.md) ที่ `894b5be`, [Commit 56](../progress/commit-56.md) ที่ `42890d9`, [Commit 57](../progress/commit-57.md) ที่ `94a2bae`, [Commit 58](../progress/commit-58.md) ที่ `bb2fd62`, [Commit 59](../progress/commit-59.md) ที่ `2374eca`, [Commit 60](../progress/commit-60.md) ที่ `544fd08`, [Commit 61](../progress/commit-61.md) ที่ `5b3942e` และ [Commit 62](../progress/commit-62.md) ที่ `1eca698` · [Commit 63](../progress/commit-63.md) พร้อม review ชุดส่งมอบ
