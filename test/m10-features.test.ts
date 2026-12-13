import { describe, expect, it } from 'vitest'
import { createTestCtx } from './helpers.js'

const { inject, rawRequest, db } = createTestCtx()

describe('消息弹出开关/删除 + 快捷短语 + 家长链接 + 创建教师账号', () => {
  let teacherToken: string
  let kioskToken: string
  let classId: number
  let stuId: number
  let msgId: number

  it('准备', async () => {
    const admin = await inject({
      method: 'POST',
      url: '/api/auth/activate',
      payload: { code: 'TESTBOOT', name: '管理员', password: 'admin123' },
    })
    const inv = await inject({
      method: 'POST',
      url: '/api/admin/invites',
      payload: { role: 'teacher' },
      headers: { authorization: `Bearer ${admin.json().token}` },
    })
    const teacher = await inject({
      method: 'POST',
      url: '/api/auth/activate',
      payload: { code: inv.json().code, name: '张老师', password: 'teach123' },
    })
    teacherToken = teacher.json().token
    const cls = await inject({
      method: 'POST',
      url: '/api/classes',
      payload: { name: '高二6班' },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    classId = cls.json().class.id
    const stu = await inject({
      method: 'POST',
      url: `/api/classes/${classId}/students`,
      payload: { name: '陈一' },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    stuId = stu.json().student.id
    await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/student-pass`,
      payload: { password: '1234' },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    kioskToken = (
      await inject({
        method: 'POST',
        url: `/api/classes/${classId}/kiosk-login`,
        payload: { password: '1234' },
      })
    ).json().token
  })

  it('发送带弹屏开关的消息（popup: false 不弹）', async () => {
    const res = await inject({
      method: 'POST',
      url: `/api/classes/${classId}/messages`,
      payload: { body: '安静自习', popup: false },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().message.popup).toBe(false)
    msgId = res.json().message.id

    const res2 = await inject({
      method: 'POST',
      url: `/api/classes/${classId}/messages`,
      payload: { body: '请注意', popup: true },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(res2.json().message.popup).toBe(true)
  })

  it('历史返回 popup 字段且过滤已删除', async () => {
    const read = await inject({
      method: 'GET',
      url: `/api/classes/${classId}/messages`,
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(read.json().messages.every((m: any) => typeof m.popup === 'boolean')).toBe(true)
    expect(read.json().messages).toHaveLength(2)

    // 值日生删除自己认领身份的消息（先发一条再删）
    const send = await inject({
      method: 'POST',
      url: `/api/classes/${classId}/messages`,
      payload: { body: '测试删除', actor_student_id: stuId },
      headers: { authorization: `Bearer ${kioskToken}` },
    })
    expect(send.statusCode).toBe(200)
    const del = await inject({
      method: 'DELETE',
      url: `/api/classes/${classId}/messages/${send.json().message.id}`,
      headers: { authorization: `Bearer ${kioskToken}` },
    })
    expect(del.statusCode).toBe(200)
    const after = await inject({
      method: 'GET',
      url: `/api/classes/${classId}/messages`,
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(after.json().messages.some((m: any) => m.id === send.json().message.id)).toBe(false)
  })

  it('老师可删任意消息；值日生不能删老师消息', async () => {
    const del = await inject({
      method: 'DELETE',
      url: `/api/classes/${classId}/messages/${msgId}`,
      headers: { authorization: `Bearer ${kioskToken}` },
    })
    expect(del.statusCode).toBe(403)
  })

  it('寄语配置：默认内置 → 一言（含校验）→ 回内置', async () => {
    const def = await inject({
      method: 'GET',
      url: `/api/classes/${classId}/quote-config`,
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(def.json().config).toEqual({ source: 'builtin' })

    // 内置句子：自定义（句子+作者）与切换周期
    const withLines = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/quote-config`,
      payload: {
        source: 'builtin',
        refresh_minutes: 30,
        lines: [
          { text: '今天的句子', author: '班主任' },
          { text: '', author: '空句子应被忽略' },
        ],
      },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(withLines.statusCode).toBe(200)
    expect(withLines.json().config).toEqual({
      source: 'builtin',
      lines: [{ text: '今天的句子', author: '班主任' }],
      refresh_minutes: 30,
    })

    // 超长句子被拒绝
    const tooLong = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/quote-config`,
      payload: { source: 'builtin', lines: [{ text: '字'.repeat(81) }] },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(tooLong.statusCode).toBe(400)

    const badSource = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/quote-config`,
      payload: { source: 'gpt' },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(badSource.statusCode).toBe(400)

    const badCats = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/quote-config`,
      payload: { source: 'hitokoto', cats: ['x', 'z'] },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(badCats.statusCode).toBe(400)

    const put = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/quote-config`,
      payload: { source: 'hitokoto', cats: ['i', 'd'], max_length: 40 },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(put.statusCode).toBe(200)
    expect(put.json().config).toEqual({ source: 'hitokoto', cats: ['i', 'd'], max_length: 40, refresh_minutes: 0 })

    // 切换周期：有效值保留；低于下限 5 归零（每天一条）
    const withRefresh = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/quote-config`,
      payload: { source: 'hitokoto', cats: ['i', 'd'], max_length: 40, refresh_minutes: 45 },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(withRefresh.statusCode).toBe(200)
    expect(withRefresh.json().config.refresh_minutes).toBe(45)

    const tinyRefresh = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/quote-config`,
      payload: { source: 'hitokoto', cats: ['i', 'd'], max_length: 40, refresh_minutes: 2 },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(tinyRefresh.statusCode).toBe(200)
    expect(tinyRefresh.json().config.refresh_minutes).toBe(0)

    // 学生令牌可读不可写
    const stuPut = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/quote-config`,
      payload: { source: 'builtin' },
      headers: { authorization: `Bearer ${kioskToken}` },
    })
    expect(stuPut.statusCode).toBe(403)

    const back = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/quote-config`,
      payload: { source: 'builtin' },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(back.statusCode).toBe(200)
    expect(back.json().config).toEqual({ source: 'builtin', lines: [], refresh_minutes: 0 })
  })

  it('生日导入：按姓名匹配、校验格式、当天查询', async () => {
    const put = await inject({
      method: 'POST',
      url: `/api/classes/${classId}/students/birthdays`,
      payload: {
        birthdays: [
          { name: '陈一', birthday: '01-15' },
          { name: '不存在', birthday: '03-08' },
          { name: '陈一', birthday: '13-45' },
        ],
      },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(put.statusCode).toBe(200)
    expect(put.json().updated).toBe(1)
    expect(put.json().missing).toEqual(['不存在'])
    expect(put.json().invalid).toEqual(['陈一'])

    const rows = (await db.prepare('SELECT birthday FROM students WHERE id = ?').bind(stuId).all()) as Array<{ birthday: string }>
    expect(rows[0]?.birthday).toBe('01-15')

    // 班级详情接口必须回传 birthday，否则前端导入后重新拉取名单仍显示「未填」
    const detail = await inject({
      method: 'GET',
      url: `/api/classes/${classId}`,
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(detail.json().students.find((s: any) => s.name === '陈一')?.birthday).toBe('01-15')

    // 当天生日接口用客户端传的本地日期（Cloudflare Workers 的 UTC 会在北京凌晨算成前一天）
    const todayRes = await inject({
      method: 'GET',
      url: `/api/classes/${classId}/birthdays/today?day=2026-01-15`,
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(todayRes.json().day).toBe('2026-01-15')
    expect(todayRes.json().names).toEqual(['陈一'])
  })

  it('快捷短语：默认空 → 配置 → 读取', async () => {    const empty = await inject({
      method: 'GET',
      url: `/api/classes/${classId}/quick-phrases`,
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(empty.json().phrases).toEqual([])

    const put = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/quick-phrases`,
      payload: { phrases: ['作业收齐了', '请求老师来教室', '一切正常'] },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(put.statusCode).toBe(200)
    expect(put.json().phrases).toHaveLength(3)

    const read = await inject({
      method: 'GET',
      url: `/api/classes/${classId}/quick-phrases`,
      headers: { authorization: `Bearer ${kioskToken}` },
    })
    expect(read.json().phrases).toHaveLength(3)
  })

  it('管理员直接创建教师账号', async () => {
    const admin = await inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '管理员', password: 'admin123' },
    })
    const res = await inject({
      method: 'POST',
      url: '/api/admin/users',
      payload: { name: '新老师', password: 'newpass' },
      headers: { authorization: `Bearer ${admin.json().token}` },
    })
    expect(res.statusCode).toBe(200)

    const login = await inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '新老师', password: 'newpass' },
    })
    expect(login.statusCode).toBe(200)
  })

  it('家长链接：生成 → 公开读取（姓名脱敏）', async () => {
    await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/attendance`,
      payload: {
        day: '2026-11-15',
        entries: [{ student_id: stuId, slot: 'morning', status: 'late', note: '迟到 5 分钟' }],
      },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    const gen = await inject({
      method: 'POST',
      url: `/api/classes/${classId}/parent-link`,
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(gen.statusCode).toBe(200)
    const key = gen.json().key

    const view = await inject({ method: 'GET', url: `/api/parent/${key}` })
    expect(view.statusCode).toBe(200)
    const data = view.json()
    expect(data.class_name).toBe('高二6班')
    // 脱敏：不出现完整姓名「陈一」，出现「陈+首字母」
    expect(JSON.stringify(data)).not.toContain('陈一')
    expect(JSON.stringify(data)).toContain('陈')

    // 无效 key 404
    const bad = await inject({ method: 'GET', url: '/api/parent/wrongkey' })
    expect(bad.statusCode).toBe(404)
  })
})
