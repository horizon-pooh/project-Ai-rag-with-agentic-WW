# โมเดลสร้างเวกเตอร์

ใช้ Qwen3-Embedding-0.6B GGUF Q8_0 ผ่าน llama.cpp บน BPLUTONIX โดยเปิด service `embedding` ใน Compose เดียวกับ API ดูขั้นตอนติดตั้ง ย้ายระบบ และ rollback ใน [คู่มือ Docker](docker-deployment.md)

ค่าที่คงไว้: เวกเตอร์ 1,024 มิติ, context 2,048 token, pooling `last`, normalization `server_l2`, Vulkan0/GPU layers 99 และ runtime `b11753-d8d92973c` ไม่เปลี่ยนโมเดล/profile เพียงเพราะย้าย container

## เปิดบน Ubuntu

ใน `Search-System` ของ release ที่ติดตั้งและตั้งค่า Docker แล้ว:

```bash
bash deploy/compose.sh up -d --no-build --wait --wait-timeout 300
bash deploy/compose.sh ps
```

โมเดลฟังเฉพาะ `127.0.0.1:8081` API ฟังเฉพาะ `100.116.20.59:3100` ไม่เปิดโมเดลซ้อนผ่าน host launcher/systemd ใช้ Compose เปิดและปิดทั้งสองบริการ ส่วน restart API ไม่จำเป็นต้อง restart โมเดล

## พัฒนาจาก Mac

เปิด tunnel ในอีก terminal หลัง embedding container พร้อมแล้ว:

```bash
npm run embedding:tunnel
```

จาก Terminal พัฒนา:

```bash
curl --fail --max-time 5 http://127.0.0.1:18081/health
npm run embedding:check -- --live
```

ใช้ `.env.embedding.local` ส่วนตัว URL `http://127.0.0.1:18081/v1` สำหรับ Mac ส่วน API บน Ubuntu ยังคงใช้ `http://127.0.0.1:8081/v1` หากเปิด optional model API key ให้ตรวจด้วย embedding:check ซึ่งอ่าน key ส่วนตัว ไม่ใส่ key ตรง command line หรือพิมพ์ config ลง log

## การตรวจคำขอและ model identity

คง `EMBEDDING_MODEL` เดิมด้วย llama.cpp `--alias` แม้ตำแหน่ง GGUF ภายใน container เปลี่ยน ตัว provider ตรวจ alias, runtime build, artifact basename, มิติและ context ก่อน tokenize/embed คำค้นและเอกสารยังใช้ prefix ตาม profile เดิม

ไม่ตัดข้อความเกิน context เงียบ ๆ ผลต้องมีตัวเลขครบมิติ ไม่เป็นศูนย์ และ norm ใกล้ 1 รองรับ timeout, cancellation และ retry ตามขอบเขตเดิม ไม่เก็บข้อความหรือรหัสลับจาก provider ใน error

`configuration_hash` บอกชุดการตั้งค่า ไม่ใช่ SHA256 ของ GGUF; container ตรวจ SHA256 ไฟล์ที่ mount ก่อนเปิดโมเดลทุกครั้ง ดูงานลงทะเบียน/สร้างเวกเตอร์ใน [คู่มือ backfill](embedding-backfill.md) งานย้าย Docker ไม่ต้องลงทะเบียนโมเดลใหม่หรือ backfill ซ้ำ
