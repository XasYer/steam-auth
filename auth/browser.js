import { randomBytes } from 'node:crypto'
import { exchange, storeToken } from './steam.js'

const sessionLifetime = 12 * 3600000

// 只读取 Steam 返回的会话元数据，不接受聊天消息提供的令牌。
function claims (token) {
  const parts = token?.split('.')
  if (parts?.length !== 3) throw new Error('Steam 会话格式异常')
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString())
}

export function tokenOwner (token) {
  return claims(token).sub
}

export function expiration (token, steamId, refresh = false) {
  const payload = claims(token)
  if (payload.sub !== steamId || !Number.isSafeInteger(payload.exp) || payload.exp * 1000 <= Date.now()) {
    throw new Error('Steam 会话账号或有效期异常')
  }
  const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  if (refresh && (!audience.includes('web') || audience.includes('mobile') || !audience.includes('derive'))) {
    throw new Error('需要 WebBrowser 会话')
  }
  if (!refresh && audience.includes('derive')) throw new Error('Steam 未提供访问凭据')
  return payload.exp * 1000
}

// Steam EResult 中的 InvalidPassword、Revoked、Expired、InvalidSignature。
// 仅在刷新凭据本身被拒绝时清除。商店的一次性交换码过期仍允许稍后重试。
export function revoked (error) {
  return error?.step === 'finalize' && [5, 26, 27, 121].includes(error.eresult)
}

// 仅处理固定商店 HTTPS 端点直接返回的两项 Cookie。没有 Domain 时只用于当前商店。
function storeCookie (line, now) {
  if (typeof line !== 'string' || /[^\x20-\x7e]/.test(line)) return
  const [pair, ...attributes] = line.split(';')
  const match = /^(steamLoginSecure|sessionid)=([^\s;",\\]*)$/.exec(pair.trim())
  if (!match) return
  let expires = Infinity
  let maxAge
  for (const field of attributes) {
    const separator = field.indexOf('=')
    if (separator < 0) continue
    const value = field.slice(separator + 1).trim()
    switch (field.slice(0, separator).trim().toLowerCase()) {
      case 'domain':
        if (value.toLowerCase().replace(/^\./, '') !== 'store.steampowered.com') return
        break
      case 'path':
        if (value !== '/') return
        break
      case 'max-age':
        if (/^-?\d+$/.test(value)) maxAge = Number(value)
        break
      case 'expires':
        expires = Date.parse(value)
    }
  }
  if (maxAge !== undefined) expires = now + maxAge * 1000
  return { name: match[1], value: match[2], expires }
}

export function storeCookies (lines, steamId, sessionId) {
  const now = Date.now()
  const cookies = new Map()
  for (const line of lines) {
    const item = storeCookie(line, now)
    if (item) cookies.set(item.name, item)
  }
  const login = cookies.get('steamLoginSecure')
  // 未重发 sessionid 时沿用本次握手的随机值。显式过期或清空时不能回退。
  const session = cookies.get('sessionid') ?? { value: sessionId, expires: Infinity }
  const [owner, value] = decodeURIComponent(login?.value || '').split('||')
  if (owner !== steamId || !value || !session.value || !(login.expires > now && session.expires > now)) {
    throw new Error('Steam 商店会话无效')
  }
  return {
    cookie: 'steamLoginSecure=' + login.value + '; sessionid=' + session.value,
    expires: Math.min(now + sessionLifetime, login.expires, session.expires)
  }
}

export async function renewCookies (steamId, refreshToken, signal) {
  expiration(refreshToken, steamId, true)
  const limit = AbortSignal.any([signal, AbortSignal.timeout(25000)])
  const sessionId = randomBytes(12).toString('hex')
  const lines = await exchange(steamId, refreshToken, sessionId, limit)
  return storeCookies(lines, steamId, sessionId)
}

// 从当前用户自己的商店会话请求短期 Web API 授权。网页功能不需要此步骤。
export async function webApiToken (steamId, cookie, signal) {
  const accessToken = await storeToken(cookie, signal)
  return { accessToken, expires: expiration(accessToken, steamId) }
}
