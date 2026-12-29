import { setTimeout as delay } from 'node:timers/promises'
import QRCode from 'qrcode'
import { begin, poll } from './steam.js'
import { tokenOwner } from './browser.js'
import { withAbort } from '../../../models/utils/pool.js'

const duration = 90000

function clientId (id) {
  // client_id 是 uint64，不能转成可能丢失精度的 JS 数字。
  if (typeof id !== 'string' || !/^\d{1,20}$/.test(id) || id === '0') throw new Error('客户端编号无效')
  return id
}

async function display (challenge, send, steamId, deadline, signal) {
  const url = new URL(challenge)
  if (url.origin !== 'https://s.team' || url.username || url.password || !/^\/q\/.+/.test(url.pathname)) {
    throw new Error('无效的扫码地址')
  }
  const image = await QRCode.toBuffer(challenge, { width: 320, margin: 3 })
  const remaining = Math.ceil((deadline - Date.now()) / 1000)
  if (remaining <= 0) throw new Error('扫码超时')
  await withAbort(signal, () => send(image, steamId, remaining))
}

// 二维码仅在本次私聊中生成，不接受用户粘贴的挑战、Cookie 或令牌。
export function createQr (db, sessions, signal) {
  const pending = new Map()

  function cancel (userId) {
    const attempt = pending.get(String(userId))
    if (!attempt) return false
    attempt.abort()
    return true
  }

  async function confirm (userId, send) {
    const uid = String(userId)
    const steamId = await db.user.getBind(uid)
    if (!steamId) return '请先使用 #steam绑定 好友码 选择自己的 Steam 账号'
    if (pending.has(uid)) return '已有进行中的扫码请求，可发送 #steam取消扫码登录'
    if (signal.aborted) return
    const attempt = new AbortController()
    const active = AbortSignal.any([signal, attempt.signal, AbortSignal.timeout(duration)])
    const deadline = Date.now() + duration
    pending.set(uid, attempt)
    try {
      const start = await begin(active)
      let id = clientId(start.client_id)
      let challenge = start.challenge_url
      const requestId = start.request_id
      if (!requestId || typeof requestId !== 'string') throw new Error('扫码请求无效')
      const interval = Number.isFinite(start.interval) && start.interval > 0 ? start.interval : 5
      const wait = Math.min(duration, Math.max(1000, Math.ceil(interval * 1000)))
      await display(challenge, send, steamId, deadline, active)
      while (!active.aborted) {
        await delay(wait, undefined, { signal: active })
        const result = await poll(id, requestId, active)
        if (result.agreement_session_url) return '请先在 Steam 官方网页完成协议确认，再重新扫码'
        if (result.refresh_token) {
          if (tokenOwner(result.refresh_token) !== steamId) return '扫码账号与当前绑定不一致，未保存会话'
          await sessions.login(uid, steamId, result.refresh_token, active)
          return 'Steam 浏览器登录成功，可用 #steam登录状态 查看，#steam退出登录 清除本地会话'
        }
        // 只接受 Steam 同一次轮询返回的更新，切换二维码时不延长总等待时间。
        if (result.new_client_id) id = clientId(result.new_client_id)
        if (result.new_challenge_url && result.new_challenge_url !== challenge) {
          challenge = result.new_challenge_url
          await display(challenge, send, steamId, deadline, active)
        }
      }
    } catch (error) {
      if (signal.aborted || attempt.signal.aborted) return
      if (active.aborted || error.eresult === 27) return '二维码已过期或扫码超时，请重新发起'
      if (error.eresult === 84 || error.response?.status === 429) return 'Steam 请求过于频繁，请稍后再试'
      return 'Steam 登录未完成，请检查当前绑定、网络和手机端的授权结果'
    } finally {
      pending.delete(uid)
      attempt.abort()
    }
  }
  return { confirm, cancel }
}
