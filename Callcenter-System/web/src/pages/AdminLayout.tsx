import { NavLink, Outlet } from 'react-router-dom'

/** Admin area: a small tab bar over its sub-pages (each page has its own h1). */
export default function AdminLayout() {
  return (
    <div className="admin">
      <nav className="subtabs" aria-label="เมนูผู้ดูแลระบบ">
        <NavLink to="/admin" end>
          พนักงาน
        </NavLink>
        <NavLink to="/admin/pending">รอกำหนดสิทธิ์</NavLink>
        <NavLink to="/admin/rules">กฎอัตโนมัติ</NavLink>
        <NavLink to="/admin/special">สิทธิ์พิเศษ</NavLink>
        <NavLink to="/admin/dispositions">ตัวเลือกปิดเคส</NavLink>
        <NavLink to="/admin/dashboard">Dashboard</NavLink>
      </nav>
      <Outlet />
    </div>
  )
}
