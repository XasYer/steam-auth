import * as browser from './browser.js'

const missing = '当前绑定没有有效的浏览器会话，请私聊发送 #steam扫码登录'
const failed = message => ({ success: false, message })
const cooldown = 60000

// 只合并相同账号、同一代授权的在途请求。Cookie 与 Web API 令牌各有有效期。
function cached (state, name, run, force = false) {
  const current = state[name]
  if (current?.pending) return current.pending
  if (!force && current?.value?.expires > Date.now() + 60000) return current.value
  if (current?.retryAfter > Date.now()) throw new Error('正在等待重试')
  const entry = {}
  state[name] = entry
  entry.pending = run().then(value => {
    state.signal.throwIfAborted()
    entry.value = value
    return value
  }).catch(error => {
    entry.retryAfter = Date.now() + cooldown
    throw error
  }).finally(() => { delete entry.pending })
  return entry.pending
}

export function createSessions (db, storage, signal, client = browser) {
  const memory = new Map()
  const forget = steamId => {
    const state = memory.get(steamId)
    if (!state) return
    clearTimeout(state.timer)
    state.controller.abort()
    memory.delete(steamId)
  }
  signal.addEventListener('abort', () => {
    for (const id of memory.keys()) forget(id)
  }, { once: true })

  function stateFor (row) {
    signal.throwIfAborted()
    const previous = memory.get(row.steamId)
    if (previous?.sealed === row.sealed) return previous
    forget(row.steamId)
    const controller = new AbortController()
    const state = { sealed: row.sealed, controller, signal: controller.signal }
    // 缓存随授权到期释放，闲置账号最多在内存中保留一轮商店 Cookie 的时长。
    const ttl = Math.min(12 * 3600000, row.expiresAt - Date.now())
    state.timer = setTimeout(() => forget(row.steamId), ttl)
    state.timer.unref()
    memory.set(row.steamId, state)
    return state
  }

  async function login (userId, steamId, refreshToken, loginSignal) {
    const expiresAt = client.expiration(refreshToken, steamId, true)
    const active = AbortSignal.any([signal, loginSignal])
    const cookies = await client.renewCookies(steamId, refreshToken, active)
    active.throwIfAborted()
    const row = await storage.save(userId, steamId, refreshToken, expiresAt, active)
    // 取消可能发生在 SQLite 提交期间，按本次密文撤回，不能误删后来重新建立的会话。
    if (active.aborted) {
      await storage.remove(userId, steamId, row.sealed)
      active.throwIfAborted()
    }
    const state = stateFor(row)
    state.web = { value: cookies }
  }

  async function session (userId, steamId, mode = true) {
    if (!userId || signal.aborted) return failed(missing)
    steamId = String(steamId || await db.user.getBind(userId) || '')
    if (!steamId) return failed('请先使用 #steam绑定 好友码')
    // 每次确认数据库中仍有本人的有效授权。解绑后重新绑定也不能使用旧的内存会话。
    const row = await storage.find(userId, steamId)
    if (!row || signal.aborted) return failed(missing)
    const state = stateFor(row)
    const force = mode === 'refresh'
    if (force && !state.web?.pending) {
      if (state.refreshAfter > Date.now()) return failed('已申请刷新，请间隔一分钟再试')
      state.refreshAfter = Date.now() + cooldown
    }
    let web
    try {
      web = await cached(state, 'web', async () => {
        const renewed = await client.renewCookies(steamId, storage.read(row), state.signal)
        delete state.api
        return renewed
      }, force)
    } catch (error) {
      if (client.revoked(error)) {
        if (memory.get(steamId) === state) forget(steamId)
        await storage.remove(userId, steamId, row.sealed)
        return failed(missing)
      }
      return failed('无法恢复 Steam 商店会话，请稍后重试。若授权已失效，请重新扫码登录')
    }
    const result = { success: true, steamId, cookie: web.cookie, signal: state.signal }
    if (mode !== 'cookie') {
      try {
        const api = await cached(state, 'api', () => client.webApiToken(steamId, web.cookie, state.signal))
        result.accessToken = api.accessToken
      } catch (error) {
        // 退回登录页时让原 Cookie 失效，避免每条指令都重新登录。旧请求不能覆盖新的 Cookie。
        if (state.web?.value === web && [301, 302, 303, 307, 308, 401].includes(error.response?.status)) {
          state.web = { retryAfter: Date.now() + cooldown }
          return failed('Steam 商店会话已失效，请一分钟后重试或重新扫码登录')
        }
        return failed('Steam 商店未授予 Web API 访问权限，网页功能仍可单独使用。请稍后再试或私聊 #steam刷新ak')
      }
    }
    if (state.signal.aborted || signal.aborted || state.web?.value !== web) return failed(missing)
    return result
  }

  return {
    login, session, forget,
    invalidate (steamId, accountSignal) {
      const state = memory.get(steamId)
      if (!state || state.signal !== accountSignal) return
      delete state.api
      state.web = { retryAfter: Date.now() + cooldown }
    },
    count: storage.count, accountIds: storage.accountIds,
    async hasLogin (userId, steamId) {
      return storage.hasLogin(userId, steamId || await db.user.getBind(userId))
    },
    async status (userId) {
      const steamId = await db.user.getBind(userId)
      const row = steamId && await storage.find(userId, steamId)
      return row ? { steamId, expiresAt: row.expiresAt } : null
    },
    async logout (userId, steamId) {
      const count = await storage.remove(userId, steamId)
      forget(steamId)
      return count
    }
  }
}
