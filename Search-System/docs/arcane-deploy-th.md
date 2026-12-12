# อัปเดต Search-System บน BPLUTONIX ด้วย GitHub Actions และ Arcane

## อัปเดตอัตโนมัติจาก `main`

เมื่อโค้ด Search ขึ้น `main` และผ่าน CI ครบทุก image งาน `release` จะ commit Compose ที่อ้าง image digest ลง `main` ใน `Search-System/releases/arcane/` เท่านั้น Arcane ดึงจาก `main` เอง จึงไม่ต้องเปิด Arcane ให้ GitHub เข้าถึงผ่านอินเทอร์เน็ต

| โปรเจกต์ใน Arcane | Compose File Path |
|---|---|
| `search-system` | `Search-System/releases/arcane/search-system.yaml` |
| `search-console` | `Search-System/releases/arcane/search-console.yaml` |

ใช้ Pull, เปิด Auto Sync, เลือก Redeploy After Sync เป็น **When running** และปิด Sync Files เพราะ Compose ชุดนี้ใช้อิมเมจ GHCR อย่างเดียว คงค่า UID/GID, พาธ JSON และ IP ของเครื่องใน Arcane ตามเดิม ไฟล์ที่ CI สร้างไม่มีรหัสผ่านหรือพาธเครื่องจริง `embedding-model` ยังเป็นโปรเจกต์แยกซึ่งไม่ถูกอัปเดตตาม `main`

ถ้า migration เปลี่ยน CI จะไม่เลื่อนรุ่นบน Arcane: ตรวจและลง migration ตามขั้นตอนด้านล่างก่อน แล้วกด Run workflow บน `main` พร้อมเลือก `migrations_applied` การรัน workflow นี้ไม่แก้ schema เอง

ขั้นตอนที่เหลือใช้สำหรับทดสอบหรือย้อนรุ่นด้วยตนเอง สาขา `feature/search-dev-console` ยังทดสอบและ publish image ตาม SHA ได้ แต่ไม่เลื่อนรุ่นบน BPLUTONIX

## 1. ทดสอบการดึง image ก่อนเปลี่ยนคอนเทนเนอร์

1. เปิด **GitHub → Actions → Search-System images** เลือก run ของ commit ที่ต้องการ รอให้ `verify` และ `publish` ทั้งสองตัวขึ้นผ่าน
2. จาก Summary คัดลอก image reference ของ `search-system` (Search API), `search-console-api` (Console API และ worker), `search-console-frontend` (หน้าเว็บ) และ `search-console-migration` จาก run เดียวกัน ใช้ `@sha256:…` หรือ tag เป็น commit SHA เต็ม
3. บน Arcane เลือก **BPLUTONIX → Images → Registries** เพิ่ม `ghcr.io` ถ้า package เป็น private ใช้บัญชีที่มีสิทธิ์อ่าน package กับ PAT (classic) ที่มี `read:packages` และอนุมัติ SSO ขององค์กรหากต้องใช้ แล้วลอง **Pull Image** ทุก reference ให้สำเร็จก่อน Images เหล่านี้ build สำหรับ `linux/amd64`; ตรวจสถาปัตยกรรมของ BPLUTONIX ครั้งแรก

## 2. ผูก Compose จาก Git โดยยังไม่ deploy

1. เก็บ Compose, override และรายการพาธ config เดิมของ `search-system` กับ `search-console-local` ไว้นอก Git ดูค่าจาก **โปรเจกต์/คอนเทนเนอร์ที่กำลังรัน** เพราะรุ่นที่สลับผ่าน SSH อาจ mount คนละพาธกับไฟล์ `compose.env` รุ่นแรก
2. ที่ **Git Syncs → Git Repositories** เพิ่ม repo `horizon-pooh/project-Ai-rag-with-agentic-WW` แบบอ่านอย่างเดียว (หาก private ต้องให้ Arcane clone ได้) ใช้ branch ที่ตรวจแล้ว เช่น `deploy/bplutonix` โดยสร้างจาก revision ที่มี Compose ที่ต้องการ ส่วน image เลือกจาก CI Summary
3. สร้าง **Pull** sync สองตัว โดยผูก `search-system` กับโปรเจกต์เดิม และใช้ชื่อ `search-console` สำหรับโปรเจกต์ Console แยก:

   | โปรเจกต์ | Compose File Path |
   |---|---|
   | `search-system` | `Search-System/compose.search-api.yaml` |
   | `search-console` | `Search-System/compose.console.yaml` |

   ปิด **Auto Sync** และตั้ง **Redeploy Policy → Never (files only)** จนกว่าจะตรวจการสลับครั้งแรกเสร็จ เก็บโปรเจกต์ `search-console-local` เดิมไว้ในสถานะหยุดระหว่างยืนยันรุ่นใหม่ เพื่อไม่ให้ชนพอร์ต `3190`
4. ใช้ค่าพาธ mount แบบ absolute และ UID/GID เดิมในค่าตัวแปรโปรเจกต์/overlay ของ Arcane รหัสผ่านยังอยู่ใน JSON ของเซิร์ฟเวอร์ ไม่ใส่ใน Git หรือใน Compose

   | โปรเจกต์ | ค่าที่เปลี่ยนตอนเลือก release |
   |---|---|
   | `search-system` | `SEARCH_API_IMAGE` = `search-system` จาก CI; `SEARCH_API_PULL_POLICY=always` |
   | `search-console` | `CONSOLE_LOCAL_RUNTIME_IMAGE` = `search-console-api`; `CONSOLE_FRONTEND_IMAGE` = `search-console-frontend`; `CONSOLE_LOCAL_MIGRATION_IMAGE` = `search-console-migration`; `CONSOLE_FRONTEND_HOST=100.116.20.59`; `CONSOLE_LOCAL_PULL_POLICY=always` |
   | `embedding-model` | ใช้ [`compose.embedding.yaml`](../compose.embedding.yaml) แยกต่างหาก คง image local, GPU และโมเดลเดิม |

   หน้าเว็บยังเปิดที่ `http://100.116.20.59:3190/console/` และส่ง `/admin/api/v1` ไป backend ที่ `127.0.0.1:3191` ใช้ `CONSOLE_ORIGIN` ค่าเดิมใน JSON และให้ IP ตรงกับ `CONSOLE_FRONTEND_HOST` โปรเจกต์ GPU ใช้ pull policy `never` ของตัวเอง

## 3. ลง migration ก่อนสลับรุ่น Monitoring

เก็บ backup ฐาน `search_console` แล้วเตรียมบัญชี `search_telemetry_writer` ตาม [คู่มือฐาน Console](console-database.md#ตั้งค่าและรัน-migration) และเพิ่มค่าการเชื่อมต่อ telemetry ให้ JSON ฝั่ง Search `3100` จาก `.env` ส่วนตัว

ใช้ image migration จาก CI และไฟล์ `migration.json` ของบัญชี migrator รัน `plan` ก่อน, ตรวจรายการ `pending`, รัน `up` ครั้งเดียว แล้วรัน `plan` อีกครั้งให้เหลือ `pending: []` ถ้า `0010` ลงไปแล้ว รอบนี้ควรเหลือเพียง `0011_monitoring` ก่อน `up` ไม่เปิด profile `tools` ทิ้งไว้ในงาน Deploy ปกติ และไม่รัน migration ของฐานสินค้าในขั้นตอนนี้

ตัวอย่างคำสั่งบน BPLUTONIX เมื่อมี Compose ที่ sync แล้วและมีไฟล์ตัวแปรโปรเจกต์ส่วนตัวที่ระบุ image และพาธครบ:

```bash
sudo docker compose -p search-console \
  --env-file "$CONSOLE_DEPLOY_ENV" -f "$CONSOLE_COMPOSE" \
  run --rm --no-deps migration dist/console-api/src/scripts/migrate-console-database.js plan
```

เปลี่ยน `plan` เป็น `up` หลังตรวจผล แล้วรัน `plan` เดิมซ้ำ `CONSOLE_DEPLOY_ENV` และ `CONSOLE_COMPOSE` ในตัวอย่างหมายถึงพาธไฟล์บน BPLUTONIX

## 4. กด deploy และตรวจผล

1. ตรวจ `embedding-model` ขึ้น healthy ก่อน จากนั้น deploy `search-system` แล้ว deploy `search-console` (frontend, API และ worker) ผ่าน Arcane
2. ตรวจ `/ready` พอร์ต `3190` และ `3100` เปิด Console ดูสถานะ worker แล้วยิง Search จริงหนึ่งคำขอ ทวนว่า Request ID เดียวกันอยู่ใน **คำขอ** และ **บันทึกระบบ**
3. ถ้าจำเป็นต้องย้อน ให้คืน image reference และพาธ config ที่จดไว้ แล้ว deploy ใหม่เฉพาะโปรเจกต์ที่มีปัญหา เก็บ migration ที่ลงแล้วไว้; ไม่กดลบโปรเจกต์หรือเลือกสร้าง volume ใหม่

รอบถัดไปไม่ต้อง SSH เพื่ออัปโหลดแพ็ก: เลือก image จาก CI run ที่ผ่าน เปลี่ยน reference ใน Arcane และกด Deploy เองตามเดิม ไม่ต้องรัน migration หาก release ไม่มี migration ใหม่
