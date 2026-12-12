# ประเมินผลค้นหา

แยกชุดทดสอบระหว่าง fixture กับชุดแค็ตตาล็อก:

- `tests/fixtures/search-evaluation-v1.json`: 139 กรณีทดสอบกับฐานแยก ครอบคลุมคำไทย/อังกฤษ คำผิด หมวดกว้าง สเปก หน่วย boolean ราคา ฟีเจอร์ แบรนด์ รุ่น draft และข้อขัดกัน เวกเตอร์ชุดนี้เป็น fixture ไม่ใช่คะแนนโมเดลจริง
- `tests/fixtures/search-category-evaluation-v1.json`: คำค้นสาธิตแบบแต่ง 10 กรณี แบ่ง development 5 และ holdout 5 เช่น OLED สำหรับดูหนัง ขาแขวนทีวีสำหรับห้องนั่งเล่น คำกำกวม รหัสที่ไม่รู้จัก และการเลือกหลายหมวด ใช้ label ที่อิง taxonomy ของ fixture
- `docs/examples/search-evaluation.catalogue.json`: 112 คำขอจาก published 90 รายการใน 6 หมวด ณ 29 ต.ค. 2026 เฉลยข้อเท็จจริงอ่านจากสเปกก่อนค้น ไม่สร้างเฉลยจากผลค้น

## อ่านคะแนน

รายงานแยกสถานะคำตอบ หมวด ตัวกรอง และอันดับสินค้า หมวดนับ precision/recall ของเซตและจำนวนที่ตรงทั้งเซต ตัวกรองตรวจ path รหัส ค่า และหน่วย; label ระบุหมวดและ operator เพิ่มได้ ชุดสินค้าที่ผ่านตัวกรองนับแยกเป็น `product_filters`

อันดับใช้ Precision@5, Recall@5, MRR@5 และ nDCG@5 โดย `grades` 3 หมายถึงตรงที่สุด 1 หมายถึงใกล้เคียง และ 0 ไม่ตรง ต้องมีเฉลยครบขอบเขตก่อนตั้ง `complete: true` ผลที่ยังไม่ตัดสินไม่ถูกนับเป็นไม่เกี่ยวข้อง แต่จะเว้นคะแนนและรายงานจำนวน `unjudged_results` ช่องที่วัดไม่ได้เป็น null ไม่ใช้ศูนย์แทน

ฐาน/เครือข่ายผิดพลาดเป็น `execution_error` ไม่กลายเป็นไม่มีสินค้าและไม่ผ่านการทดสอบ หมวดและตัวกรองที่มีเฉลยยังนับกรณีผิดพลาดไว้ในฐานจำนวน คะแนนอันดับแสดงเฉพาะกรณีที่มีป้ายครบและตอบได้ จึงต้องอ่านจำนวน error และ coverage ร่วมด้วย

`comparison.mean_ndcg_delta` เทียบ keyword กับ product hybrid เฉพาะคู่ที่มีคะแนนทั้งสองฝั่ง ใช้เซตหมวดเดียวกัน และฝั่ง hybrid ใช้เวกเตอร์จริง คู่ที่ขอบเขตเปลี่ยนรายงานแยกเป็น `scope_mismatch_pairs` ส่วน `category_comparison` เทียบ keyword กับ category semantic แยกต่างหาก: ความตรงของขอบเขตหมวด และจำนวนกรณีที่มีคำแนะนำตรงเฉลยอย่างน้อยหนึ่งหมวดในห้าอันดับแรก

`runs.*.by_category_selector` แยกคำขอที่ใช้ ID, ชื่อหมวด, ชื่อร่วมกับ ID และข้อความค้นหา ส่วน `by_split_and_tag` ใช้ดูรายกลุ่มโดยไม่รวม development กับ holdout ตัวชี้วัดคำแนะนำหมวดดูเฉพาะ path ที่ติดป้ายกำกับ กรณีที่ไม่มีคำแนะนำหรือคำขอล้มเหลวนับเป็น miss; เมื่อไม่มีป้ายกำกับเลย `mean_recall_at_k` เป็น `null` ข้อแนะนำเป็นคะแนนประกอบ ส่วนสถานะ `needs_clarification` ยังตรวจแยกจากการเลือกหมวดเอง

## รันกับ API จริง

เปิด DB tunnel และโมเดล รอ health ก่อน Node ใช้บัญชีค้นหาและ token เดิม เปิด API สอง terminal:

```bash
PORT=3000 SEARCH_CATEGORY_SEMANTIC_ENABLED=false SEARCH_PRODUCT_HYBRID_ENABLED=false npm run dev
```

```bash
PORT=3001 SEARCH_CATEGORY_SEMANTIC_ENABLED=false SEARCH_QUERY_CACHE_ENABLED=false npm run dev:hybrid
```

ปิดการเลือกหมวดด้วยเวกเตอร์ทั้งสองฝั่งเพื่อเปรียบเทียบการเรียงสินค้าในขอบเขตเดียวกัน ปิดแคชเพื่อให้ทดสอบการเรียกโมเดลตรง ๆ

อีก terminal:

```bash
mkdir -p reports
npm run search:evaluate -- --suite docs/examples/search-evaluation.catalogue.json --keyword-url http://127.0.0.1:3000 --hybrid-url http://127.0.0.1:3001 --out reports/catalogue-evaluation.json --limit 120 --seconds 300
```

สำหรับชุดคำค้นที่ติดป้ายคำแนะนำหมวดแล้ว ให้เพิ่ม endpoint ที่เปิด [Category Semantic](category-semantic-resolution.md) แบบเสนอหมวด และปิด Product Hybrid เพื่อแยกผลของ resolver:

```bash
PORT=3002 SEARCH_CATEGORY_SEMANTIC_ENABLED=true SEARCH_CATEGORY_SEMANTIC_AUTO_SELECT=false SEARCH_PRODUCT_HYBRID_ENABLED=false npm run dev:semantic
```

ส่ง `--category-url http://127.0.0.1:3002` เพิ่มใน CLI หรือใช้คู่กับ `--keyword-url` โดยไม่ส่ง `--hybrid-url` ให้ใช้พอร์ตแยกทุกโหมด `--split holdout` รันเฉพาะ holdout; ถ้าชุดนั้นไม่มีกรณีใน split ที่เลือก จะได้รายงาน `complete: false` ชุด fixture รันผ่าน integration tests เท่านั้น CLI จะไม่ส่งไปยัง API ของแค็ตตาล็อก

ใช้ URL loopback เท่านั้น ไม่ส่ง token ไป redirect ไม่พิมพ์ token/คำตอบดิบ/เวกเตอร์ และไม่ทับรายงานที่มีแล้ว ต้องเปลี่ยนชื่อไฟล์เมื่อรันซ้ำ รายงานอาจมี Article และป้ายกำกับ จึงควรเก็บในเครื่องและตรวจ diff ก่อนเพิ่ม Git

จำกัด 500 กรณีสูงสุด รันทีละคำขอ deadline ตรวจระหว่างคำขอและแต่ละ HTTP รอได้ไม่เกิน 20 วินาที จึงอาจเกินงบรวมได้ไม่เกินหนึ่ง HTTP คำสั่งไม่ import/backfill/แก้สถานะสินค้า

ก่อนเทียบให้หยุดงานแก้ข้อมูลและ backfill บันทึก corpus/profile ที่ใช้ CLI ไม่ตรวจ fingerprint ฐานเอง จึงรายงาน `corpus_verified: false`; อย่าเทียบคนละข้อมูลหรือคนละ profile แล้วสรุปว่าอันดับดีขึ้น

## เพิ่มเฉลย

คัดลอกชุด catalogue เปลี่ยน id/corpus_id/label_source/reviewed_by ตามผู้ตรวจจริง ระบุคำขอและเฉลยก่อนดูผลค้น ใช้ `strict_ids` เฉพาะเมื่อทราบสินค้าที่ผ่านครบและหน้าที่เรียกครอบคลุมทั้งหมด `top_ids` ใช้เมื่อต้องตรวจลำดับแน่นอน

สำหรับความเกี่ยวข้องด้านการใช้งาน ให้คนตรวจอ่านสินค้าทุกตัวในขอบเขตและให้ grades แยกจากผลเครื่องมือ ไม่ใช้คะแนนเวกเตอร์สร้าง grades เอง ชุดที่ให้มาวัดอันดับตามความจุ/พื้นที่: 3=ตรงตัวเลข 1=ระยะใกล้สุดถัดไป 0=อื่น ไม่แทนความเหมาะสมทุกด้านของสินค้า

holdout ของชุดจริงแยกทั้งหมวดตู้เย็นและเครื่องฟอกอากาศ รวม 36 กรณี ไม่ใช้ปรับ threshold แล้วอ้างว่าเป็นผลทดสอบใหม่ ยังไม่เปลี่ยน RRF=60 หรือเกณฑ์เลือกหมวดอัตโนมัติ

เมื่อต้องการเพิ่มคำค้นจากผู้ใช้ ให้ใช้เฉพาะคำที่ได้รับอนุญาตและตัดข้อมูลส่วนบุคคล ระบุเจตนา หมวดที่ยอมรับได้ หรือว่าควรถามเพิ่มก่อนดูผลค้น สำหรับคำที่ควรถามเพิ่ม ให้ใส่ `expected.status: "needs_clarification"` และเพิ่ม `category_suggestions` เมื่อมีเฉลยหมวดที่ควรเสนอ เช่น `{"path":"/filters/category_query","relevant_ids":["TV0108"]}` ใช้รหัสจาก corpus ที่ทดสอบจริง และแยกกลุ่มเจตนาซ้ำหรือข้อความแปลงรูปไว้ใน split เดียวกัน

ผล [29 ต.ค. 2026](search-evaluation-results.md) เป็นการวัด product hybrid บนแค็ตตาล็อกข้อมูลจำลองเดิม ชุดล่าสุดยังไม่ได้วัดกับคำค้นหรือเฉลยผู้ใช้จริงหรือรันโมเดลจริงซ้ำ ผล fixture ใช้ตรวจ regression เท่านั้น

`npm test` รัน fixture โดยไม่เรียกโมเดลจริง ส่วน native ใช้ cluster ทดสอบใหม่ตามคู่มือ [PostgreSQL แยก](native-embedding-tests.md)
