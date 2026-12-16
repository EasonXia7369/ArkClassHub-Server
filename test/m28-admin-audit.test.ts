import { describe, expect, it } from 'vitest'
import { createTestCtx } from './helpers.js'

const { inject, db } = createTestCtx()
const qget = (sql: string, ...p: any[]) => db.prepare(sql).get(...p) as any

describe('平台超管全域日志管理', () => {
  let platformToken: string
  let schoolAdminToken: string
  let teacherToken: string
  let schoolId: number

  it('准备：平台超管 + 学校 + 校管理员 + 教师账号', async () => {
    platformToken = (
      await inject({
        method: 'POST',
        url: '/api/auth/activate',
        payload: { code: 'TESTBOOT', name: '平台管理员', password: 'admin123' },
      })
    ).json().token

    const school = await inject({
      method: 'POST',
      url: '/api/admin/schools',
      payload: { name: '实验中学', admin_name: '王校长', admin_password: 'pass1234' },
      headers: { authorization: `Bearer ${platformToken}` },
    })
    expect(school.statusCode).toBe(200)
    schoolId = school.json().school.id

    const login = await inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '王校长', password: 'pass1234' },
    })
    expect(login.statusCode).toBe(200)
    schoolAdminToken = login.json().token

    const teacher = await inject({
      method: 'POST',
      url: '/api/admin/users',
      payload: { name: '张老师', password: 'teach1234', school_id: schoolId },
      headers: { authorization: `Bearer ${platformToken}` },
    })
    expect(teacher.statusCode).toBe(200)
    const tlogin = await inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '张老师', password: 'teach1234' },
    })
    teacherToken = tlogin.json().token
  })

  it('全局日志可查：包含平台全局与校级操作记录', async () => {
    const res = await inject({
      method: 'GET',
      url: '/api/admin/audit',
      headers: { authorization: `Bearer ${platformToken}` },
    })
    expect(res.statusCode).toBe(200)
    const logs = res.json().logs
    expect(logs.length).toBeGreaterThanOrEqual(2)
    const actions = logs.map((l: any) => l.action)
    expect(actions).toContain('创建教师账号') // 平台全局（class_id = null）
    const created = logs.find((l: any) => l.action === '创建学校')
    expect(created).toBeTruthy()
    expect(created.school_name).toBeNull() // 全局日志不挂班级，school_name 为空

    // 校管理员建班（班主任须为本校教师）→ 产生一条全局「创建班级」日志
    const zhang = qget("SELECT id, school_id FROM users WHERE name = '张老师'") as any
    expect(zhang.school_id).toBe(schoolId)
    const cls = await inject({
      method: 'POST',
      url: '/api/school/classes',
      payload: { name: '高一(1)班', teacher_id: zhang.id },
      headers: { authorization: `Bearer ${schoolAdminToken}` },
    })
    expect(cls.statusCode).toBe(200)
    const classId = cls.json().class.id

    // 班级级日志（class_id 非空）：school_name / class_name 应通过 JOIN 正确带出
    db.prepare(
      "INSERT INTO audit_logs (class_id, ts, actor, actor_id, action, detail) VALUES (?, datetime('now'), 'teacher', ?, '登记考勤', '早 · 张三 迟到')",
    ).run(classId, zhang.id)
    const after = await inject({
      method: 'GET',
      url: '/api/admin/audit',
      headers: { authorization: `Bearer ${platformToken}` },
    })
    const classLog = after.json().logs.find((l: any) => l.action === '登记考勤')
    expect(classLog.class_name).toBe('高一(1)班')
    expect(classLog.school_name).toBe('实验中学')
  })

  it('逐条删除：平台超管可删任意一条，再删报 404', async () => {
    const target = qget("SELECT id FROM audit_logs WHERE action = '创建学校'") as any
    expect(target).toBeTruthy()
    const res = await inject({
      method: 'DELETE',
      url: `/api/admin/audit/${target.id}`,
      headers: { authorization: `Bearer ${platformToken}` },
    })
    expect(res.statusCode).toBe(200)
    expect(qget('SELECT id FROM audit_logs WHERE id = ?', target.id)).toBeUndefined()

    const again = await inject({
      method: 'DELETE',
      url: `/api/admin/audit/${target.id}`,
      headers: { authorization: `Bearer ${platformToken}` },
    })
    expect(again.statusCode).toBe(404)
  })

  it('非平台超管无权删除：校管理员与教师均被拒（403）', async () => {
    const any = qget('SELECT id FROM audit_logs LIMIT 1') as any
    expect(any).toBeTruthy()
    const bySchoolAdmin = await inject({
      method: 'DELETE',
      url: `/api/admin/audit/${any.id}`,
      headers: { authorization: `Bearer ${schoolAdminToken}` },
    })
    expect(bySchoolAdmin.statusCode).toBe(403)
    const byTeacher = await inject({
      method: 'DELETE',
      url: `/api/admin/audit/${any.id}`,
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(byTeacher.statusCode).toBe(403)
    expect(qget('SELECT id FROM audit_logs WHERE id = ?', any.id)).toBeTruthy()

    const listByTeacher = await inject({
      method: 'GET',
      url: '/api/admin/audit',
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(listByTeacher.statusCode).toBe(403)
  })

  it('一键清空：清空后日志表为空', async () => {
    const before = qget('SELECT COUNT(*) AS n FROM audit_logs') as any
    expect(before.n).toBeGreaterThan(0)
    const res = await inject({
      method: 'DELETE',
      url: '/api/admin/audit',
      headers: { authorization: `Bearer ${platformToken}` },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().deleted).toBe(before.n)
    expect((qget('SELECT COUNT(*) AS n FROM audit_logs') as any).n).toBe(0)
  })
})
