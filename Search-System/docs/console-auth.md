# Console Auth API v1

Console ใช้ session cookie แยกจาก Bearer token ของ Public Search และปิดเป็นค่าเริ่มต้น (`CONSOLE_DATABASE_ENABLED=false`) ไม่มีหน้าจอหรือ route สำหรับสร้างบัญชีผ่าน HTTP หน้าเว็บล็อกอินผ่าน API เดียวกัน ดู [คู่มือ frontend สำหรับรัน local](../frontend/README.md)

## เปิดสำหรับการพัฒนา

1. ใช้ [ฐาน Console แยก](console-database.md) รัน `npm run console:db:migrate:plan` แล้วตรวจแผนก่อน `npm run console:db:migrate:up` ต้องมี `0002_admin_auth`
2. สร้างบัญชีแรกด้วยค่า `CONSOLE_MIGRATION_DATABASE_*` ใน `.env` ตัวอย่างคำสั่งใน Bash:

   ```bash
   read -r -s -p 'Initial admin password: ' console_password
   printf '\n'
   printf '%s\n' "$console_password" | npm run console:admin:bootstrap -- your-admin
   unset console_password
   ```

   Username ใช้ตัวเล็ก `a–z`, `0–9`, `_`, `.` หรือ `-` ยาว 3–64 ตัวและเริ่มด้วยตัวอักษรหรือตัวเลข รหัสผ่านต้องไม่ว่างและยาวไม่เกิน 128 ตัวอักษร ใช้ stdin ไม่ส่งใน argument หรือ environment CLI ไม่พิมพ์รหัสและจะไม่เขียนทับบัญชีเดิม
3. ใน `.env` ตาม [แม่แบบ](../.env.example) ตั้งค่า runtime เป็นบัญชี `search_console_api` เปิด `CONSOLE_DATABASE_ENABLED=true` และให้ `CONSOLE_ORIGIN` ตรง origin ของ browser **ไม่มี trailing slash** แล้วรันจาก `Search-System/`:

   ```bash
   node --import tsx search-api/src/server.ts
   ```

HTTPS เป็นข้อกำหนดสำหรับ production; HTTP ใช้กับ dev loopback หรือ [Console ทดสอบที่เปิดให้ฟัง IPv4 ของ Tailscale โดยชัดเจน](console-compose-local.md#เข้า-console-ผ่านเลข-ip-ของ-tailscale) ถ้าฐาน Console ใช้ไม่ได้หรือ migration ยังไม่ครบ โปรเซสยังเริ่มได้ แต่ login/session ตอบ `503` เมื่อไม่สามารถยืนยันกับฐาน ดูการ mount ไฟล์แยกตาม role ใน [Compose สำหรับ Console ในเครื่อง](console-compose-local.md)

## สัญญา API

| คำขอ | เงื่อนไข | สำเร็จ |
|---|---|---|
| `POST /admin/api/v1/login` | `Origin` ตรงกับ config และ JSON `{"username":"…","password":"…"}` | `200` + session cookie ใหม่; หากมี session เดิมใน cookie จะ revoke |
| `GET /admin/api/v1/session` | cookie ที่ยังใช้งานได้ | `200` + `admin`, `expires_at`, `csrf_token` |
| `POST /admin/api/v1/logout` | cookie ที่ยังใช้งานได้, `Origin` ตรง และ `X-CSRF-Token` จาก login หรือ session | `200`, revoke session ในฐานและลบ cookie |
| `GET /admin/api/v1/readiness` | cookie ที่ยังใช้งานได้ | `200` + สถานะราย dependency; ดู [Readiness](readiness.md) |
| `GET /admin/api/v1/status`, `/metrics`, `/logs`, `/logs/:request_id`, `/events` | cookie ที่ยังใช้งานได้ | ดู [Console Monitoring API](console-monitoring.md) |
| `GET /admin/api/v1/playground/reference` | cookie ที่ยังใช้งานได้ | `200` + OpenAPI 3.1 |
| `POST /admin/api/v1/playground/search` | cookie ที่ยังใช้งานได้, `Origin` ตรง และ `X-CSRF-Token` | ดู [Console Search Playground API](console-playground.md) |
| `GET /admin/api/v1/catalog/*` | cookie ที่ยังใช้งานได้ | ดู [Console Catalog API](console-catalog.md) |
| `/admin/api/v1/jobs/*` | cookie ที่ยังใช้งานได้; POST ต้องตรวจ `Origin` และ `X-CSRF-Token` | ดู [Console Jobs API](console-jobs.md) |

Login คืน `admin`, `expires_at` และ `csrf_token` เหมือน session ทุกผลลัพธ์มี `version`, `request_id`, `status` และไม่ให้ cache เก็บ response ตัวอย่างสถานะ `401 invalid_credentials` ไม่บอกว่าชื่อผู้ใช้มีจริงหรือไม่, `401 unauthorized` คือ session ใช้ไม่ได้, `403 forbidden` คือ origin หรือ CSRF ไม่ผ่าน และ `429 rate_limited` มี `Retry-After`

## ข้อกำหนดด้าน session และ audit

- บัญชีเก็บ password hash แบบ salted scrypt; session token สุ่ม 256 บิต เก็บเฉพาะ hash ในฐาน และอายุสูงสุด 8 ชั่วโมงนับจาก login ไม่ต่ออายุจากการเปิดหน้า
- Cookie สำหรับ HTTPS ชื่อ `__Host-search_console` ตั้ง `Secure`, `HttpOnly`, `SameSite=Strict` และ `Path=/` ไม่มี `Domain`; dev HTTP ใช้ชื่อ `search_console_dev`
- Console ไม่ใช้ Bearer token และ Public Search ไม่ใช้ Console cookie ไม่มีการเปิด CORS
- Login จำกัด 8 ครั้งต่อ IP และ 60 ครั้งรวมต่อโปรเซสต่อหน้าต่าง 60 วินาที พร้อมจำกัดงานพร้อมกันไม่เกิน 2 งาน เป็น limiter ในหน่วยความจำที่รีเซ็ตเมื่อ restart ใช้ IP ของ connection โดยไม่เชื่อ forwarding header จากผู้เรียก; หลัง proxy อาจแชร์โควตาเดียวกัน
- Audit เก็บ `bootstrap`, `login_success`, `login_failure` และ `logout` พร้อมเวลา, request ID และ user ID เมื่อมี ไม่เก็บรหัสผ่าน, token, CSRF token, IP หรือชื่อผู้ใช้ที่ลองผิด รายการที่ถูกปฏิเสธก่อนตรวจรหัสผ่าน เช่น `429` ไม่เขียน audit ในฐาน
- การหมดอายุและการ revoke ใช้บังคับแล้ว การล้างข้อมูล session/audit เก่าและนโยบาย retention ยังไม่ได้เปิดใช้งาน

## ทดสอบ

```bash
node --import tsx --test tests/console-auth.test.ts
CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts
```

ชุด native สร้าง cluster ชั่วคราว ใช้ CLI bootstrap จริง และทดสอบ login/session/logout ผ่าน Fastify inject กับ PostgreSQL จริง ไม่ต้องเปิดเซิร์ฟเวอร์ของทีม
