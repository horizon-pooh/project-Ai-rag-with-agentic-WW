# โครงสร้าง repository และวิธีรับงานต่อ

## ตำแหน่งใหม่

| เดิมบน main | ใหม่ |
|---|---|
| `app/`, `tests/`, `migrations/`, `prompts/` | `Line-System/` ภายใต้ชื่อเดิม |
| `pyproject.toml`, `uv.lock`, `.python-version` | `Line-System/` |
| `Dockerfile`, `docker-compose.yml`, `compose.debug.yml`, `Caddyfile` | `Line-System/` |
| `.env.example`, `.dockerignore`, `.gitattributes`, `.gitignore` | `Line-System/` |
| `docs/`, `filemap.md`, `CLAUDE.md` | `Line-System/` |
| `src/`, `dev/`, `test/`, `deploy/` | `Line-System/` (เก็บ legacy ไว้ ไม่แก้เนื้อหาโค้ด) |
| `README.md` แบบเก่า | `Line-System/README-legacy.md` |
| `Search-System/` | ไม่เปลี่ยน |

`README.md`, `CLAUDE.md`, `.gitignore` และ `docs/` ที่รากเป็นคู่มือ/การตั้งค่าระดับ repository ใหม่

## สำหรับเพื่อนที่รับโครงใหม่

ทำหลัง PR จัดโครงสร้างนี้ merge เข้า `main` แล้ว:

1. ถ้ามีงานค้าง ให้ commit บน branch งานของตัวเอง หรือ stash ก่อน อย่าใช้ reset ทิ้งงาน
2. อัปเดต `main`:
   ```bash
   git switch main
   git pull --ff-only origin main
   ```
3. ถ้าทำงานบน branch เดิม ให้ merge `main` เข้า branch งาน แล้วตรวจการแก้ไฟล์ที่ถูกย้าย Git อาจตรวจพบ rename ได้ แต่ยังต้องตรวจ conflict ด้วยตนเอง
4. เปลี่ยน working directory ของ editor, tests และ terminal เป็น `Line-System/` สำหรับงาน LINE หรือ `Search-System/` สำหรับงานค้นหา
5. อัปเดต CI, cron, scripts ภายนอก และ deployment path ที่เคยอ้างถึงราก repository

## Secret และ Python environment

Git ไม่ย้าย `.env` หรือ `.venv` ส่วนตัวที่ไม่ได้ track ให้เพื่อน:

- เก็บ `.env` เดิมไว้ให้ปลอดภัย แล้วนำไปตั้งที่ `Line-System/.env` ด้วยตนเอง ห้ามทับไฟล์ที่มีอยู่
- สร้าง virtual environment ใหม่ใน `Line-System/` ด้วย `uv sync --frozen`; ไม่ย้าย `.venv` เดิม เพราะ entrypoints อาจมี absolute path
- `.env` และไฟล์ส่วนตัวใน `Search-System/` ไม่ต้องย้าย

## Deployment และ backup

- รัน Compose ของ LINE จาก `Line-System/` เพื่อให้ build context, env, prompts, Caddy และ migrations ใช้ตำแหน่งเดิมภายในระบบ
- **ก่อนสั่ง `docker compose up` บนเครื่องเดิม ให้ตรวจ Compose project name เดิม** (เช่นจาก `docker compose ls`) และกำหนด `-p <ชื่อเดิม>` หรือ `COMPOSE_PROJECT_NAME` ให้ตรง การเปลี่ยนชื่อโฟลเดอร์อาจทำให้ Compose ใช้ชื่อโครงการใหม่และสร้าง volumes ว่างแทนการใช้ข้อมูลเดิม
- ตรวจและสำรอง volumes ก่อนเปลี่ยน deployment ห้ามใช้ `docker compose down -v` เพื่อแก้ปัญหานี้
- cron ที่เรียก backup ต้องชี้ `Line-System/deploy/backup/pg_backup.sh` และใช้ working directory ของ LINE ใหม่ สคริปต์เปลี่ยน directory จากตำแหน่งตัวเอง จึงยังหา Compose ภายใน `Line-System/` ได้
- การย้ายใน Git ไม่ได้อัปเดต cron, service หรือ container ที่รันอยู่ให้ ต้องย้าย deployment แยกตามคู่มือและตรวจข้อมูลก่อนเปิดใช้งาน
- Search ยังคงใช้ Compose และ configuration ตาม `Search-System/docs/docker-deployment.md` ไม่รวม stack หรือย้ายฐาน catalog ในงานนี้

## ตรวจหลังย้าย

```bash
cd Line-System
uv sync --frozen
uv run pytest
uv run ruff check .
```

```bash
cd Search-System
npm ci
npm run typecheck
npm test
npm run test:docker
```

integration tests ที่ต้องใช้ฐานจริงให้ใช้ฐานทดสอบแยกตามคู่มือแต่ละระบบ ห้ามตั้งค่าฐาน production เพื่อรันทดสอบ
