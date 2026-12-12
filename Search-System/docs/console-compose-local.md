# รัน Search Console ด้วย Compose ในเครื่องทดสอบ

ใช้ `compose.console.yaml` แยก project ชื่อ `search-console-local` จาก Compose บน BPLUTONIX ชุดนี้ใช้ฐาน PostgreSQL ทดสอบที่มีอยู่บนเครื่อง ไม่สร้าง PostgreSQL container หรือย้ายข้อมูล Fastify เสิร์ฟหน้า `/console/` จาก build ที่อยู่ใน runtime image

| Service | ทำหน้าที่ | Config ที่อ่าน |
|---|---|---|
| `api` | Search และ Console API ที่ `127.0.0.1:3190` | `api.json`: บัญชีอ่าน `search_api` ของแค็ตตาล็อก, Search token และ `search_console_api` |
| `worker` | รับงานคิว Console; โหมดเริ่มต้นรองรับงาน `verification` | `worker.json`: `search_console_worker` |
| `migration` | one-off ใน profile `tools`; ค่าเริ่มต้นแค่ `plan` | `migration.json`: `search_console_migrator` |

ใช้ Docker Engine บน Linux หรือ Docker Desktop ที่รองรับและเปิด host networking แล้ว (`network_mode: host`) ทั้งฐานทดสอบและโมเดลเสริมต้องเข้าถึงได้ผ่าน loopback จาก container ใช้ Docker context ของเครื่องทดสอบและตรวจว่า 3190 ว่างก่อนเริ่ม การตั้งค่านี้ใช้ HTTP เฉพาะ loopback

## 1. เตรียมฐานและไฟล์ส่วนตัว

เตรียม `search_console` และ role ตาม [คู่มือฐาน Console](console-database.md) พร้อมแค็ตตาล็อกทดสอบ `supabase_db_product` ที่ติดตั้ง Search schema เดิม ใช้ฐานและพอร์ตของเครื่องทดสอบแยกจากงานจริง ตัวอย่างใช้ `55450` เปลี่ยนเป็นพอร์ตทดสอบของคุณ

ตั้งค่าของ API, worker และ migration ใน `.env` ไฟล์เดียวตาม [แม่แบบ](../.env.example) ใช้ `CONSOLE_ORIGIN=http://127.0.0.1:3190` หรือ `https://localhost:3443` ถ้าใช้ Caddy จากนั้นสร้าง JSON สำหรับ mount จากไฟล์ต้นทาง จาก `Search-System/`:

```bash
npm run server:configure -- --console api --output-dir "$HOME/search-console-local"
npm run server:configure -- --console worker --output-dir "$HOME/search-console-local"
npm run server:configure -- --console migration --output-dir "$HOME/search-console-local"
```

ถ้าไฟล์ต้นทางไม่ได้อยู่ใน release ให้เพิ่ม `--env-file /path/to/.env` ในแต่ละคำสั่ง ไฟล์ JSON สร้างใหม่ด้วยสิทธิ์ `600` และมีเฉพาะค่าที่ role นั้นใช้ หากเปลี่ยนค่าให้สร้าง JSON ใน directory ใหม่และเปลี่ยนพาธ mount แล้ว recreate ตามขั้นตอนด้านล่าง

อย่าใส่ password ใน URL หรือ Compose variables ตัว mount เป็นแบบอ่านอย่างเดียวและปฏิเสธไฟล์ของ role อื่น ถ้าต้องการ Embedding worker ให้ตั้ง `CONSOLE_EMBEDDING_ENABLED=true`, profile และค่า `EMBEDDING_WORKER_DATABASE_*` ใน `.env` ตาม [คู่มืองาน Console](console-jobs.md) ก่อนสร้าง JSON

## 2. Build และลง Console migration

ตั้งค่าพาธจริงและ tag ของ release ที่จะทดสอบ จากโฟลเดอร์ `Search-System` ตัวอย่าง Bash:

```bash
export CONSOLE_LOCAL_UID="$(id -u)" CONSOLE_LOCAL_GID="$(id -g)"
export CONSOLE_LOCAL_RUNTIME_IMAGE="search-console-local:<revision>"
export CONSOLE_LOCAL_MIGRATION_IMAGE="search-console-migration-local:<revision>"
export CONSOLE_LOCAL_API_CONFIG="$HOME/search-console-local/api.json"
export CONSOLE_LOCAL_WORKER_CONFIG="$HOME/search-console-local/worker.json"
export CONSOLE_LOCAL_MIGRATION_CONFIG="$HOME/search-console-local/migration.json"
export CONSOLE_LOCAL_PROXY_ENABLED=false CONSOLE_LOCAL_RUNTIME_TARGET=runtime
dc() { docker compose -p search-console-local -f compose.console.yaml "$@"; }

dc --profile tools config --quiet
dc --profile tools build api migration
dc run --rm --no-deps migration
```

ตรวจ `pending` ก่อน แล้วใช้ `up` เฉพาะฐาน Console ที่เตรียมไว้:

```bash
dc run --rm --no-deps migration dist/console-api/src/scripts/migrate-console-database.js up
dc run --rm --no-deps migration
```

รอบหลังควรแสดง `pending: []` เครื่องมือ migration อยู่ใน image แยก และคำสั่งนี้ไม่รัน migration ของแค็ตตาล็อก หากเป็น Console DB ใหม่ ให้ใช้บัญชีแรกจาก stdin:

```bash
read -rs -p 'Initial Console password: ' console_password
printf '\n'
printf '%s\n' "$console_password" | dc run --rm --no-deps -T migration \
  dist/console-api/src/scripts/bootstrap-console-admin.js local-admin
unset console_password
```

## 3. เริ่มและตรวจการกู้คืน

```bash
dc up -d --no-build --wait api worker
curl --fail http://127.0.0.1:3190/health
curl --fail http://127.0.0.1:3190/ready
dc ps
```

โหมด local ระบุ `api worker` ตอนเริ่ม เพราะใช้ Fastify เสิร์ฟหน้าเว็บเอง ส่วน service `frontend` ในไฟล์เดียวกันใช้สำหรับ deployment แบบแยกบน BPLUTONIX

`/health` ตรวจว่า API ยังทำงาน; `/ready` ตรวจว่า Search พร้อม คิว worker ยืนยันโดยส่งงาน `verification` และดูสถานะ `completed` ตาม [คู่มือ Jobs API](console-jobs.md) ทดสอบการกู้คืนโดย `dc stop worker`, ส่งงานให้ค้าง `queued` แล้ว `dc up -d --no-build worker` งานเดิมต้องไปถึง `completed` โดยไม่ต้องส่งใหม่ Compose ตั้ง worker ให้กลับมาหลังออกจากโปรเซสหรือ Docker เริ่มใหม่ เว้นแต่ถูกสั่งหยุด งานแปลงเอกสารและ Embedding ที่ค้างอยู่ใช้ checkpoint ในคิวเพื่อทำต่อ

เปิด `http://127.0.0.1:3190/console/` โดยไม่ต้องเปิด Vite หากใช้ HTTPS ให้เปิด `https://localhost:3443/console/` ตามหัวข้อด้านล่าง

## 4. หยุดหรือย้อนรุ่น

ใช้ `dc stop api worker` หรือ `dc down` เพื่อหยุดเฉพาะ project นี้ ฐานอยู่บน host จึงยังเก็บ session, Configuration และคิวไว้ หากย้อนโปรแกรม ให้เลือก **tag ที่เคยทดสอบว่าอ่าน Console schema ปัจจุบันได้** และ JSON ของรุ่นนั้น แล้ว `dc up -d --no-build --force-recreate api worker` อย่าใช้ image ที่ยังไม่รู้ว่าเข้ากับ schema หรือย้อน SQL แบบอัตโนมัติ ถ้ายังไม่มี image ที่เข้ากัน ให้หยุด stack และเก็บฐานไว้ตรวจสอบ หากเปลี่ยนไฟล์ config ด้วยการแทนไฟล์ใหม่ ใช้ `--force-recreate` เพื่อให้ container mount ไฟล์ใหม่

## HTTPS เฉพาะเครื่อง

1. เตรียม certificate สำหรับ `localhost` ที่ browser ของเครื่องทดสอบเชื่อถือ และเก็บ private key ไว้นอก repo
2. ตั้ง `CONSOLE_ORIGIN=https://localhost:3443` ใน `.env` สร้าง `api.json` ที่พาธใหม่ แล้วตั้ง `CONSOLE_LOCAL_API_CONFIG` ให้ตรงกับพาธนั้นก่อน `dc up -d --no-build --force-recreate api` พอร์ต Fastify ยังคงเป็น `127.0.0.1:3190`
3. เปิด Caddy บนเครื่องทดสอบจากโฟลเดอร์ `Search-System`:

   ```bash
   export CONSOLE_TLS_CERT=/absolute/path/to/localhost.pem
   export CONSOLE_TLS_KEY=/absolute/path/to/localhost-key.pem
   caddy validate --adapter caddyfile --config deploy/console-local.Caddyfile
   caddy run --adapter caddyfile --config deploy/console-local.Caddyfile
   ```

4. เปิด `https://localhost:3443/console/` Browser จะใช้ origin เดียวกันสำหรับ static files, session, API และ SSE Proxy bind เฉพาะ `127.0.0.1` และส่ง SSE ทันที Console ใช้ session cookie `Secure` เมื่อ origin เป็น HTTPS ใช้ origin เดียวตลอดการสาธิตเพื่อให้การตรวจ Origin/CSRF ตรงกัน

## เข้า Console ผ่านเลข IP ของ Tailscale

สำหรับ Console ทดสอบที่ต้องเข้าผ่านเลข IPv4 โดยตรง ตรวจว่าเครื่องมีเลขนั้นอยู่บน `tailscale0` แล้วตั้ง `CONSOLE_TAILSCALE_HTTP_ENABLED=true` และ `CONSOLE_ORIGIN=http://<Tailscale IPv4>:3190` ใน `.env` โดยไม่ใส่ `/console/` ต่อท้าย สร้าง `api.json` ที่พาธใหม่และ recreate เฉพาะ `api` ด้วยพาธนั้น

Fastify จะฟังเฉพาะ IPv4 ที่ระบุแทน loopback และจะไม่รับ `0.0.0.0` ในโหมดนี้ เปิด `http://<Tailscale IPv4>:3190/console/` จากเครื่องที่อยู่ใน tailnet เดียวกัน การล็อกอินตรวจ origin ตาม URL ดังกล่าวและใช้ cookie สำหรับ HTTP; การเชื่อมต่อระหว่างเครื่องวิ่งผ่าน VPN

การตรวจ local ก่อนเพิ่มโหมดนี้ผ่าน `docker compose config`, Fastify build และ HTTPS ผ่าน Caddy รวมถึงการทดสอบ entrypoints เป็นโปรเซส Node กับ PostgreSQL ชั่วคราว การเริ่ม Compose ของรุ่นที่ใช้ IP ต้องตรวจอีกครั้งบนเครื่องปลายทาง
