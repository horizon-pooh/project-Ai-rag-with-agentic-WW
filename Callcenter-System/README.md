# Callcenter-System

ระบบแชท LINE OA ต่อสาขา: ลูกค้าคุยกับผู้ช่วย AI ได้ทันที และกด "ติดต่อพนักงาน" เพื่อเปิดตั๋วให้เจ้าหน้าที่รับเรื่องผ่านเว็บ (call center)

- AI ตอบจากบริการที่พูดรูปแบบ **OpenAI chat completions** ได้ทุกตัว (RAG, agent, local model, hosted API) ต่อที่ `app/ai/client.py` ตัวเดียว
- รายการสินค้าในคำตอบ (markdown) ถูกแปลงเป็นการ์ด LINE Flex แบบเลื่อนได้ และตารางเปรียบเทียบสเปก
- ข้อมูลลูกค้า (ชื่อ เบอร์โทร) เข้ารหัส AES-256-GCM ในฐานข้อมูล ข้อความที่ส่งให้ AI ปิดเบอร์ อีเมล เลขบัตร ไลน์ไอดีก่อนเสมอ (PDPA)
- รูปและไฟล์ของลูกค้าไม่ถูกเก็บ เก็บแค่ลิงก์ เปิดดูผ่าน LINE ตอนเจ้าหน้าที่กดดู

## สถาปัตยกรรม

```text
LINE ──webhook──► ① Webhook Receiver ──► ② Core API (internal :8100)
                   ตรวจลายเซ็น LINE          │  เก็บ event ลงคิว (PostgreSQL)
                                            ▼
                                      ② Worker ──► AI (OpenAI-compatible)
                                            │
                                            ▼
                                      ④ LINE Gateway ──► LINE Messaging API
                                         (ถือ access token ตัวเดียว)

เจ้าหน้าที่ ──► ⑤ Call Center Web (:8500) ──/api──► ② Core API (staff API :8001)
```

| ส่วน | โฟลเดอร์ | รัน |
|---|---|---|
| ① Webhook Receiver | `webhook_receiver/` | `python -m webhook_receiver.main` |
| ② Core API (staff API + internal) | `app/` | `python -m app.main` |
| ② Worker (ตอบลูกค้า, เรียก AI) | `app/worker.py` | `python -m app.worker` |
| ④ LINE Gateway | `line_gateway/` | `python -m line_gateway.main` |
| ⑤ Call Center Web | `frontend/` + `web/` (React + Vite) | `python -m frontend.main` |
| ฐานข้อมูล | `migrations/` (PostgreSQL 16) | `python scripts/migrate.py` |
| Rich menu ของ OA | `assets/richmenu/` | ดู README ในโฟลเดอร์ |

## โครงสร้างโค้ด

```text
app/
  ai/            client.py (เรียก AI), prompt.py (system prompt + ประวัติแชท),
                 answer_format.py (markdown → สินค้า/ตาราง), images.py (ส่งรูปลูกค้าให้ AI), slots.py (จำกัดคำขอพร้อมกัน)
  api/           staff/ (API ของเว็บเจ้าหน้าที่), internal.py (รับ event จาก ①)
  auth/          ldap.py (login ด้วย AD), throttle.py (กันเดารหัสผ่าน)
  line/          product_cards.py (การ์ด Flex), commands.py (ปุ่มเมนู), replies.py
  privacy/       crypto.py (เข้ารหัส), redact.py (ปิดข้อมูลส่วนตัวก่อนส่ง AI), phone.py
  repositories/  SQL ของแต่ละตาราง
  services/      customer_flow.py (ลำดับการตอบลูกค้า), staff_tickets.py, ticket_sweeper.py, media.py ...
  worker.py      คิวงาน: ดึง event, เรียก AI, ส่งข้อความ
webhook_receiver/  ①
line_gateway/      ④
frontend/          ⑤ (เสิร์ฟ web/dist และส่งต่อ /api)
web/               หน้าเว็บเจ้าหน้าที่ (React + TypeScript)
migrations/        SQL 0001-0019 รันตามลำดับ
scripts/           migrate, gen_pii_keys, grant_role, seed_test_branch, erase_customer, ai_probe
```

## ติดตั้งและรัน (เครื่องพัฒนา)

ต้องมี Python 3.12+, PostgreSQL 16, Node.js 20.19+

```bash
pip install -e .                       # หรือ pip install fastapi uvicorn "psycopg[binary]" psycopg-pool httpx python-dotenv cryptography
cp .env.example .env                   # แล้วแก้ค่า DATABASE_URL, LINE, AI
python scripts/gen_pii_keys.py         # คัดลอกผลลัพธ์ลง .env
python scripts/migrate.py              # สร้างตาราง
python scripts/seed_test_branch.py     # สร้างสาขาทดสอบ "test" (ใส่ LINE_CHANNEL_*__TEST ใน .env)

cd web && npm install && npm run build && cd ..

python -m line_gateway.main            # ④ แต่ละตัวรันคนละหน้าต่าง
python -m app.main                     # ②
python -m app.worker                   # ② worker
python -m webhook_receiver.main        # ①  (ตั้ง Webhook URL ของ OA ให้ชี้มาที่นี่ผ่าน HTTPS)
python -m frontend.main                # ⑤  เปิด http://127.0.0.1:8500
```

แอดมินคนแรก: `python scripts/grant_role.py EXAMPLE\somchai admin`

## ต่อ AI ตัวใหม่

ตั้งใน `.env`:

```ini
AI_BASE_URL=http://127.0.0.1:8080/v1   # ปลายทางที่มี POST /chat/completions
AI_MODEL=<ชื่อโมเดล>
AI_API_KEY=<ถ้ามี>
```

ตรวจว่าต่อได้: `python scripts/ai_probe.py "ขอพัดลมตั้งพื้นราคาไม่เกิน 2000"`

ระบบส่ง `{"model", "messages"}` (system prompt จาก `app/ai/prompt.py` + ประวัติแชทที่ปิดข้อมูลส่วนตัวแล้ว) และอ่าน `choices[0].message.content` กลับมา ไม่ส่ง `tools` ถ้า AI ของคุณเป็น agent ที่ค้นสินค้าเอง (RAG) ให้ตอบเป็น markdown แบบนี้ ระบบจะทำเป็นการ์ดให้:

```markdown
### 1. พัดลมตั้งพื้น 16 นิ้ว รุ่น P16M1
![รูป](https://shop.example.com/images/1253778.jpg)
- แบรนด์: HATARI
- รหัสสินค้า: 1253778
- ราคาโปรโมชัน: ฿1,790
- ราคาปกติ: ฿2,890
- ลิงก์สินค้า: [ดูรายละเอียด](https://shop.example.com/p/1253778)

**คำถามแนะนำ**
- ตัวไหนประหยัดไฟกว่ากัน
```

รูปและปุ่มลิงก์จะแสดงเฉพาะ URL ที่อยู่บน `SHOP_HOST` (ตั้งใน `.env`) รูปแบบที่อ่านได้ทั้งหมดดูที่หัวไฟล์ `app/ai/answer_format.py` ชื่อร้านบนการ์ดแก้ที่ `BRAND_NAME` ใน `app/line/product_cards.py`

## Login เจ้าหน้าที่

ตอนนี้ใช้ Active Directory (`app/auth/ldap.py` เรียก `ad_login.ps1` จึงรันได้บน Windows เท่านั้น) ตั้งโดเมนใน `.env` (`LDAP_HOST_<KEY>`, `LDAP_DOMAIN_<KEY>`) ถ้าไม่มี AD จะ login ไม่ได้ ระบบบัญชีในตัว (username + รหัสผ่านเก็บแบบ hash) เป็นงานถัดไป

## หมายเหตุ

- ความเห็นในโค้ดอ้างหัวข้อ `DESIGN §…`, `STRUCTURE_UX …` และรหัส test case (เช่น `CT-23`, `W-12`) ของเอกสารออกแบบชุดเดิม ซึ่งไม่ได้นำมาในโฟลเดอร์นี้
- ค่าที่เขียนว่า "chosen" ในโค้ดเป็นค่าที่เลือกไว้ ยังไม่ได้วัดจริง ควรปรับจากการทดสอบโหลดบนเครื่องจริง
