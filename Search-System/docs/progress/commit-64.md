# Commit 64 — รวมไฟล์ตั้งค่าและจัดโครงสร้าง Frontend

- วันที่อัปเดต: 11 ธันวาคม 2569
- Parent Git hash: `97535e7683cfbb2a0cb25cfd32f4d92b3035e981` (`feature/search-dev-console`)
- ชื่อ commit: `refactor(search): consolidate environment and organize console frontend`

## สิ่งที่ส่งมอบ

- ใช้ `.env` ไฟล์เดียวต่อเครื่องและ `.env.example` เป็นแม่แบบเดียวสำหรับ Search API, Console และคำสั่ง CLI; แยก `SEARCH_PEER_API_TOKEN` จาก token ที่ API ใช้รับคำขอ
- `server:configure` สร้าง JSON เฉพาะ role จากไฟล์ต้นทางเดียว ใช้ได้ทั้งบนเครื่องและ BPLUTONIX แยก config ที่ใช้กับ API, worker และ migrator โดยไม่เขียนทับไฟล์เดิม
- ย้ายไฟล์ `frontend/src` เข้า `app/`, `features/` และ `shared/` อัปเดต imports และ tests โดยคงเส้นทางหน้าเดิม

## ผลตรวจ

- Backend 1,326 ผ่าน / 2 opt-in ข้าม; Frontend 43/43; Native PostgreSQL 17/17; Docker helper 11/11; typecheck และ `build:console` ผ่าน
- สร้าง JSON ทั้งสี่แบบจาก `.env` ทดสอบไฟล์เดียว ตรวจขอบเขต credentials, สิทธิ์ `0600` และการไม่เขียนทับไฟล์เดิม
- ทดสอบ Console deep link, ไฟล์ JS และการเข้าสู่ระบบกับ fixture PostgreSQL ในเครื่อง การอัปเดตบริการบน BPLUTONIX เป็นขั้นตอนแยกหลังส่ง release
