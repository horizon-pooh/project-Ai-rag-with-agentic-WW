export default function NotReady() {
  return (
    <div className="notice" role="status">
      <strong>ระบบตั๋วยังไม่พร้อมใช้งาน</strong>
      <p>
        ฐานข้อมูลยังไม่มีตารางตั๋วและลูกค้า (DESIGN ข้อ 10 ขั้น 1 และ 4) ตอนนี้ยังเข้าสู่ระบบ
        และใช้หน้าจัดการพนักงานได้ตามปกติ
      </p>
    </div>
  )
}
