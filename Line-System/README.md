# ระบบ LINE OA และ AI orchestrator

ระบบ Python/FastAPI รับ webhook จาก LINE ประมวลผลผ่าน worker และส่งคำตอบหรือส่งต่อพนักงาน ใช้ PostgreSQL, procrastinate และ MinIO

> ย้ายจากราก repository มาอยู่ `Line-System/` โดยคงโครงภายในเดิม โค้ด Node เก่าใน `src/`, `dev/`, `test/` และ `deploy/ecosystem.config.js` เก็บไว้อ้างอิง ไม่ใช่ Search API

## เริ่มพัฒนา

รันทุกคำสั่งจากโฟลเดอร์ `Line-System/` ใช้ Python 3.12 และ uv:

```bash
cd Line-System
uv sync --frozen
cp .env.example .env
```

คัดลอก `.env.example` เฉพาะเมื่อยังไม่มี `.env` แล้วตั้งค่าฐานข้อมูล, LINE และ AI ตามคู่มือ ห้ามทับ secret เดิมหรือ commit `.env`

```bash
uv run pytest
uv run ruff check .
```

เทสต์ integration ฐานข้อมูลต้องตั้ง `TEST_DATABASE_URL` ไปยังฐานทดสอบแยกเท่านั้น เทสต์เหล่านี้สร้างและล้างข้อมูลได้

## Docker

หลังตั้งค่าตาม [คู่มือทดสอบ deployment](docs/test-deploy.md):

```bash
docker compose up --build -d
```

คำสั่งนี้เริ่ม PostgreSQL และรัน migrations ของระบบ LINE ด้วย ไม่ใช่คำสั่งตรวจโค้ดอย่างเดียว ก่อนย้าย deployment เดิมให้อ่าน [ข้อควรระวังเรื่อง path และ volumes](../docs/repository-layout.md)

## โครงสร้าง

| โฟลเดอร์/ไฟล์ | หน้าที่ |
|---|---|
| `app/` | FastAPI, pipeline, repositories, services และ worker |
| `tests/` | เทสต์ Python |
| `migrations/` | migrations ของ LINE รันด้วย dbmate |
| `prompts/` | system prompt และกฎภาษาไทย |
| `docs/` | สถาปัตยกรรมและคู่มือเฉพาะระบบ LINE |
| `deploy/backup/` | สำรองและซ้อมกู้ฐานข้อมูล LINE |
| `src/`, `dev/`, `test/` | โครง Node เก่า เก็บอ้างอิงเท่านั้น |
| `pyproject.toml`, `uv.lock` | dependencies และเครื่องมือ Python |
| `Dockerfile`, `docker-compose.yml` | deployment เฉพาะระบบ LINE |

## เอกสารหลัก

- [กติกาของระบบ](CLAUDE.md)
- [สถาปัตยกรรมหลัก](docs/Line_ai_bot.md)
- [แผนและสัญญาระหว่างโมดูล](docs/PLAN.md)
- [แผนผังไฟล์](filemap.md)
- [README แบบเก่าที่เก็บไว้](README-legacy.md)
- [สัญญา Search API](../Search-System/docs/integration-handoff.md)

การย้ายโฟลเดอร์ไม่ได้เชื่อม pipeline กับ Search API ให้อัตโนมัติ และไม่เปลี่ยนฐานข้อมูลของทั้งสองระบบ
