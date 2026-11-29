import { Hono } from 'hono'
import type { AppContext } from '../types.js'

/**
 * App 应用内更新：版本清单与 APK 下载代理。
 *
 * 清单 = ACH-App 仓库的 update/latest.json（随发版提交）；
 * APK = 同仓库 GitHub Release 资产。
 * 统一走 Worker 代理：国内设备直连 GitHub 下载基本失败。
 */

const MANIFEST_URL =
  'https://raw.githubusercontent.com/EasonXia7369/ACH-App/main/update/latest.json'

const APP_RELEASE_BASE = 'https://github.com/EasonXia7369/ACH-App/releases/download'

interface LatestManifest {
  version: string
  code: number
  notes: string
  apkPath: string
  sha256?: string
  publishedAt?: string
}

const appRoutes = new Hono<AppContext>()

appRoutes.get('/api/app/latest', async (c) => {
  try {
    const res = await fetch(MANIFEST_URL, {
      headers: { 'cache-control': 'no-cache' },
      cf: { cacheTtl: 300, cacheEverything: true },
    } as RequestInit)
    if (!res.ok) {
      return c.json({ error: '版本清单不可用' }, 502)
    }
    const manifest = (await res.json()) as LatestManifest
    // 下载地址统一走本代理（按 tag 定位 Release 资产），客户端不直连 GitHub
    const origin = new URL(c.req.url).origin
    const assetUrl = `${APP_RELEASE_BASE}/v${manifest.version}/app-release.apk`
    return c.json({
      version: manifest.version,
      code: manifest.code,
      notes: manifest.notes ?? '',
      publishedAt: manifest.publishedAt ?? null,
      sha256: manifest.sha256 ?? null,
      apkUrl: `${origin}/api/app/apk?u=${encodeURIComponent(assetUrl)}`,
    })
  } catch {
    return c.json({ error: '版本清单不可用' }, 502)
  }
})

/** APK 下载代理：仅允许指向本仓库 Release 的 URL，避免开放代理。 */
appRoutes.get('/api/app/apk', async (c) => {
  const target = c.req.query('u')
  const allowedPrefix = `${APP_RELEASE_BASE}/`
  if (!target || !target.startsWith(allowedPrefix)) {
    return c.json({ error: '非法下载地址' }, 400)
  }
  try {
    // GitHub Release 资产下载会 302 到 objects.githubusercontent.com，fetch 自动跟随
    const res = await fetch(target, {
      headers: { 'user-agent': 'ark-class-hub-updater' },
      redirect: 'follow',
    } as RequestInit)
    if (!res.ok || !res.body) {
      return c.json({ error: 'APK 下载源不可用' }, 502)
    }
    return new Response(res.body, {
      headers: {
        'content-type': 'application/vnd.android.package-archive',
        ...(res.headers.get('content-length')
          ? { 'content-length': res.headers.get('content-length')! }
          : {}),
        'content-disposition': 'attachment; filename="app-release.apk"',
      },
    })
  } catch {
    return c.json({ error: 'APK 下载失败' }, 502)
  }
})

export { appRoutes }
