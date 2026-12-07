# ภาพรวมโครงการ

โครงการแยกเป็นสองระบบที่พัฒนาและ deploy ได้แยกกัน:

| ระบบ | หน้าที่ | Stack | คู่มือ |
|---|---|---|---|
| LINE | รับ webhook, จัดคิวสนทนา, เรียก AI, ส่ง LINE และส่งต่อเจ้าหน้าที่ | Python, FastAPI, procrastinate, PostgreSQL, MinIO | [Line-System](../Line-System/README.md) |
| Search | ตรวจเงื่อนไขสินค้า, ค้นหาแบบ keyword/hybrid และคืนรายละเอียดสินค้า | Node.js, TypeScript, Fastify, PostgreSQL/pgvector | [Search-System](../Search-System/README.md) |

## ขอบเขตการเชื่อมต่อ

Search เปิด `POST /api/search` และ `GET /api/products/:article_id` โดยใช้ Bearer token ระบบสนทนาต้องเรียกตาม [สัญญา API](../Search-System/docs/integration-handoff.md) และจัดการผลลัพธ์ เช่น `needs_clarification`, `no_matches` และ `search_unavailable`

นี่คือขอบเขต API สำหรับการเชื่อมต่อ ไม่ใช่การยืนยันว่าโค้ด LINE ปัจจุบันเรียก Search API แล้ว การจัดโฟลเดอร์ครั้งนี้ไม่เพิ่ม business logic หรือเปลี่ยนพฤติกรรมการตอบ LINE

## สิ่งที่ต้องแยกไว้

- dependencies: `uv.lock` ของ LINE และ `package-lock.json` ของ Search
- `.env` และ credentials ของแต่ละระบบ
- migrations: LINE ใช้ dbmate; Search ใช้ migration runner ของตัวเอง
- ฐานข้อมูลและ roles: ไม่ใช้บัญชีหรือ schema ร่วมโดยอัตโนมัติ
- Docker stacks: LINE มี PostgreSQL ของตัวเอง; Search ตั้งค่าใช้ฐาน catalog บน host และ embedding ตามคู่มือเดิม

## อ่านต่อ

- [โครงสร้างใหม่และการย้ายจาก main เดิม](repository-layout.md)
- [เอกสาร LINE](../Line-System/docs/Line_ai_bot.md)
- [เอกสาร Search API](../Search-System/docs/tool-api.md)
