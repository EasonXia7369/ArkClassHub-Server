import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestCtx } from './helpers.js'

const { inject } = createTestCtx()

afterEach(() => vi.unstubAllGlobals())

const jsonRes = (data: unknown) =>
  new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

const openMeteo = {
  current: {
    time: '2026-12-15T14:00',
    temperature_2m: 25.6,
    weather_code: 2,
    wind_speed_10m: 12.4,
    wind_direction_10m: 135,
  },
  daily: {
    temperature_2m_max: [30.4],
    temperature_2m_min: [18.2],
    precipitation_probability_max: [10],
  },
}

const nmc = {
  msg: 'success',
  code: 0,
  data: {
    page: {
      list: [
        { title: '浙江省杭州市气象台发布暴雪黄色预警信号', issuetime: '2026/12/15 13:43', url: '/a.html' },
        { title: '上海市气象台发布大风蓝色预警信号', issuetime: '2026/12/15 13:41', url: '/b.html' },
        { title: '杭州市气象台发布道路结冰红色预警信号', issuetime: '2026/12/15 13:40', url: '/c.html' },
      ],
    },
  },
}

describe('天气与气象预警', () => {
  let token: string
  let classId: number

  it('准备：教师与班级', async () => {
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
    token = teacher.json().token
    const cls = await inject({
      method: 'POST',
      url: '/api/classes',
      payload: { name: '三年二班' },
      headers: { authorization: `Bearer ${token}` },
    })
    classId = cls.json().class.id
  })

  it('保存城市后返回内置天气 + 按城市过滤并按级别排序的预警；命中 10 分钟缓存', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(u)
      return jsonRes(String(u).includes('nmc.cn') ? nmc : openMeteo)
    }))

    const put = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/weather-config`,
      payload: { city: '杭州', latitude: 30.27, longitude: 120.15 },
      headers: { authorization: `Bearer ${token}` },
    })
    expect(put.statusCode).toBe(200)

    const res = await inject({
      method: 'GET',
      url: `/api/classes/${classId}/weather`,
      headers: { authorization: `Bearer ${token}` },
    })
    const body = res.json()
    expect(body.weather).toMatchObject({ city: '杭州', temp: 26, code: 2, high: 30, low: 18, precipitation: 10, windDir: 135 })
    // 上海预警被过滤；红色排在黄色之前；标题简化为「暴雪黄色预警」
    expect(body.alarms).toHaveLength(2)
    expect(body.alarms[0]).toMatchObject({ level: 'red', text: '道路结冰红色预警' })
    expect(body.alarms[1]).toMatchObject({ level: 'yellow', text: '暴雪黄色预警' })
    expect(urls.some((u) => u.includes('nmc.cn'))).toBe(true)

    const before = urls.length
    await inject({ method: 'GET', url: `/api/classes/${classId}/weather`, headers: { authorization: `Bearer ${token}` } })
    expect(urls.length).toBe(before) // 缓存命中，未再请求上游
  })

  it('自定义接口：占位符替换后不再追加默认参数；自定义预警不再按城市过滤', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(u)
      if (String(u).includes('example.com/weather')) {
        return jsonRes({ weather: { temp: 11, code: 71, high: 13, low: 4, precipitation: 60, windSpeed: 20, windDir: 45 } })
      }
      if (String(u).includes('example.com/alarm')) {
        return jsonRes({ alarms: [{ text: '外地自定义预警信号', time: '14:00' }] })
      }
      return jsonRes(openMeteo)
    }))

    const put = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/weather-config`,
      payload: {
        city: '杭州',
        latitude: 30.27,
        longitude: 120.15,
        weatherApi: 'https://example.com/weather?lat={lat}&lon={lon}',
        alarmApi: 'https://example.com/alarm?city={city}',
      },
      headers: { authorization: `Bearer ${token}` },
    })
    expect(put.statusCode).toBe(200)

    const res = await inject({
      method: 'GET',
      url: `/api/classes/${classId}/weather`,
      headers: { authorization: `Bearer ${token}` },
    })
    const body = res.json()
    expect(body.weather.temp).toBe(11)
    expect(body.alarms[0].text).toBe('外地自定义预警信号') // 自定义源不过滤城市名
    const wUrl = urls.find((u) => u.includes('example.com/weather'))!
    const aUrl = urls.find((u) => u.includes('example.com/alarm'))!
    expect(wUrl).toContain('lat=30.27')
    expect(wUrl).not.toContain('latitude=') // 已有占位符，不再补内置查询串
    expect(aUrl).toContain('city=' + encodeURIComponent('杭州'))
  })

  it('清除城市后不再返回天气与预警', async () => {
    const del = await inject({
      method: 'DELETE',
      url: `/api/classes/${classId}/weather-config`,
      headers: { authorization: `Bearer ${token}` },
    })
    expect(del.statusCode).toBe(200)
    const res = await inject({
      method: 'GET',
      url: `/api/classes/${classId}/weather`,
      headers: { authorization: `Bearer ${token}` },
    })
    expect(res.json()).toEqual({ weather: null, alarms: [] })
  })
})
