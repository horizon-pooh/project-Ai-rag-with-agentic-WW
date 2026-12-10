# ระบบค้นหาสินค้า

รับ JSON จากระบบสนทนา แล้วใช้ PostgreSQL เลือกหมวด ตรวจตัวกรอง และค้นสินค้า ใช้ Node.js, TypeScript, Fastify และ `pg`

ลำดับการทำงาน: ตรวจคำขอ → หาหมวด → ตรวจสเปก/แบรนด์/ฟีเจอร์ → ค้นและจัดอันดับใน SQL → คืนข้อมูลสินค้า

ระบบอ่านเฉพาะสินค้าที่เผยแพร่ ผลตรงเงื่อนไขมาก่อนผลใกล้เคียง พร้อมบอกเงื่อนไขที่ไม่ตรง ข้อมูลจำลองยังมี `is_mock` และ `mock_notice`

จัดอันดับได้ทั้ง keyword และ hybrid แบบ RRF เมื่อเปิดใช้และเวกเตอร์ในขอบเขตครบ รวมอันดับทั้งผลตรงและ alternatives โดยให้ผลตรงมาก่อนและระบุเงื่อนไขที่ไม่ตรง

## เริ่มใช้งาน

รันคำสั่งในโฟลเดอร์ `Search-System` แก้ค่าที่ `.env` ไฟล์เดียวทั้ง API, Console และคำสั่ง CLI หากยังไม่มีให้คัดลอกจาก [`.env.example`](.env.example) และตั้งสิทธิ์ `600` บน BPLUTONIX ใช้แม่แบบเดียวกันกับค่าของเครื่องนั้น แล้วสร้างไฟล์ mount แยกตามบริการด้วย `server:configure` ตาม [คู่มือ Docker](docs/docker-deployment.md)

```bash
npm ci
npm run db:check
npm run dev
```

พัฒนาบน Mac ต้องเปิด SSH tunnel ไปฐานก่อน รหัสผ่านและ token เก็บในไฟล์ `.env` ส่วนตัวนอก Git

ถ้าย้ายจากชุดไฟล์เดิม ให้สำรอง `.env` แล้วเติมค่าจาก `.env.*.local` ลงในไฟล์หลักโดยคงชื่อเดิม ยกเว้น `SEARCH_API_TOKEN` จากไฟล์ peer ให้ย้ายเป็น `SEARCH_PEER_API_TOKEN` ค่า DB และโมเดลอาจต่างกันระหว่าง Mac กับ BPLUTONIX แม้ใช้ชื่อคีย์และแม่แบบเดียวกัน

## API

- `GET /health` ตรวจว่าโปรแกรมทำงาน
- `POST /api/search` ค้นสินค้าด้วย JSON
- `GET /api/products/:article_id` อ่านรายละเอียดสินค้า

สองเส้นทางสินค้าใช้ `Authorization: Bearer <token>` ดูรูปแบบใน [คู่มือ API](docs/tool-api.md)

## เวกเตอร์

บนเซิร์ฟเวอร์เปิด API และโมเดล Qwen ด้วย Docker Compose ชุดเดียวกัน โดยคง PostgreSQL ไว้บน host ดูขั้นตอนย้ายระบบและตรวจ GPU ในคู่มือ Docker ส่วนการพัฒนาบน Mac ต้องเปิด tunnel ของโมเดลด้วย

- [เปิดโมเดล](docs/embedding-provider.md)
- [สร้างเวกเตอร์ทีละชุด](docs/embedding-backfill.md)
- [ใช้เวกเตอร์ช่วยหาหมวด](docs/category-semantic-resolution.md)
- [รวมอันดับสินค้าแบบ RRF](docs/product-hybrid-search.md)
- [แคชคำค้นและ fallback](docs/query-embedding-cache.md)
- [ประเมินผลค้นหา](docs/search-evaluation.md)
- [ผลประเมินชุดปัจจุบัน](docs/search-evaluation-results.md)
- [วัดความเร็วและตรวจสิทธิ์](docs/search-performance.md)
- [ผลวัดรอบปัจจุบัน](docs/search-performance-results.md)
- [Docker สำหรับ API + embedding และ rollback](docs/docker-deployment.md)
- [Docker Compose สำหรับ Console ในเครื่องทดสอบ](docs/console-compose-local.md)
- [คู่มือสาธิตและกู้คืน Search Dev Console](docs/dev-console/demo-and-recovery-th.md)
- [รายงาน Search Dev Console ส่งอาจารย์](docs/dev-console/instructor-report-th.md)
- [ส่งต่อให้ระบบสนทนา](docs/integration-handoff.md)

## ตรวจโค้ด

```bash
npm run typecheck
npm run build
npm test
npm run test:docker
```

การแก้ฐานใช้ migration ตามลำดับ ตรวจ `npm run db:migrate:plan` ก่อนเสมอ และไม่แก้ไฟล์ SQL ที่เคยรันแล้ว
