# project-Ai-rag-with-agentic-WW

โครงงานชั้นปีที่ 4 มหาวิทยาลัยธุรกิจบัณฑิตย์: ระบบสนทนา AI ร่วมกับ RAG และระบบค้นหาสินค้า

## โครงสร้าง

```text
.
├── Line-System/       # LINE OA, AI orchestrator และ worker (Python)
├── Search-System/     # Search API และ embedding (TypeScript)
├── Callcenter-System/ # LINE OA หลายสาขา + เว็บเจ้าหน้าที่ call center, AI แบบ OpenAI-compatible (Python + React)
├── docs/              # ภาพรวมและแนวทางเชื่อมสองระบบ
└── README.md
```

แต่ละระบบมี dependencies, `.env`, tests, migrations และ Docker ของตัวเอง รันคำสั่งจากโฟลเดอร์ของระบบนั้น ไม่รวมฐานข้อมูลหรือ migrations เข้าด้วยกัน

| ระบบ | เริ่มต้น | คู่มือ |
|---|---|---|
| LINE | `cd Line-System` แล้ว `uv sync --frozen` | [Line-System/README.md](Line-System/README.md) |
| ค้นหาสินค้า | `cd Search-System` แล้ว `npm ci` | [Search-System/README.md](Search-System/README.md) |
| Call center | `cd Callcenter-System` แล้ว `pip install -e .` | [Callcenter-System/README.md](Callcenter-System/README.md) |

การจัดโฟลเดอร์ครั้งนี้ยังไม่ได้เพิ่มการเรียก Search API ในโค้ด LINE และไม่ได้เปลี่ยน deployment ที่กำลังทำงาน

## เอกสารร่วม

- [ภาพรวมและขอบเขตแต่ละระบบ](docs/README.md)
- [วิธีรับโครงสร้างใหม่และย้าย deployment](docs/repository-layout.md)
- [สัญญา Search API สำหรับระบบสนทนา](Search-System/docs/integration-handoff.md)

## ตรวจโค้ด

LINE (Python 3.12):

```bash
cd Line-System
uv sync --frozen
uv run pytest
uv run ruff check .
```

Search (Node.js 24):

```bash
cd Search-System
npm ci
npm run typecheck
npm test
npm run test:docker
```

เก็บ secret ใน `.env` ส่วนตัวของแต่ละระบบ ไม่ commit `.env`, token, รหัสผ่าน หรือไฟล์ backup
