# Docker สำหรับ Search API บน BPLUTONIX

คู่มือนี้เป็นขั้นตอนให้ผู้ดูแลรันภายหลังได้รับอนุญาตให้ deploy เท่านั้น การเพิ่มไฟล์ชุดนี้ไม่สั่ง SSH, deploy, push หรือหยุด/restart production

## ขอบเขตและข้อกำหนด

- Docker รันเฉพาะ Node 24 API ไม่รัน migration, backfill, PostgreSQL หรือโมเดล
- ใช้ Docker Engine บน Ubuntu และ Compose v2 ซึ่งรองรับ `bind.create_host_path: false` กับ `up --wait` ใช้ rootful Docker โดยไม่มี user namespace remapping เพื่อให้ UID ของไฟล์ bind mount ตรงกัน หากใช้ rootless/userns ต้องตรวจ mapping ก่อน ไม่ลดสิทธิ์ไฟล์เป็น 644 เพื่อแก้ปัญหา
- `network_mode: host` ทำให้ `127.0.0.1:5432` และ `127.0.0.1:8081/v1` เป็นบริการเดิมบน Ubuntu ไม่ใช้ bridge, `ports` หรือ `host.docker.internal` ไม่เปิดฐานหรือโมเดลออก LAN
- API ฟังเฉพาะ `100.116.20.59:3100` ผ่าน Tailscale ตัวเริ่ม Docker ปฏิเสธ config ที่ใช้ host/port อื่น พอร์ต 3000 เป็นของ Grafana ห้ามหยุดหรือแก้ monitoring stack
- `restart: "no"` ต้องเปิด API เองหลัง reboot ห้ามเพิ่มระบบภายนอกที่สั่ง Compose อัตโนมัติ โมเดลยังจัดการด้วยวิธีเดิม
- Config JSON อยู่นอก Git/image bind mount แบบ read-only; root filesystem เป็น read-only และรันด้วย UID/GID เจ้าของ config ที่ไม่ใช่ root ไม่มี Docker socket หรือ volume ข้อมูลฐาน

ใช้ launcher และ startup gate เดิม: ตรวจ config/สิทธิ์บัญชีฐาน/profile และลอง embedding หนึ่งครั้งก่อนเปิด HTTP ไม่เขียนฐาน ไม่เปลี่ยน ranking หรือ API เมื่อโมเดลเสียหลังเริ่มแล้วให้ใช้ fallback เดิม Healthcheck ตรวจเฉพาะ HTTP liveness ไม่ได้พิสูจน์ความพร้อมฐาน/โมเดลตลอดเวลา และ unhealthy จะไม่ restart เอง

## 1. เตรียม image โดยไม่แตะบริการ

บนเครื่อง build ที่มี Docker เข้า checkout revision ที่ต้องการ แล้วเข้า `Search-System`:

```bash
node --version                    # 24.x สำหรับตรวจโค้ดนอก image
npm ci
npm run typecheck
npm run build
npm test
task_revision="$(git rev-parse HEAD)"
export SEARCH_API_IMAGE="search-system-api:$task_revision"
docker build --pull --target runtime -t "$SEARCH_API_IMAGE" .
docker run --rm --network none --entrypoint node "$SEARCH_API_IMAGE" --version
```

Dockerfile แยก build/production dependencies ใช้ lockfile และ `npm ci --omit=dev` ใน runtime ไม่คัดลอก `.env`, config, reports, tests หรือ node_modules ของเครื่องเข้า build context (`.dockerignore` ใช้ allowlist) ตัว image มีเฉพาะ dist, production dependencies และตัวเริ่ม Docker ไม่มี tsx/TypeScript compiler

เก็บ tag/image เดิมไว้สำหรับ rollback และบันทึก image ID จาก `docker image inspect --format '{{.Id}}' "$SEARCH_API_IMAGE"` Node base tag จะรับ patch ใหม่เมื่อ build ด้วย `--pull`; เก็บ image ที่ทดสอบแล้วไว้เพราะ rebuild commit เดิมอาจได้ base/dependencies ต่างกัน ไม่ใช้ `latest` สำหรับ release หาก build คนละเครื่องให้ระบุ `--platform linux/amd64` หรือ `linux/arm64` ให้ตรงกับ `uname -m` บน Ubuntu แล้วส่ง image ด้วย registry หรือ save/load ตามช่องทางที่ผู้ดูแลอนุมัติ การส่งหรือ build บน BPLUTONIX ยังเป็นขั้นตอน deploy ที่ต้องได้รับอนุญาต

## 2. ตรวจ Ubuntu และ config ภายนอก

คำสั่งในส่วนที่เหลือใช้ Bash บน Ubuntu ใน `Search-System` ของ revision ที่จะ deploy ใช้ `sudo docker` หากบัญชียังไม่มีสิทธิ์ Docker (ห้ามเปลี่ยนสิทธิ์ socket ให้ทุกคนใช้) สำหรับคำสั่ง Compose ที่ใช้ตัวแปร export ให้ใช้ `sudo --preserve-env=SEARCH_API_IMAGE,SEARCH_API_CONFIG,SEARCH_API_UID,SEARCH_API_GID docker compose ...` เพื่อไม่ให้ sudo ล้างค่าที่จำเป็น ตรวจสิ่งต่อไปนี้ก่อนโดยไม่หยุด service:

```bash
uname -srm
docker version
docker compose version
ip -4 addr show tailscale0
ss -ltnp '( sport = :3100 or sport = :3000 or sport = :5432 or sport = :8081 )'
systemctl --user status search-tool-api.service --no-pager
systemctl --user is-enabled search-tool-api.service
readlink -f "$HOME/search-tool/current"
```

บันทึกสถานะ active/enabled เดิมและ path ของ current สำหรับ rollback ไม่เปลี่ยน symlink current/previous หรือไฟล์ unit ในงาน Docker นี้ ยืนยัน Tailscale มี `100.116.20.59` ฐาน/โมเดลยังฟัง loopback และระบุผู้ครอบครอง 3100 ถ้าเป็นโปรแกรมอื่นให้หยุดขั้นตอน ไม่หยุดโปรแกรมนั้นเพื่อยึดพอร์ต

ใช้ config production เดิม `~/search-tool/config/api.json` เป็นแหล่งอ้างอิง เก็บสำเนาแยกชื่อ `~/search-tool/config/api.docker.json` ด้วยสิทธิ์ 600 และเจ้าของบัญชีเดิมใน directory 700 ไม่ส่ง config เข้า Git, chat หรือ log ไม่พิมพ์ไฟล์ทั้งไฟล์ ตัวอ่าน config เดิมตรวจ UID ของไฟล์ต้องตรงกับ process และไม่รับ group/world permissions

**ข้อแตกต่างจาก repo เดิม:** `npm run server:configure` สร้าง `PORT="3000"` และคู่มือ systemd เก่าบางส่วนใช้ 3000 ห้ามนำมาใช้กับ Docker โดยตรง ให้ตั้งเฉพาะสำเนา Docker เป็น `HOST="100.116.20.59"`, `PORT="3100"` โดยคง token, password, profile/hash/model ID และค่าค้นหาอื่นของ production เดิมไว้ ไม่สร้าง config จากค่าตัวอย่างหรือเปิดฐานด้วย role ผู้ดูแล

เมื่อยังไม่มีสำเนา Docker คำสั่งนี้สร้างไฟล์ใหม่โดยไม่เขียนทับไฟล์เดิมและไม่พิมพ์ secret:

```bash
python3 - <<'PY'
import json, os
from pathlib import Path
source = Path.home() / 'search-tool/config/api.json'
target = source.with_name('api.docker.json')
config = json.loads(source.read_text())
config.update(HOST='100.116.20.59', PORT='3100')
fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, 'w') as output:
    json.dump(config, output)
    output.write('\n')
PY
```

หากมีสำเนาอยู่แล้วให้ทบทวนแยก ห้ามเขียนทับอัตโนมัติ หากแก้ config ภายหลังด้วยการ replace ไฟล์ให้ recreate container เพื่อรับ inode ใหม่ ไม่ใช้ restart อย่างเดียว

กำหนดตัวแปรเหล่านี้ใน shell ทุกครั้ง ไม่มี secrets อยู่ในตัวแปร Compose:

```bash
export SEARCH_API_IMAGE="search-system-api:<revision ที่ build และทดสอบแล้ว>"
export SEARCH_API_CONFIG="$HOME/search-tool/config/api.docker.json"
export SEARCH_API_UID="$(stat -c %u "$SEARCH_API_CONFIG")"
export SEARCH_API_GID="$(stat -c %g "$SEARCH_API_CONFIG")"
test "$SEARCH_API_UID" -ne 0
stat -c '%a %u:%g' "$SEARCH_API_CONFIG"   # ต้องเป็น 600 และ UID/GID ตรงกับค่าข้างบน
docker compose config --quiet
docker compose run --rm --no-deps --entrypoint node api dist/scripts/check-server-startup.js
```

ต้องได้ `server_startup_ready` ก่อน cutover คำสั่ง run นี้ใช้ฐาน/โมเดลจริงแบบอ่านอย่างเดียวและลอง embedding หนึ่งครั้ง แต่ไม่เปิด API จึงรันคู่กับ API เดิมได้หลังได้รับอนุญาต หากต้องใช้ API key สำหรับ health ของโมเดล ให้ใช้ startup check นี้แทน curl ที่ไม่ได้ส่ง key ไม่เปิด embedding service ซ้ำ ไม่ใช้ smoke test ปลอมแทนผลจาก production

## 3. Cutover เฉพาะ API เมื่ออนุมัติ deploy แล้ว

ทำส่วนนี้เมื่อ config/startup gate ผ่านและมี rollback พร้อมเท่านั้น การ disable API unit ป้องกัน API เดิมกลับมาแย่งพอร์ตตอน reboot ไม่ disable โมเดลหรือ Grafana:

```bash
systemctl --user disable --now search-tool-api.service
ss -ltnp '( sport = :3100 )'        # ต้องไม่มี listener ก่อนเริ่ม container
docker compose up -d --no-build --wait --wait-timeout 150 api
docker compose ps
docker compose logs --tail 50 api
curl --noproxy '*' --fail --max-time 5 http://100.116.20.59:3100/health
```

หากพอร์ตยังไม่ว่างหรือ up/health ล้มเหลว หยุดขั้นตอนและ rollback ห้ามเปลี่ยนไปใช้ 3000 หรือ `0.0.0.0` ห้ามสั่ง `docker compose down` กับ monitoring project

## 4. Smoke test จากผู้เรียกจริง

บน Mac/เครื่องเพื่อนที่อยู่ Tailscale ใช้สำเนาโค้ดที่ build แล้วและ `.env.peer.local` ส่วนตัว (600) ซึ่งมีเฉพาะ caller token เดิม ไม่ส่งรหัสฐานให้ผู้เรียก:

```bash
node --env-file=.env.peer.local dist/scripts/check-peer-api.js --url http://100.116.20.59:3100
```

ต้องได้ `peer_integration_ready` ตรวจ health, 401 เมื่อไม่มี token, strict JSON, ค้นสินค้า, details, draft hidden, exact identity และ clarification หาก fixture หมวด/สินค้า draft ของ production เปลี่ยนให้ตรวจข้อมูลกับผู้ดูแลก่อนสรุปว่าระบบเสีย ไม่แก้ข้อมูลหรือสิทธิ์เพื่อให้ผ่าน บันทึก revision, image ID, เวลาและผลที่ไม่มี secrets; ดู `semantic_available`/warning codes แยกเพราะผลผ่านแบบ fallback ไม่ได้ยืนยันว่าโมเดลตอบได้

เปิด/ปิด/ดู log ประจำวันบน Ubuntu หลัง deploy แล้ว (กำหนดตัวแปรในข้อ 2 ก่อน):

```bash
docker compose up -d --no-build --wait --wait-timeout 150 api
docker compose stop api
docker compose logs --tail 50 -f api
```

`stop` ไม่หยุดฐาน/โมเดล/Grafana และ `restart: "no"` ไม่เปิดหลัง reboot ต้องให้ Tailscale/ฐาน/โมเดลพร้อมก่อนเปิด API เอง

## 5. Rollback กลับ systemd เดิม

เก็บ release/current และ config ของ systemd เดิมไว้ตลอด ไม่ prune image/release เดิมระหว่างตรวจรับ หาก cutover หรือ smoke ล้มเหลว:

```bash
docker compose stop api
ss -ltnp '( sport = :3100 )'        # ต้องไม่มี listener ของ Docker แล้ว
systemctl --user start search-tool-api.service
systemctl --user status search-tool-api.service --no-pager
journalctl --user -u search-tool-api.service -n 50 --no-pager
curl --noproxy '*' --fail --max-time 5 http://100.116.20.59:3100/health
```

ใช้เมื่อ config/unit เดิมยืนยันแล้วว่าให้บริการที่ 3100 ถ้าของเดิมต่างออกไปให้ใช้ endpoint ที่บันทึกไว้ก่อน cutover แล้วตรวจผู้เรียกตามนั้น รัน peer check อีกครั้ง ย้อน enabled state เฉพาะเมื่อก่อน cutover บันทึกว่า enabled (`systemctl --user enable search-tool-api.service`); ถ้าเดิม disabled ให้คง disabled เพื่อเปิดด้วยมือ ไม่ enable โมเดลหรือ restart บริการอื่น ไม่มีการย้อน/ลบฐาน เวกเตอร์ หรือ migrations

ถ้าต้องการย้อนเฉพาะ image ในการอัปเกรด Docker ภายหลัง ให้ stop api แล้วกำหนด `SEARCH_API_IMAGE` เป็น tag เดิมที่เก็บไว้ ใช้ Compose/config revision ที่เข้ากันได้ แล้ว `docker compose up -d --no-build --wait --wait-timeout 150 api` และตรวจ smoke ใหม่ ไม่ rebuild tag เดิมเพื่ออ้างว่าเป็น artifact เดิม

## ผลตรวจชุดส่งมอบ

บันทึกผลตรวจจริงในข้อความส่งมอบของ commit นี้ แยกผล Node typecheck/build/tests, Docker image build, Compose validation และ host smoke ชัดเจน การผ่าน unit tests บน Mac ไม่ได้แปลว่าตรวจ Ubuntu networking, UID mount หรือ production สำเร็จ หากไม่มี Docker Engine ต้องให้ผู้ดูแลรันข้อ 1–2 ในสภาพแวดล้อมที่มี Docker ก่อนอนุมัติ cutover

ตรวจบน Mac วันที่ 2026-11-03 ด้วย Node v24.19.0: `npm run typecheck` และ `npm run build` ผ่าน; `npm test` ผ่าน 1,278/1,278 หลังอนุญาต local HTTP listener (รอบแรกติด EPERM ในสภาพแวดล้อมจำกัด) ตรวจ syntax ตัวเริ่ม Docker และ YAML/ข้อกำหนด Compose ผ่าน ทดสอบตัวเริ่มด้วย config จำลอง: รับ 3100, ปฏิเสธ 3000/host ผิด/ไฟล์อ่านได้ทั่วไป/ไฟล์หาย และไม่พิมพ์ secrets โดยใช้ launcher จำลองแทนการเรียกฐาน ไม่มี Docker CLI/Engine ในเครื่องนี้ จึงยังไม่ได้ build image, รัน `docker compose config`, ทดสอบ container จริงหรือ production smoke ต้องทำบนเครื่องที่มี Docker ตามข้อ 1–2 ก่อน cutover
