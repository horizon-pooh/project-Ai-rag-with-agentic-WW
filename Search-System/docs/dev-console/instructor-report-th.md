# รายงานส่งอาจารย์ — Search Dev Console

**ผลส่งมอบ:** ต้นแบบ Console สำหรับตรวจสอบการค้นหาสินค้าและสาธิตการดูแลข้อมูลค้นหาในเครื่องทดสอบ ผู้ดูแลสามารถตามคำขอจาก Playground ไปถึงหลักฐานการจัดอันดับ ตรวจเอกสารและเวกเตอร์ของสินค้า และทบทวนผลกระทบก่อนแก้ข้อมูลหรือเปิดใช้ Configuration

## วัตถุประสงค์และการออกแบบ

1. **อธิบายผลค้นหาได้:** ใช้ Request ID เชื่อม Playground, Requests และ System Logs เพื่อดู SQL entry point, เวลาของแต่ละขั้น และหลักฐานคะแนน keyword/vector/RRF หรือเหตุผลที่ fallback
2. **ควบคุมการแก้ข้อมูล:** ใช้แค็ตตาล็อกเดิม `supabase_db_product` โดย `products.id` เป็น Article ID และ `products.category_id` อ้างหมวด แยก preview/confirm สำหรับ Sync ราคาและ Transform; แยก dry-run จากงานเขียนเวกเตอร์
3. **แยกหน้าที่และตรวจสอบย้อนหลัง:** Fastify เสิร์ฟเว็บและ API; ฐาน `search_console` แยกการยืนยันตัวตน ประวัติและคิวออกจากแค็ตตาล็อก ใช้ runtime, worker และ migrator คนละ role; การเปิด Configuration ต้องผ่านการตรวจและการยืนยันจาก runtime

## หลักฐานที่ตรวจแล้ว

| หัวข้อ | ผล | เวอร์ชันอ้างอิง |
|---|---|---|
| การค้นหาและจัดอันดับ | Chromium ส่ง `OLED` พร้อมตัวกรอง `AT0048 eq 55 inch`; Request ID `64dc92c5-c936-44e8-a3d3-f76bdf0ef8e6` แสดง `hybrid-v2`, ค่า RRF และหลักฐานตัวกรอง; กรณี coverage ไม่ครบแสดง Keyword fallback | [`1eca698` · Commit 62](../progress/commit-62.md) |
| ข้อมูลและการกู้คิว | Sync เปลี่ยนราคาหนึ่งรายการโดย hash เดิม; Transform ทำให้เวกเตอร์ `stale`; dry-run เขียน 0 เวกเตอร์ ส่วน write job เขียน 4 เวกเตอร์ คิวงานเดิมเดินต่อเมื่อเริ่ม worker ใหม่ | [`1eca698` · Commit 62](../progress/commit-62.md) |
| Configuration และการเข้าถึง | Session ที่ถูกเพิกถอนระหว่าง review กลับหน้าเดิมหลัง login โดยไม่เปิดค่าเอง; เวอร์ชันใหม่ Active หลัง API/worker ตอบรับครบ; ทดสอบคีย์บอร์ด ภาษาไทย/อังกฤษ และ viewport จำลอง 390 px | [`bb2fd62` · Commit 58](../progress/commit-58.md), [`1eca698` · Commit 62](../progress/commit-62.md) |
| การประเมินผลค้นหา | ชุดหาหมวดจำลองผ่าน 10/10 ต่อโหมด แยก development และ holdout; คำแนะนำหมวดติด 5 อันดับแรก 4/4 ในชุดที่มีเฉลยคำแนะนำ | [`2374eca` · Commit 59](../progress/commit-59.md) |
| การเปิดระบบและการกู้ข้อมูล | เว็บบน Fastify และ HTTPS บน loopback ผ่าน; ซ้อมกู้สองฐานไป cluster แยก ตรวจ migration ledger, ราคา, alias, งานและ draft จากนั้นทดสอบ Search/Admin API ของ backend สองรุ่นกับฐานที่กู้ | [`5b3942e` · Commit 61](../progress/commit-61.md), [Commit 63](../progress/commit-63.md) |

[ตารางเทียบขอบเขตครบ 34 ข้อ](../progress/commit-62.md#เทียบขอบเขต-34-ข้อ) ระบุแยกว่าข้อใดยืนยันใน Browser ข้อใดมี regression test และข้อใดส่งมอบได้บางส่วน ผลรอบ E2E: Backend ผ่าน 1,326 ครั้งและข้าม 2 กรณี opt-in; Frontend 43/43; Native PostgreSQL 17/17 รวมทั้ง typecheck และ build ผ่าน

## ขอบเขตและงานที่ยังต้องยืนยัน

- **ข้อมูลต้นทาง:** เดโมใช้ข้อมูลสินค้าจำลองที่มีอยู่และ Sync เฉพาะราคา ยังไม่มี connector ต้นทาง, category import หรือ lifecycle การเพิ่มและเลิกขายสินค้า ตัด MC จากเดโมเนื่องจากไม่มี mapping ในข้อมูลที่ตรวจ
- **คุณภาพการค้นหา:** HTTP provider และเวกเตอร์ใน E2E เป็น fixture ใช้ยืนยันการเชื่อมต่อและการทำงานของระบบ ยังต้องประเมินโมเดลจริงด้วยคำค้นและเฉลยจากผู้ใช้จริง
- **การปฏิบัติการ:** Overview ยังไม่มี worker readiness probe; Jobs อัปเดตด้วย polling; worker concurrency กำหนดตอน deploy ตรวจ Compose config แล้ว แต่ยังไม่ได้ทดสอบ image build/up และ log rotation บน Docker Engine
- **การส่งขึ้นระบบจริง:** หลักฐานรอบนี้มาจากเครื่องทดสอบ ยังไม่เปิด Console บน BPLUTONIX การทดสอบบนเครื่องเป้าหมายและการสลับระบบจริงต้องได้รับอนุมัติก่อน

**เปิดดูงาน:** [คู่มือเปิดระบบ สาธิต และกู้คืน](demo-and-recovery-th.md) · [Roadmap และ Git hashes](commit-roadmap-th.md)
