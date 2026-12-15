import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestCtx } from './helpers.js'

const { inject } = createTestCtx()

afterEach(() => vi.unstubAllGlobals())

const jsonRes = (data: unknown) =>
  new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

/** 小米 wtr-v3 全量响应（实况 + 逐日 + 城市预警） */
const xiaomi = {
  current: {
    pubTime: '2026-12-15T14:20:00+08:00',
    temperature: { unit: '℃', value: '3' },
    weather: '2', // 小米「阴」→ WMO 3
    wind: {
      direction: { unit: '°', value: '348.0' },
      speed: { unit: 'km/h', value: '10.0' },
    },
  },
  forecastDaily: {
    temperature: { value: [{ from: '6', to: '2' }] },
    precipitationProbability: { value: ['20'] },
  },
  alerts: [
    {
      title: '合肥暴雪蓝色预警',
      level: '蓝色',
      type: '暴雪',
      pubTime: '2026-12-15T08:10:00+08:00',
      detail: '合肥市气象台发布暴雪蓝色预警信号。',
    },
    {
      title: '合肥暴雪黄色预警',
      level: '黄色',
      type: '暴雪',
      pubTime: '2026-12-15T06:00:00+08:00',
      detail: '安徽省气象台发布暴雪黄色预警。',
    },
  ],
}

const xiaomiCity = {
  name: '合肥市',
  affiliation: '安徽, 中国',
  locationKey: 'weathercn:101220101',
  latitude: '31.86',
  longitude: '117.28',
}

describe('天气与气象预警（内置小米天气）', () => {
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

  it('城市搜索走小米接口，返回 locationKey 与区县级坐标', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(u)
      return jsonRes([xiaomiCity])
    }))
    const res = await inject({
      method: 'GET',
      url: '/api/weather/search?q=' + encodeURIComponent('合肥'),
      headers: { authorization: `Bearer ${token}` },
    })
    expect(res.json().results[0]).toMatchObject({
      name: '合肥市',
      locationKey: 'weathercn:101220101',
      latitude: 31.86,
      longitude: 117.28,
    })
    expect(urls[0]).toContain('weatherapi.market.xiaomi.com')
    expect(urls[0]).toContain('sign=zUFJoAR2ZVrDy1vF3D07')
  })

  it('内置源返回小米实况（天气码转 WMO、高低温）与城市预警；命中 10 分钟缓存', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(u)
      return jsonRes(xiaomi)
    }))

    const put = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/weather-config`,
      payload: { city: '合肥', latitude: 31.86, longitude: 117.28, locationKey: 'weathercn:101220101' },
      headers: { authorization: `Bearer ${token}` },
    })
    expect(put.statusCode).toBe(200)

    const res = await inject({
      method: 'GET',
      url: `/api/classes/${classId}/weather`,
      headers: { authorization: `Bearer ${token}` },
    })
    const body = res.json()
    expect(body.weather).toMatchObject({ city: '合肥', temp: 3, code: 3, label: '阴', high: 6, low: 2, precipitation: 20, windDir: 348 })
    // 黄色级别排在蓝色之前；标题已是城市级短文案；时刻从 pubTime 提取
    expect(body.alarms).toHaveLength(2)
    expect(body.alarms[0]).toMatchObject({ level: 'yellow', text: '合肥暴雪黄色预警', issuedAt: '06:00' })
    expect(body.alarms[1]).toMatchObject({ level: 'blue', text: '合肥暴雪蓝色预警', issuedAt: '08:10' })
    expect(urls.some((u) => u.includes('weatherapi.market.xiaomi.com'))).toBe(true)
    expect(urls.some((u) => u.includes('nmc.cn'))).toBe(false)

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
      return jsonRes(xiaomi)
    }))

    const put = await inject({
      method: 'PUT',
      url: `/api/classes/${classId}/weather-config`,
      payload: {
        city: '合肥',
        latitude: 31.86,
        longitude: 117.28,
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
    expect(body.alarms[0].text).toBe('外地自定义预警信号')
    const wUrl = urls.find((u) => u.includes('example.com/weather'))!
    const aUrl = urls.find((u) => u.includes('example.com/alarm'))!
    expect(wUrl).toContain('lat=31.86')
    expect(wUrl).not.toContain('latitude=')
    expect(aUrl).toContain('city=' + encodeURIComponent('合肥'))
    expect(urls.some((u) => u.includes('weatherapi.market.xiaomi.com'))).toBe(false)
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
