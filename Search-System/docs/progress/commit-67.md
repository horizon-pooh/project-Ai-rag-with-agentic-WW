# Commit 67 — เปิด CI สำหรับ Docker images ของ Search-System

- Parent: `9320812cfabf1935310627de88ebb3daef8d47b6`
- ชื่อ commit: `ci(search): build and publish release images`

GitHub Actions ตรวจ typecheck, backend, frontend, Console build และ Docker helper tests เมื่อ push งาน Search-System ไปที่ `feature/search-dev-console` จากนั้นจึง build `runtime` และ `console-migration` และ publish ไป GHCR ด้วย commit SHA ตัว migration image รวม `node-pg-migrate` และตรวจ import ตอน build

รอบนี้ใช้ตรวจ CI กับโค้ดถึง Commit 66; งานจัดการข้อมูลและ Monitoring รุ่นถัดไปยังอยู่ในเครื่องพัฒนา การกด deploy ใน Arcane เป็นคนละขั้นกับ CI

## ผลตรวจ

- ตรวจจาก snapshot ที่มีเฉพาะฐาน Commit 66 กับ Dockerfile ใหม่: Backend 1,327 ผ่าน / 2 opt-in ข้าม, Frontend 43/43, Docker helper 11/11 และ typecheck / Console build ผ่าน
- รอผล GitHub Actions และการดึง image จาก GHCR บน BPLUTONIX
