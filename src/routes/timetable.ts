import { Hono } from 'hono'
import dayjs from 'dayjs'
import type { AppContext } from '../types.js'
import { authenticate, readGuard, requireRole, teacherGuard } from '../auth.js'
import { audit } from '../audit.js'

export const timetableRoutes = new Hono<AppContext>()

export type WeekParity = 'all' | 'odd' | 'even'
const PARITIES: WeekParity[] = ['all', 'odd', 'even']
export const MAX_PERIOD = 16
const PARITY_LABEL: Record<WeekParity, string> = { all: '每周', odd: '单周', even: '双周' }

export interface TimetableConfig {
  term_start?: string
  slots?: Array<{ start?: string; end?: string }>
}

export function parseTimetableConfig(raw: string | null | undefined): TimetableConfig {
  if (!raw) return {}
  try {
    return JSON.parse(raw) ?? {}
  } catch {
    return {}
  }
}

const isHHMM = (v: unknown) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)

/** 当周单双周：学期第一周（term_start 所在周，周一为首日）记为第 1 周 = 单周 */
export function parityOfWeek(config: TimetableConfig, today: string): WeekParity {
  const ts = (config.term_start ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ts)) return 'all'
  const mondayOf = (d: string) => dayjs(d).subtract((dayjs(d).day() + 6) % 7, 'day')
  const diffDays = mondayOf(today).diff(mondayOf(ts), 'day')
  const weekIndex = Math.floor(diffDays / 7) + 1
  if (weekIndex < 1) return 'all' // 学期尚未开始，无单双周基准
  return weekIndex % 2 === 1 ? 'odd' : 'even'
}

const TIME_RE = /^(\d{2}):(\d{2})/
/** 节次 → 作息秒数（当日起始）；未配置返回 null */
export function slotSeconds(config: TimetableConfig, period: number): { start: number; end: number } | null {
  const s = config.slots?.[period - 1]
  if (!s?.start || !s?.end) return null
  const m1 = TIME_RE.exec(s.start)
  const m2 = TIME_RE.exec(s.end)
  if (!m1 || !m2) return null
  return { start: (+m1[1] * 60 + +m1[2]) * 60, end: (+m2[1] * 60 + +m2[2]) * 60 }
}

timetableRoutes.get('/api/classes/:id/timetable', authenticate, readGuard, async (c) => {
  const classId = Number(c.req.param('id'))
  const rows = (
    await c.env.DB.prepare(
      `SELECT weekday, period, week_parity, subject, teacher FROM timetable
       WHERE class_id = ?1 ORDER BY weekday, week_parity, period`,
    )
      .bind(classId)
      .all<any>()
  ).results
  return c.json({ timetable: rows })
})

/** 今日课程（大板展示）。按当周单双周解析：单/双周行优先于「每周」行。 */
timetableRoutes.get('/api/classes/:id/timetable/today', authenticate, readGuard, async (c) => {
  const classId = Number(c.req.param('id'))
  const today = dayjs().format('YYYY-MM-DD')
  const wd = dayjs(today).day() === 0 ? 7 : dayjs(today).day()
  const cls = await c.env.DB.prepare('SELECT timetable_config FROM classes WHERE id = ?1').bind(classId).first<{ timetable_config: string }>()
  const config = parseTimetableConfig(cls?.timetable_config)
  const parity = parityOfWeek(config, today)
  const rows = (
    await c.env.DB.prepare(
      `SELECT period, week_parity, subject, teacher FROM timetable
       WHERE class_id = ?1 AND weekday = ?2 AND subject != '' ORDER BY period`,
    )
      .bind(classId, wd)
      .all<any>()
  ).results
  // 解析规则：「每周」行打底，当周（单/双周）行覆盖同节次；无基准（term_start 未配）时只剩每周行
  const map = new Map<number, { period: number; subject: string; teacher: string }>()
  for (const r of rows) {
    if (r.week_parity === 'all') map.set(r.period, r)
  }
  if (parity !== 'all') {
    for (const r of rows) {
      if (r.week_parity === parity) map.set(r.period, r)
    }
  }
  const periods = [...map.values()]
    .sort((a, b) => a.period - b.period)
    .map((r) => {
      const sec = slotSeconds(config, r.period)
      const toHHMM = (v: number) => `${String(Math.floor(v / 3600)).padStart(2, '0')}:${String(Math.floor((v % 3600) / 60)).padStart(2, '0')}`
      return {
        period: r.period,
        subject: r.subject,
        teacher: r.teacher,
        start_time: sec ? toHHMM(sec.start) : null,
        end_time: sec ? toHHMM(sec.end) : null,
      }
    })
  return c.json({ day: today, weekday: wd, parity, periods })
})

/** 覆盖某天某周制的整日课表。body: { weekday, parity?, periods: [{period, subject, teacher}] } */
timetableRoutes.put(
  '/api/classes/:id/timetable',
  authenticate,
  requireRole('teacher', 'admin'),
  teacherGuard,
  async (c) => {
    const classId = Number(c.req.param('id'))
    const user = c.get('user')!
    const { weekday, parity = 'all', periods } = await c.req.json<{
      weekday?: number
      parity?: WeekParity
      periods?: Array<{ period: number; subject?: string; teacher?: string }>
    }>()
    if (!weekday || weekday < 1 || weekday > 7) {
      return c.json({ error: 'weekday 必须为 1-7' }, 400)
    }
    if (!PARITIES.includes(parity)) {
      return c.json({ error: 'parity 必须为 all / odd / even' }, 400)
    }
    if (!Array.isArray(periods)) return c.json({ error: 'periods 必须为数组' }, 400)
    for (const p of periods) {
      if (!p.period || p.period < 1 || p.period > MAX_PERIOD) {
        return c.json({ error: `period 必须为 1-${MAX_PERIOD}` }, 400)
      }
    }

    const kept = periods.filter((p) => (p.subject ?? '').trim())
    const stmts: D1PreparedStatement[] = [
      c.env.DB.prepare('DELETE FROM timetable WHERE class_id = ?1 AND weekday = ?2 AND week_parity = ?3').bind(
        classId,
        weekday,
        parity,
      ),
      ...kept.map((p) =>
        c.env.DB
          .prepare(
            'INSERT INTO timetable (class_id, weekday, period, week_parity, subject, teacher) VALUES (?1,?2,?3,?4,?5,?6)',
          )
          .bind(classId, weekday, p.period, parity, p.subject!.trim().slice(0, 8), (p.teacher ?? '').trim().slice(0, 12)),
      ),
    ]
    await c.env.DB.batch(stmts)
    await audit(
      c.env.DB,
      classId,
      user.role,
      user.userId || null,
      '编辑课程表',
      `周${'一二三四五六日'[weekday - 1]}·${PARITY_LABEL[parity as WeekParity]} ${kept.length} 节`,
    ).run()
    return c.json({ ok: true })
  },
)

/** 班级作息时间表：每节次起止时间 + 学期开始日期（单双周基准）。body: { term_start?, slots? } */
timetableRoutes.put(
  '/api/classes/:id/timetable-config',
  authenticate,
  requireRole('teacher', 'admin'),
  teacherGuard,
  async (c) => {
    const classId = Number(c.req.param('id'))
    const user = c.get('user')!
    const { term_start = '', slots = [] } = await c.req.json<{
      term_start?: string
      slots?: Array<{ start?: string; end?: string }>
    }>()
    const ts = (term_start ?? '').trim()
    if (ts && !/^\d{4}-\d{2}-\d{2}$/.test(ts)) {
      return c.json({ error: 'term_start 必须为 YYYY-MM-DD 或空' }, 400)
    }
    if (!Array.isArray(slots) || slots.length > MAX_PERIOD) {
      return c.json({ error: `slots 必须为数组且不超过 ${MAX_PERIOD} 项` }, 400)
    }
    for (const s of slots) {
      if ((s.start && !isHHMM(s.start)) || (s.end && !isHHMM(s.end))) {
        return c.json({ error: '时间格式必须为 HH:MM' }, 400)
      }
    }
    const config: TimetableConfig = {
      term_start: ts,
      slots: slots.map((s) => ({ start: s.start ?? '', end: s.end ?? '' })),
    }
    await c.env.DB.prepare('UPDATE classes SET timetable_config = ?1 WHERE id = ?2')
      .bind(JSON.stringify(config), classId)
      .run()
    await audit(c.env.DB, classId, user.role, user.userId || null, '编辑作息时间表', `共 ${slots.length} 节次`).run()
    return c.json({ ok: true })
  },
)
