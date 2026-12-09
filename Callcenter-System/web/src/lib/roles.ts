// Role names on the web (STRUCTURE_UX "หน้า Admin: จัดการ role"). The value 'user' was 'staff'
// before migration 0014; the label was already "user".
import type { Role, RoleSource } from '../api/types'

export const ROLE_LABEL: Record<Role, string> = { user: 'user', dev: 'dev', admin: 'admin' }

/** What the person can do with each role, shown in the role dialog. */
export const ROLE_HINT: Record<Role, string> = {
  user: 'ตอบแชทลูกค้าของสาขาตัวเองเท่านั้น',
  dev: 'ดู Dashboard ระบบ ไม่เห็นแชทหรือข้อมูลลูกค้า',
  admin: 'เห็นแชทลูกค้าทุกสาขา เห็นเบอร์เต็ม จัดการพนักงานและสิทธิ์ทั้งหมด',
}

export const SOURCE_LABEL: Record<RoleSource, string> = { auto: 'อัตโนมัติ', manual: 'ตั้งเอง' }

export function roleLabel(role: Role | null): string {
  return role ? ROLE_LABEL[role] : 'ยังไม่มีสิทธิ์'
}

export function roleBadgeClass(role: Role | null): string {
  return `badge role-badge role-${role ?? 'none'}`
}
