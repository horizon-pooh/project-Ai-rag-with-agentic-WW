# Search-System Dev Console

โครงหน้า Dev Console แบบ React + TypeScript + Vite แยก `package.json` และ lockfile จาก Backend ใช้ Node.js 24

## รันแบบ local

ใช้ฐาน `search_console` **ทดสอบ** ตาม [คู่มือ Console Auth](../docs/console-auth.md) รัน migration และสร้างบัญชีแอดมิน แล้วตั้ง `CONSOLE_DATABASE_ENABLED=true` และ `CONSOLE_ORIGIN=http://127.0.0.1:5173` (ไม่มี `/` ต่อท้าย) ใน `.env` ของ `Search-System/` จากนั้นรัน Backend โดยปิดการเชื่อมฐานสินค้า:

```bash
HOST=127.0.0.1 PORT=3000 DATA_SOURCE=mock SEARCH_API_ENABLED=false \
  node --import tsx src/server.ts
```

จาก `Search-System/` เปิดอีก terminal สำหรับ frontend:

```bash
cd frontend
npm ci
npm run dev
```

เปิด `http://127.0.0.1:5173/console/` โดยใช้ `127.0.0.1` ให้ตรงกับ origin Vite จะส่งเฉพาะ `/admin/api/v1` ไป Backend local ที่พอร์ต 3000 ตั้งค่า backend จากไฟล์ส่วนตัวเท่านั้น ไม่ส่ง credentials เข้า Vite และไม่ต้องเปิดเซิร์ฟเวอร์จริง หาก Backend ยังไม่พร้อม หน้า Console จะไม่เปิดเมนูและจะแสดงปุ่ม **ตรวจอีกครั้ง**

## โครงสร้าง `src/`

| ตำแหน่ง | หน้าที่ |
|---|---|
| `main.tsx` | จุดเริ่ม React |
| `app/` | routing, navigation และ shell |
| `features/` | หน้าจอและ API client ของแต่ละฟีเจอร์: auth, aliases, catalog, configuration, monitoring, search และ transformation |
| `shared/` | UI ใช้ร่วมกัน, ภาษา, การอ่านสถานะ API และ styles |

## เมนูและเส้นทาง

| กลุ่ม | หน้าและ path ภายใต้ `/console` |
|---|---|
| Monitor | Overview & System Health (`/overview`), System Logs (`/logs`) |
| Search | Playground (`/playground`), Requests (`/requests`) |
| Data | Products & Categories (`/catalog`), Transformation (`/transformation`), Aliases (`/aliases`) |
| System | Configuration (`/configuration`) |

`/login` ใช้บัญชีผู้ดูแลจาก Backend จริง Deep link จะรอการตรวจ session ก่อนแสดงหน้า เมื่อ session หมดอายุ ให้ล็อกอินใหม่เพื่อกลับหน้าเดิม ไม่มีการส่ง mutation ซ้ำให้อัตโนมัติ การออกจากระบบด้วยตัวเองจะล้าง draft/filter และกลับ `/login` การเสิร์ฟ SPA ผ่าน Fastify ใน production เป็นงานของ Commit 61

- สลับ EN/TH ได้จากแถบบนหรือหน้าทางเข้า ภาษาจะคงอยู่หลัง reload
- Draft JSON และ draft filter คงอยู่ในหน่วยความจำขณะสลับภาษา/เปลี่ยนหน้า และเมื่อบัญชีเดิมล็อกอินใหม่หลังหมดอายุ ไม่ถูกส่งหรือบันทึกหลัง reload
- ขนาด ≥1200px ใช้ Sidebar เต็ม; 768–1199px ใช้ rail พร้อมปุ่มเปิดเมนู; ต่ำกว่า 768px ใช้ drawer และคอลัมน์เดียว ปิด drawer ด้วย Escape ได้
- หน้าที่ไม่มี API adapter แสดง **Unavailable** ไม่แสดงข้อมูลจำลองเหมือนข้อมูลจริง `api-resource.ts` แยก Loading สำหรับ loader ที่กำลังทำงานและคืน Unavailable เมื่อเรียกไม่สำเร็จ

### Overview & System Health

หน้า `/console/overview` อ่าน readiness จาก `/status` และตัวชี้วัด 60 นาทีจาก `/metrics` ตาม [Console Monitoring API](../docs/console-monitoring.md) ปุ่มรีเฟรชอ่านทั้งสองส่วน ส่วน SSE ใช้แจ้งให้โหลด metrics ใหม่และแสดงการเชื่อมต่อแยกจาก readiness

- **Last known / ข้อมูลล่าสุดที่อ่านได้** คือ snapshot เดิมเมื่อการอ่านครั้งล่าสุดล้มเหลว ส่วน **Unknown / ไม่ทราบ** หมายถึงยังอ่าน snapshot ไม่สำเร็จ เลข `0` ใช้เมื่อ backend ตอบสำเร็จและไม่มีรายการ
- `p95` แสดงช่วงของ bucket ที่ API รายงาน กราฟรวมจำนวนคำขอที่บันทึกได้ต่อ 5 นาที Worker แสดง **Unknown** เพราะ API ยังไม่มีสถานะส่วนนี้
- คำสั่ง local ด้านบนปิด Public Search ดังนั้น stream จะแสดง **Disabled** และ metrics จะมาจากประวัติที่มีอยู่ในฐานทดสอบเท่านั้น หากต้องการสาธิตข้อมูลเข้าใหม่ ให้เปิด Public Search ด้วย mock catalog และ token สำหรับทดสอบบน loopback

### System Logs

จาก Overview เลือก **เปิดเหตุการณ์** เพื่อดูรายการล่าสุดที่ระบุด้วย Request ID เดิม หรือเปิด `/console/logs` เพื่อกรองตาม Request ID, Route, Outcome และ HTTP status ค่าตัวกรองที่ใช้ ตำแหน่งหน้า และเหตุการณ์ที่เลือกอยู่ใน URL จึงกลับมาเปิดหลังเข้าสู่ระบบอีกครั้งได้

หน้าล่าสุดใช้ SSE เป็นสัญญาณให้อ่านรายการที่ผ่านตัวกรองใหม่ กด **พักการอัปเดต** เพื่อหยุด live updates หรือ **รีเฟรชรายการ** เพื่ออ่านใหม่ด้วยตนเอง หน้ารายการเก่าจะไม่เลื่อนเมื่อมีคำขอใหม่

รายละเอียดมี Summary, Incoming Payload, Response & Error และ Related Events ดูได้เฉพาะสรุปที่ Backend อนุญาต หากไม่มีสรุปจะแสดงว่าไม่ได้บันทึก; ถ้าหาเหตุการณ์ไม่พบจะระบุว่าอาจพ้น retention หรือไม่เคยบันทึก API ชุดนี้ไม่มี payload ดิบ สถานะ `truncated` แยก หรือเหตุการณ์ย่อยของคำขอ

### Playground

เปิด `/console/playground` เพื่อโหลดตัวอย่างจาก OpenAPI หรือแก้ JSON โดยตรง แล้วกด **ส่งคำขอ** เมื่อต้องการรัน ระบบแสดง HTTP status, Search outcome, Response JSON และ Request ID คู่กับ **JSON ที่ส่ง** แม้แก้ draft ต่อหลังส่งแล้ว ถ้า JSON ผิดรูปแบบ draft จะอยู่ครบและจะไม่เรียก API ส่วนข้อผิดพลาดตามสัญญา Search จะแสดงใน response viewer

ใช้ Console session ของ origin เดียวกัน หากเซสชันหมดอายุ ให้เข้าสู่ระบบใหม่และกดส่งเองอีกครั้ง บัญชีเดิมจะได้ draft เดิมกลับมา การรีโหลดจะล้าง draft ในแท็บ ดู [API และวิธีทดสอบ](../docs/console-playground.md) คำสั่ง local ที่ปิด Search ยังอ่าน reference ได้ แต่ส่งแล้วจะได้ `503 search_disabled`

### Requests

จาก **System Logs** หรือผลตอบกลับใน **Playground** กด **เปิดรายละเอียดคำขอ** เพื่อเปิด Request ID เดิมใน `/console/requests` หรือเลือกจากรายการประวัติและใช้ตัวกรอง/การแบ่งหน้า แท็บ Pipeline แสดงเวลาที่บันทึกไว้และ engine/fallback; Ranking แสดง keyword, vector, RRF และหลักฐาน `eq` จาก [Trace API](../docs/console-search-trace.md) หากข้อมูลไม่มี จะแยก **ไม่ได้บันทึก**, **ไม่เกี่ยวข้อง**, ประวัติหมดอายุ/ไม่พบ และกรณีอ่านไม่ได้

**เปิดเป็นฉบับร่างใน Playground** คืน JSON จริงได้สำหรับคำขอ Playground ล่าสุดที่รับผลแล้วและยังอยู่ในแท็บของบัญชีเดิม สำหรับรายการอื่นจะเปิด JSON เริ่มต้นและแจ้งว่าไม่มีต้นฉบับ หากมี draft ที่ต่างกันจะถามก่อนแทนที่ ทั้งสองกรณีต้องกด **ส่งคำขอ** เอง

### Products & Categories

ที่ `/console/catalog` สลับมุมมองสินค้าและหมวดได้ เลือกหมวดแล้วกด **ดูสินค้า** เพื่อใช้ขอบเขตหมวดนั้นและเปิดรวมหมวดย่อยเมื่อหมวดมีลูก ตัวกรองรหัสแบรนด์และราคาที่ตั้งไว้จะคงเดิม ลิงก์รายละเอียดและปุ่ม **กลับรายการ** เก็บตัวกรองกับหน้าปัจจุบันใน URL

ข้อมูลแต่ละรายการแยกเป็นสรุป เอกสารค้นหา และสถานะ Embedding สต็อก `0`, สเปก `false`, ค่าที่ไม่ทราบ และเอกสารที่ยังไม่มีจะแสดงต่างกัน ใช้ [Catalog API](../docs/console-catalog.md) กับฐานสินค้า **ทดสอบ** ที่ apply migration `0011` แล้ว (คำสั่ง local ที่ใช้ `DATA_SOURCE=mock` ยังเปิดหน้านี้ได้ แต่ Catalog API จะรายงานว่าไม่พร้อมใช้งาน)

### Transformation: Sync, Transform, Jobs และ Embeddings

- **ซิงก์ราคา** (`/console/transformation?step=sync`): เลือก [ไฟล์ราคาสาธิต](../tests/fixtures/sync-price-demo.json) หรือวาง JSON กด **ตรวจตัวอย่างการเปลี่ยนแปลง** เพื่อดูราคาเดิมและราคาที่เสนอ จากนั้นกด **ยืนยันอัปเดตราคา** เมื่อตรวจครบ ดูการเปิดใช้ API ใน [คู่มือ Sync ราคา](../docs/console-price-sync.md)
- **แปลงเอกสาร** (`/console/transformation?step=transform`): กรอกรหัสสินค้า เช่น `100000, 100001` ตรวจตัวอย่าง แล้วเปิดรายละเอียดเพื่อดูข้อมูลต้นทาง ฟิลด์ที่ใช้สร้างเอกสาร และเอกสารเดิม/ใหม่พร้อม hash **ยืนยันอัปเดตเอกสาร** เมื่อพร้อม ตาม [คู่มือ Transform](../docs/console-document-transform.md)
- การแก้ไฟล์หรือรหัสสินค้าจะล้าง Preview เดิม และหลังยืนยันจะเห็นจำนวนรายการที่บันทึกกับ Request ID ผลยังอยู่เมื่อสลับแท็บในหน้า Transformation จนกว่าจะเริ่มตรวจใหม่หรือรีโหลด

ไปที่ `/console/transformation?step=embeddings` กรอก Model ID, Configuration hash และ Artifact SHA-256 จากโปรไฟล์ที่ลงทะเบียน แล้วตั้งขอบเขตและงบ กด **ตรวจการตั้งค่า dry-run** และ **ยืนยันและเข้าคิว dry-run** เมื่อคิวตอบรับ แท็บ **งาน** จะเปิด Job ID ที่ได้รับโดยอัตโนมัติ ลิงก์ `?step=jobs&jobId=…` ใช้กลับมาดู checkpoint, attempts และ events ได้หลังรีโหลด

เมื่อ dry-run เสร็จและพบเอกสารเข้าเกณฑ์ กด **ตรวจงานเขียนเวกเตอร์** แล้วจึงยืนยัน งานเขียนจะได้ Job ID แยกและใช้ขอบเขต โปรไฟล์ และงบจาก dry-run เดิม ในแท็บงาน การขอยกเลิกจะแสดงสถานะรอ worker ยืนยัน ส่วน **ทำต่อ** ใช้กับงานที่หยุดกลางคัน และ **ลองอีกครั้ง** ใช้กับงานที่ล้มเหลว จำนวนเอกสารทั้งหมดจะแสดงว่าไม่ทราบเมื่อ API ไม่มีข้อมูล

การรันงานจริงในเครื่องต้องใช้ฐาน Console ทดสอบที่ apply migration `0007` แล้ว และ worker ที่เปิด Embedding ตาม [คู่มือ Jobs API](../docs/console-jobs.md)

### Aliases

เปิด **ชื่อเรียก** ที่ `/console/aliases` แล้วระบุรหัสหมวด หรือระบุรหัสหมวดพร้อมรหัสสเปก ลิงก์ **จัดการชื่อเรียก** ในรายละเอียดหมวดและสเปกจากหน้า Products & Categories จะเปิดขอบเขตให้โดยตรง

ชื่อเดิมอ่านได้อย่างเดียว ส่วนชื่อที่ผู้ดูแลเพิ่มสามารถ **เพิ่ม → แก้ → ปิดใช้งาน** และเปิด **ประวัติชื่อเรียก** เพื่อดูแต่ละรุ่นและ Request ID ถ้าชื่อซ้ำ ข้อความที่พิมพ์จะยังอยู่ ถ้ามีการแก้จากอีกแท็บ ให้ตรวจค่าล่าสุด กด **ใช้รุ่นล่าสุดกับข้อความที่พิมพ์ไว้** แล้วจึงบันทึกอีกครั้ง การบันทึกชื่อเรียกไม่เริ่ม Embedding ดูการตั้งค่าฐานทดสอบใน [คู่มือ Aliases API](../docs/console-aliases.md)

### Configuration

เปิด `/console/configuration` เพื่อดูค่าที่ API ใช้จริงและประวัติเวอร์ชัน ในแท็บ **ฐานข้อมูลและการเชื่อมต่อ** หรือ **Embedding และแคช** ให้เปิดฉบับร่างแล้วแก้จำนวน connection, TTL หรือจำนวนรายการในแคช จากนั้นไปที่ **เวอร์ชันและการเปิดใช้** เพื่อตรวจ diff และ validate ก่อนทบทวนและยืนยันการเปิดใช้

หน้าสถานะแยกเวอร์ชันที่เปิดใช้ ค่าที่ API ใช้จริง ฉบับร่าง และเวอร์ชันที่รอ เมื่อเปลี่ยนขนาด pool ผู้ดูแลต้อง restart API เอง การเรียกคืนเวอร์ชันจะเปิดฉบับร่างใหม่ให้ตรวจอีกครั้ง ดู [คู่มือ Configuration API](../docs/console-configuration.md) สำหรับเงื่อนไขของฐานทดสอบและ worker

## ตรวจและสาธิต

ถ้าต้องการเปิดหน้า build จาก Fastify โดยตรง ให้ติดตั้ง dependencies ของ Backend และ Frontend แล้วรัน `npm run build:console` จาก `Search-System/` ตั้ง `CONSOLE_WEB_ENABLED=true` คู่กับ Console database และ `CONSOLE_ORIGIN` ที่ตรงกับ origin ของ Fastify แล้วเปิด `/console/` วิธี Compose เปิดใช้งานหน้าเว็บให้อยู่แล้ว ดู [การรันในเครื่องและ HTTPS](../docs/console-compose-local.md)

```bash
npm run typecheck
npm test
npm run build
```

ลองเปิด `/console/playground` ก่อนล็อกอิน หลังเข้าสู่ระบบจะกลับไปที่ Playground พิมพ์ JSON แล้วสลับภาษา ย่อจอเหลือ 390px และเลือกออกจากระบบใน drawer `dist/` คือไฟล์สำหรับ deploy ภายหลัง ไม่ต้อง commit
