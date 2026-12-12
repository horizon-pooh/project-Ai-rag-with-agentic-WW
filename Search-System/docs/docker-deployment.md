# Docker Compose บน BPLUTONIX

รัน Node 24 API และ Qwen3 embedding เป็นสอง containers ใน Compose project `search-system` เดียวกัน PostgreSQL ยังคงเป็นบริการเดิมบน Ubuntu ไม่ย้ายฐาน ไม่รัน migration/backfill และไม่แตะ Grafana ที่พอร์ต 3000

| บริการ | Endpoint | การจัดการ |
| --- | --- | --- |
| API | `100.116.20.59:3100` ผ่าน Tailscale | Compose `api` |
| Qwen3 embedding | `127.0.0.1:8081/v1` | Compose `embedding` |
| PostgreSQL | `127.0.0.1:5432` | บน host เดิม |

ทั้งสอง container ใช้ host networking, non-root UID/GID ของเจ้าของ config, root filesystem แบบ read-only และ `restart: "no"` หลัง reboot ต้องเปิดเอง API เริ่มได้โดยไม่รอ embedding healthy หรือ PostgreSQL ตอบ แต่ยังปฏิเสธ config ที่ไม่ถูกต้องและตรวจ identity ก่อนอ่านข้อมูล ไม่ restart embedding เมื่อ restart เฉพาะ API

## สิ่งที่ยืนยันแล้วและข้อจำกัด

ข้อมูลที่ผู้ดูแลส่งจากเซิร์ฟเวอร์: Linux x86_64, NVIDIA GeForce GTX 1060 3GB, driver `nvidia`, `/dev/dri/card1`, `/dev/dri/renderD128`; llama.cpp `0.7.0-dev`, build 11753, commit `d8d92973c8c21bb4dd5d592f0fec26fe2cd1e654` และ working tree ไม่มีการแก้ค้าง

Dockerfile embedding pin source revision นี้ เก็บ history เพื่อให้ build number ถูกต้อง และใช้ Vulkan เดิม (`Vulkan0`, GPU layers 99, context 2048, pooling last, L2 normalization) ไม่ย้ายไป CUDA ไม่ใช้ floating llama.cpp image และไม่ปลอม runtime version เพื่อให้ผ่าน profile

ต้องมี rootful Docker Engine + Compose ที่รองรับ GPU reservations/`up --wait` และ **NVIDIA Container Toolkit** ที่ตั้งค่าใช้งานแล้ว โดยไม่ใช้ userns remapping ค่า driver libraries ต้องมาจาก host ผ่าน toolkit ด้วย `NVIDIA_DRIVER_CAPABILITIES=graphics,utility` ไม่ติดตั้ง NVIDIA kernel driver ใน image ไม่เปิด `privileged` หรือ mount Docker socket

หากยังไม่มี toolkit ให้หยุดก่อน cutover และเตรียมแยกตาม [คู่มือ NVIDIA](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) การติดตั้ง/เปลี่ยน runtime อาจต้อง restart Docker daemon ซึ่งกระทบ Grafana และ containers อื่น ต้องวางช่วงบำรุงรักษาแยก ห้าม restart daemon เป็นส่วนหนึ่งของขั้นตอนด้านล่าง ดู [GPU reservations ของ Compose](https://docs.docker.com/compose/how-tos/gpu-support/) และ [driver capabilities ของ NVIDIA](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/docker-specialized.html)

หาก GPU/revision/profile ต่างจากที่ระบุ ให้ตรวจ implementation ใหม่ก่อน ไม่เปลี่ยน model ID/hash หรือ backfill ฐานเพื่อให้ deployment ผ่าน ทั้ง GPU runtime และ image build ยังต้องตรวจบน Ubuntu จริง; unit tests บน Mac ไม่ยืนยันสองส่วนนี้

## 1. ส่ง release ที่ commit แล้วจาก Mac

หลัง typecheck/build/tests ผ่านและ commit แล้ว รันใน `Search-System`:

```bash
npm run release:pack
task_revision="$(git rev-parse HEAD)"
ssh antonius@100.116.20.59 'umask 077; mkdir -p ~/search-tool/incoming'
scp "deploy-private/releases/$task_revision.tar.gz" \
    "deploy-private/releases/$task_revision.tar.gz.sha256" \
    antonius@100.116.20.59:~/search-tool/incoming/
printf '%s\n' "$task_revision"
```

ไม่ต้อง push เพื่อส่ง archive นี้ แพ็กเฉพาะ commit ไม่รวม secrets, dist, node_modules หรือ reports เก็บ revision 40 ตัวสำหรับขั้นตอนถัดไป

## 2. ตรวจ Ubuntu และแตก source แยกจากของเดิม

ใช้ Bash ด้วยบัญชี `antonius` บน BPLUTONIX ไม่มีคำสั่งใดในส่วนนี้สั่งหยุดบริการ:

```bash
sudo docker version
sudo docker compose version
sudo docker info --format '{{json .Runtimes}}'
sudo docker info --format '{{json .SecurityOptions}}'
nvidia-smi --query-gpu=uuid,name,driver_version --format=csv,noheader
nvidia-container-cli --version
ls -l /dev/dri/card1 /dev/dri/renderD128
ip -4 addr show tailscale0
sudo ss -ltnp '( sport = :3100 or sport = :8081 or sport = :5432 or sport = :3000 )'
```

ต้องมี `nvidia` runtime/toolkit, GPU ที่ตรง, Tailscale IP `100.116.20.59`, ฐานฟัง loopback และต้องทราบว่าใครใช้ 8081/3100 ถ้าข้อใดไม่ตรงให้หยุด ไม่อัปเดต driver หรือ kill process เพื่อข้ามปัญหา

```bash
read -r -p 'Revision 40 ตัวจาก Mac: ' task_revision
[[ "$task_revision" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid revision'; exit 1; }
cd "$HOME/search-tool/incoming"
sha256sum -c "$task_revision.tar.gz.sha256"
```

ต้องได้ `OK` แล้วจึงแตกใน directory ใหม่ ถ้ามี directory อยู่แล้วให้หยุดทบทวน ไม่แตกทับ:

```bash
mkdir -p "$HOME/search-tool/docker-releases"
mkdir -m 700 "$HOME/search-tool/docker-releases/$task_revision"
tar -xzf "$task_revision.tar.gz" -C "$HOME/search-tool/docker-releases/$task_revision"
cd "$HOME/search-tool/docker-releases/$task_revision/Search-System"
```

ไม่เปลี่ยน `~/search-tool/current` หรือ release เดิมที่ launcher systemd ยังใช้

## 3. Config และ GPU mapping ภายนอก

ใช้ `~/search-tool/config/api.docker.json` เดิมจาก API-only Docker ซึ่งต้องเป็นเจ้าของบัญชีนี้และสิทธิ์ 600 ใน directory 700 คง token, password, model ID, profile/prefix และ checksum เดิมทั้งหมด ต้องมี HOST `100.116.20.59`, PORT `3100`, DB `127.0.0.1:5432` และ embedding `http://127.0.0.1:8081/v1`

ใช้ [`.env.example`](../.env.example) เป็นแม่แบบเดียวกับเครื่องพัฒนา เก็บไฟล์ต้นทางของ BPLUTONIX ไว้ที่ `~/search-tool/config/.env` สิทธิ์ `600` และตั้งค่าฐาน/โมเดลของ host นี้ จาก release บน server ที่ติดตั้ง dev dependencies แล้วให้สร้าง config API สำหรับแต่ละรุ่น:

```bash
npm run server:configure -- --env-file "$HOME/search-tool/config/.env" \
  --output-dir "$HOME/search-tool/config/$task_revision"
```

ผลคือ `api.json` สำหรับพอร์ต 3100 ที่มีเฉพาะค่าของ Search runtime ใช้เป็นพาธ `SEARCH_API_CONFIG` ใน metadata ของ release เก็บ mount เดิมไว้สำหรับ rollback คำสั่งไม่เขียนทับไฟล์ที่มีอยู่ Compose metadata ใช้ตั้งชื่อ image, UID และพาธเท่านั้น ดู [วิธีสร้าง JSON ของ Console](console-compose-local.md) หากใช้ Console แยก

เลือก UUID ของ GTX 1060 จาก `nvidia-smi` แล้วรัน helper (ไม่ใช้ sudo):

```bash
read -r -p 'GPU UUID จาก nvidia-smi (GPU-...): ' task_gpu_uuid
python3 deploy/configure-docker.py \
  --revision "$task_revision" \
  --gpu-uuid "$task_gpu_uuid" \
  --config "$HOME/search-tool/config/$task_revision/api.json" \
  --output "$HOME/search-tool/config/docker-stack-$task_revision.env"
export SEARCH_COMPOSE_ENV="$HOME/search-tool/config/docker-stack-$task_revision.env"
```

ต้องใช้ Python 3.11+ Helper ตรวจเจ้าของ/สิทธิ์ config, profile, SHA256 ของ GGUF, GPU UUID และว่า DRM card/render node ตรงกับ PCI bus ของ GPU ที่เลือก ก่อนสร้าง `~/search-tool/config/docker-stack.env` แบบ 600 **ไฟล์ใหม่เท่านั้น** ไม่แก้ config หรือบริการ ถ้าพาธโมเดลต่างใช้ `--model /absolute/path/...gguf`; ถ้า DRM node เปลี่ยนใช้ `--card-device`/`--render-device` ตามที่ตรวจจริง ไม่ตั้ง permission เป็น 666

ไฟล์ metadata ใหม่นี้แยกจาก `docker-compose.env` ของ API-only เพื่อให้ rollback ใช้ของเดิมได้ รุ่นถัดไปใช้ `--output` ชื่อใหม่และกำหนด `SEARCH_COMPOSE_ENV` แยกตาม release ห้ามเขียนทับค่าที่กำลังใช้งานโดยอัตโนมัติ

```bash
dc() { bash deploy/compose.sh "$@"; }
embedding_dc() { bash deploy/compose.sh --embedding "$@"; }
dc config --quiet
embedding_dc config --quiet
dc build --pull
embedding_dc build --pull
```

Build API และ embedding ขณะของเดิมยังรันได้ การ compile Vulkan ใช้ CPU/RAM และอาจใช้เวลาหลายนาที จัดทรัพยากรกับโหลดจริงก่อน ไม่สรุปว่า build ผ่านจนคำสั่งจบโดยไม่มี error

## 4. Preflight ก่อนหยุดของเดิม

```bash
dc run --rm --no-deps --entrypoint node api --version
embedding_dc run --rm --no-deps embedding --check
dc run --rm --no-deps --entrypoint node api dist/search-api/src/scripts/check-server-startup.js
```

ต้องได้ Node 24, `embedding_container_ready` และ `server_startup_ready` ตามลำดับ `--check` ตรวจ SHA/runtime และ `--list-devices` แต่ไม่โหลดโมเดลหรือเปิดพอร์ต จึงไม่เปิดโมเดลซ้อนของเดิม หาก toolkit/Vulkan ใช้งานไม่ได้ให้หยุดขั้นตอน โดยคง systemd embedding เดิมไว้

โมเดลใน container mount ที่ `/models/Qwen3-Embedding-0.6B-Q8_0.gguf` แต่ใช้ `--alias` เท่ากับ `EMBEDDING_MODEL` เดิม เพื่อคง model identity ที่ provider ตรวจ ไม่แก้ profile/hash ในฐาน หากมี optional API key จะอ่านจาก config และสร้างไฟล์ 600 ใน tmpfs ส่วนตัว ไม่ส่ง key ใน argv หรือ Compose environment

## 5. สำรองแล้วสลับเฉพาะเมื่อได้รับอนุญาต deploy

ขั้นตอนนี้สำหรับสถานะที่ API เดิมอยู่ใน Docker release `3b8e819` และ embedding อยู่ใน `search-embedding.service` หากต่างออกไปต้องปรับ rollback ให้ตรงก่อน สำรอง unit ที่ใช้งานจริงและเก็บ host binary/GGUF/source เดิมไว้:

```bash
task_backup="$HOME/search-tool/docker-migration-$task_revision"
mkdir -m 700 "$task_backup"
systemctl --user is-enabled search-embedding.service > "$task_backup/embedding-enabled.txt" || true
systemctl --user is-active search-embedding.service > "$task_backup/embedding-active.txt" || true
systemctl --user show search-embedding.service --property=FragmentPath --value
readlink -f "$HOME/search-tool/current" > "$task_backup/current-before.txt"
install -m 600 "$HOME/.config/systemd/user/search-embedding.service" "$task_backup/search-embedding.service"
install -m 600 "$HOME/search-tool/docker-api.sh" "$task_backup/docker-api.sh"
```

หาก FragmentPath ไม่ตรงกับไฟล์ที่สำรอง หรือ unit เดิมไม่ได้ทำงานตามที่คาด ให้หยุดทบทวนก่อน เก็บ Compose/config/image ของ API-only เดิมไว้ ไม่ prune

**API จะมีช่วงหยุดบริการตั้งแต่ตรงนี้** หยุด API ก่อนเปลี่ยนโมเดล ไม่หยุด PostgreSQL/Grafana/Docker daemon:

```bash
bash "$HOME/search-tool/docker-api.sh" stop api
systemctl --user disable --now search-embedding.service
sudo ss -ltnp '( sport = :8081 or sport = :3100 )'
```

ทั้งสองพอร์ตต้องว่าง ถ้ายังมี listener ให้ตรวจผู้ครอบครอง ไม่ kill โดยเดา จากนั้น:

```bash
embedding_dc up -d --no-build --wait --wait-timeout 300 embedding
dc run --rm --no-deps --entrypoint node api dist/search-api/src/scripts/check-server-startup.js
dc up -d --no-build --wait --wait-timeout 300 api
dc ps
embedding_dc logs --tail 50 embedding
dc logs --tail 50 api
curl --noproxy '*' --fail --max-time 5 http://100.116.20.59:3100/health
```

ต้องผ่านทุกคำสั่งก่อนส่งมอบ ถ้า `/health` ผ่าน ให้ตรวจ `/ready` เพิ่มด้วย (`503` ครั้งแรกอาจหมายถึงกำลังตรวจฐาน ให้เรียกซ้ำหลัง probe จบ) และตรวจ embedding/profile ด้วย `server:check` ตามขั้นตอน release เพราะ `/ready` ยืนยันทางค้นหา keyword ไม่ได้ยืนยันว่า hybrid พร้อม หากโมเดลล่ม API ยังเริ่มและใช้ keyword fallback ได้ Compose healthcheck ของ API ยังคงตรวจ `/health` และ Compose ไม่ restart บริการเมื่อ unhealthy เพราะกำหนด restart เป็น no

## 6. ตรวจจากผู้เรียกและถอน unit เดิม

บน Mac/เครื่องเพื่อนใน Tailscale ในสำเนาที่ build แล้ว ใส่ caller token ใน `SEARCH_PEER_API_TOKEN` ใน `.env`:

```bash
npm run api:peer-check -- --url http://100.116.20.59:3100
```

ต้องได้ `peer_integration_ready` และ `semantic_available: true` ตรวจ auth, strict JSON, search, details, draft hidden, identity และ clarification ถ้าเป็น fallback ให้ตรวจ warnings ก่อนรับงาน หาก fixture สินค้าเปลี่ยนให้ตรวจข้อมูลจริง ไม่เพิ่มสิทธิ์หรือแก้สินค้าเพื่อให้ smoke ผ่าน

หลังทั้ง container healthy และ peer ผ่านแล้วจึงลบ **เฉพาะ unit embedding เดิม** บน Ubuntu:

```bash
test -f "$task_backup/search-embedding.service" && \
  rm -- "$HOME/.config/systemd/user/search-embedding.service"
systemctl --user daemon-reload
systemctl --user reset-failed search-embedding.service 2>/dev/null || true
```

ไม่ลบ systemd ของ Ubuntu ไม่ลบ PostgreSQL/monitoring services, source/binary/model เดิม หรือ backup ระหว่างตรวจรับ Unit templates และตัว installer systemd ถูกถอนจาก repo แล้ว; rollback อาศัยสำเนาจริงของเซิร์ฟเวอร์ ไม่สร้าง unit ใหม่จากค่าที่เดา

## 7. คำสั่งประจำวัน

จาก `Search-System` ของ release นี้ หรือใช้พาธเต็มถึง `deploy/compose.sh` หลังเข้า SSH ใหม่:

```bash
bash deploy/compose.sh --embedding up -d --no-build --wait --wait-timeout 300
bash deploy/compose.sh up -d --no-build --wait --wait-timeout 300
bash deploy/compose.sh --embedding ps
bash deploy/compose.sh ps
bash deploy/compose.sh --embedding logs --tail 50 -f embedding
bash deploy/compose.sh logs --tail 50 -f api
bash deploy/compose.sh stop
bash deploy/compose.sh --embedding stop
bash deploy/compose.sh restart api                             # restart เฉพาะ API
```

หลัง reboot ให้ Tailscale/ฐานพร้อม แล้วเริ่ม Embedding ให้ healthy ก่อนเริ่ม Search API ห้ามเปิด wrapper API-only เดิมพร้อมกับ stack ใหม่นอกขั้นตอน rollback หาก replace config/model bind mount ด้วย inode ใหม่ให้ recreate container หลังวางแผนเปลี่ยน config ไม่ใช้ restart อย่างเดียว

## 8. Rollback กลับ API-only Docker + host embedding

ใช้เมื่อย้ายจาก `3b8e819` ตามขั้นตอนข้างต้น รันบน Ubuntu ใน release ใหม่:

```bash
dc stop api
embedding_dc stop embedding
sudo ss -ltnp '( sport = :8081 or sport = :3100 )'
```

ต้องไม่มี listener ของ containers ใหม่ แล้วคืน unit จากสำเนา:

```bash
install -m 600 "$task_backup/search-embedding.service" "$HOME/.config/systemd/user/search-embedding.service"
systemctl --user daemon-reload
systemctl --user start search-embedding.service
systemctl --user status search-embedding.service --no-pager
journalctl --user -u search-embedding.service -n 50 --no-pager
if [ "$(cat "$task_backup/embedding-enabled.txt")" = enabled ]; then
  systemctl --user enable search-embedding.service
fi
```

ตรวจโมเดลพร้อมก่อนเริ่ม API-only:

```bash
bash "$HOME/search-tool/docker-api.sh" run --rm --no-deps --entrypoint node api dist/scripts/check-server-startup.js
bash "$HOME/search-tool/docker-api.sh" up -d --no-build --wait --wait-timeout 150 api
curl --noproxy '*' --fail --max-time 5 http://100.116.20.59:3100/health
```

รัน peer check จาก Mac ซ้ำ ตรวจ semantic พร้อม ไม่ย้อนหรือลบฐาน/เวกเตอร์/config และไม่เปิด API systemd ที่เลิกใช้ไปแล้ว

การย้อนรุ่น Docker หลังย้ายครบแล้วให้เก็บ image IDs, Compose source และ metadata/config ของทั้งคู่ไว้ตาม release หยุด stack ใหม่ แล้วใช้ source/env/image เดิมที่เคยตรวจผ่านเปิดทั้งคู่ ห้าม rebuild tag เดิมเพื่ออ้างว่าเป็น artifact เดิม

## การตรวจโค้ดและบันทึกผล

```bash
npm run typecheck
npm run build
npm test
npm run test:docker
```

`test:docker` ใช้ Python 3.11+ ทดสอบ config/permission/checksum, runtime/GPU guards, port conflict, identity/auth และ health โดยใช้ fixtures ไม่เปิดโมเดลหรือเชื่อม production สำหรับการตรวจรับจริงต้องทำ image build, GPU preflight และ peer smoke บน Ubuntu ตามข้อ 3–6 พร้อมบันทึก revision, image IDs, วันเวลาและผลที่ไม่มี secrets

ผลตรวจบนเครื่องพัฒนาของ commit นี้: Node v24.19.0 ผ่าน typecheck/build และ npm test 1,274/1,274; Python 3.14.7 ผ่าน deployment tests 11/11; Compose CLI ทางการ v5.7.0 ตรวจ config และ dependency/GPU/mount/restart settings ผ่านด้วย fixture metadata ตรวจลิงก์ Markdown และ shell syntax ผ่าน เครื่องนี้ไม่มี Docker Engine จึงยังไม่ยืนยัน image build, NVIDIA/Vulkan ใน container หรือ production smoke และไม่มีการ deploy, push, หยุด/restart หรือลบ service บนเซิร์ฟเวอร์ในงาน commit นี้
