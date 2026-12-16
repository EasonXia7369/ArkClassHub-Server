import { describe, expect, it } from 'vitest'
import dayjs from 'dayjs'
import { createTestCtx } from './helpers.js'
import { parityOfWeek, parseTimetableConfig } from '../src/routes/timetable.js'

const { inject } = createTestCtx()

describe('课表单双周与作息时间表（0027）', () => {
  let teacherToken: string
  let classId: number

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
      payload: { name: '高一(3)班' },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    classId = cls.json().class.id
  })

  it('parityOfWeek：学期第一周为单周，第二周为双周，未配置为 all', () => {
    expect(parityOfWeek({}, '2026-12-16')).toBe('all')
    // 2026-12-14 是周一：当周 = 第 1 周（单周），下周 = 第 2 周（双周）
    expect(parityOfWeek({ term_start: '2026-12-14' }, '2026-12-16')).toBe('odd')
    expect(parityOfWeek({ term_start: '2026-12-14' }, '2026-12-21')).toBe('even')
    // 学期未开始回落 all
    expect(parityOfWeek({ term_start: '2027-01-01' }, '2026-12-16')).toBe('all')
    expect(parseTimetableConfig('not-json')).toEqual({})
  })

  it('保存作息时间表并校验格式', async () => {
    const bad = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/timetable-config`,
      payload: { slots: [{ start: '7:00', end: '07:30' }] },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(bad.statusCode).toBe(400)

    const ok = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/timetable-config`,
      payload: {
        term_start: '2026-12-14',
        slots: [
          { start: '07:00', end: '07:30' },
          { start: '07:50', end: '08:30' },
        ],
      },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(ok.statusCode).toBe(200)

    const detail = await inject({
      method: 'GET',
      url: `/api/classes/${classId}`,
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    const cfg = parseTimetableConfig(detail.json().class.timetable_config)
    expect(cfg.term_start).toBe('2026-12-14')
    expect(cfg.slots?.[1]).toEqual({ start: '07:50', end: '08:30' })
  })

  it('today 按当周奇偶解析：单周行覆盖每周行，并回传真实起止时间', async () => {
    const today = dayjs().format('YYYY-MM-DD')
    const wd = dayjs(today).day() === 0 ? 7 : dayjs(today).day()
    const parity = parityOfWeek({ term_start: '2026-12-14' }, today)

    // 「每周」行 + 「单周」行（同节次覆盖）+「双周」行（不应出现在单周里）
    await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/timetable`,
      payload: { weekday: wd, parity: 'all', periods: [{ period: 1, subject: '早读' }, { period: 2, subject: '语文' }] },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/timetable`,
      payload: { weekday: wd, parity: 'odd', periods: [{ period: 2, subject: '数学' }, { period: 3, subject: '物理' }] },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/timetable`,
      payload: { weekday: wd, parity: 'even', periods: [{ period: 2, subject: '化学' }] },
      headers: { authorization: `Bearer ${teacherToken}` },
    })

    const res = await inject({
      method: 'GET',
      url: `/api/classes/${classId}/timetable/today`,
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.parity).toBe(parity)
    const byP = new Map<number, any>(body.periods.map((p: any) => [p.period, p]))
    expect(byP.get(1).subject).toBe('早读')
    expect(byP.get(2).subject).toBe(parity === 'odd' ? '数学' : '化学')
    if (parity === 'odd') expect(byP.get(3).subject).toBe('物理')
    else expect(byP.has(3)).toBe(false)
    // 作息时间：第 1 节 07:00-07:30，未配置的第 3 节为 null
    expect(byP.get(1).start_time).toBe('07:00')
    expect(byP.get(1).end_time).toBe('07:30')
    expect(byP.get(2).start_time).toBe('07:50')
  })

  it('非法 parity 被拒绝', async () => {
    const bad = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/timetable`,
      payload: { weekday: 1, parity: 'week1', periods: [] },
      headers: { authorization: `Bearer ${teacherToken}` },
    })
    expect(bad.statusCode).toBe(400)
  })
})
