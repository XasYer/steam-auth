import axios from 'axios'
import { withAbort } from '../../../models/utils/pool.js'

const store = 'https://store.steampowered.com'
const authentication = 'https://api.steampowered.com/IAuthenticationService'
const urls = {
  begin: authentication + '/BeginAuthSessionViaQR/v1/',
  poll: authentication + '/PollAuthSessionStatus/v1/',
  finalize: 'https://login.steampowered.com/jwt/finalizelogin',
  transfer: store + '/login/settoken',
  config: store + '/pointssummary/ajaxgetasyncconfig'
}

// 不接受调用者传入目标网址。每步仅向对应原站提交本步所需字段，禁止代理、重定向和自动重发。
async function request (step, signal, data, cookie) {
  const headers = { Accept: 'application/json', Origin: store, Referer: store + '/login/' }
  if (cookie) headers.Cookie = cookie
  const result = await withAbort(signal, () => axios.request({
    url: urls[step], method: data ? 'POST' : 'GET', data, headers, signal,
    timeout: 12000, proxy: false, maxRedirects: 0,
    maxContentLength: 1024 * 1024, maxBodyLength: 64 * 1024
  }))
  const body = result.data
  const results = [result.headers['x-eresult'], body?.eresult, body?.response?.eresult]
  if (step === 'transfer') results.push(body?.result)
  // Web API 的 EResult 以 1 表示成功，网页接口的 error 则在有错误时才为非零。
  const code = body?.error != null && Number(body.error) !== 0
    ? body.error
    : results.find(value => value != null && Number(value) !== 1)
  if (code != null || body?.success === false) {
    const error = new Error('Steam 拒绝了本次授权')
    error.eresult = Number(code)
    error.step = step
    throw error
  }
  return result
}

async function authenticate (step, input, signal) {
  const fields = new URLSearchParams({ input_json: JSON.stringify(input) })
  const { data } = await request(step, signal, fields)
  if (!data?.response || typeof data.response !== 'object' || Array.isArray(data.response)) {
    throw new Error('Steam 登录响应无效')
  }
  return data.response
}

// WebBrowser = 2。手机只用于用户主动确认本次扫码，不申请移动客户端授权。
export function begin (signal) {
  return authenticate('begin', {
    device_details: { device_friendly_name: 'steam-plugin (WebBrowser)', platform_type: 2 },
    website_id: 'Store'
  }, signal)
}

export function poll (clientId, requestId, signal) {
  return authenticate('poll', { client_id: clientId, request_id: requestId }, signal)
}

function form (fields) {
  const data = new FormData()
  for (const [name, value] of Object.entries(fields)) data.append(name, value)
  return data
}

export async function exchange (steamId, refreshToken, sessionId, signal) {
  const fields = form({ nonce: refreshToken, sessionid: sessionId, redir: store + '/' })
  const { data } = await request('finalize', signal, fields)
  const account = data?.steamID ?? data?.steamid
  if (account != null && account !== steamId) throw new Error('Steam 登录账号不一致')
  // 只处理商店的授权，不访问返回列表中的其他站点，不直接请求接口返回的 URL。
  const transfer = Array.isArray(data?.transfer_info) && data.transfer_info.find(item =>
    item?.url === urls.transfer || item?.url === urls.transfer + '/')
  const { nonce, auth } = transfer?.params || {}
  if (!nonce || typeof nonce !== 'string' || !auth || typeof auth !== 'string') {
    throw new Error('未取得 Steam 商店授权')
  }
  const response = await request('transfer', signal, form({ steamID: steamId, nonce, auth }), 'sessionid=' + sessionId)
  return response.headers['set-cookie'] || []
}

export async function storeToken (cookie, signal) {
  const { data } = await request('config', signal, undefined, cookie)
  return data?.webapi_token
}
