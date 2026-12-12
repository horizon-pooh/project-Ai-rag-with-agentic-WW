# Commit 69 — แยกซอร์สและการ deploy ของระบบค้นหา

- ชื่อ commit: `refactor(search): split service sources and deployment images`
- สาขาทดสอบ: `feature/search-dev-console`

โค้ดแยกเป็น `search-api/src/`, `console-api/src/`, `frontend/src/` และ `shared/src/` GitHub Actions สร้าง image ของ Search API, Console API/worker, หน้าเว็บ และ migration แยกกัน ส่วน image GPU ใช้ซอร์สและโมเดลเดิมผ่าน `compose.embedding.yaml`

หน้า Console ยังใช้พอร์ต `3190` และ origin เดิม โดย frontend ส่ง API ต่อไปที่ `127.0.0.1:3191` โหมด local เดิมยังใช้ bundled runtime ได้ มี Compose สามไฟล์สำหรับ Search, Console และ Embedding และไม่มีการเปลี่ยน schema ฐานข้อมูลใน commit นี้

## ผลตรวจ

- Backend ผ่าน 1,333 ครั้ง ข้าม 2; frontend ผ่าน 40; Docker helpers ผ่าน 11; typecheck และ build ผ่าน
- ตรวจ Compose ทั้งสามไฟล์และโหมด Console local ด้วย Compose CLI; ตรวจไฟล์ entrypoint ที่คอมไพล์แล้วและการหา Vite assets
- ยังต้องตรวจ image จาก CI และทดสอบเปิด Console, ล็อกอิน, worker และโมเดลที่ BPLUTONIX ก่อนนำขึ้น `main`
