import { api } from '../../models/index.js'

// 购物车和探索队列必须使用登录账号的商店地区，查不到时停止后续操作。
export function withStoreCountry (handler) {
  return async (event, options) => {
    const country = await api.IUserAccountService.GetUserCountry(options.accessToken, options.steamId)
    if (!country) return '获取地区代码失败...'
    return handler(event, { ...options, country })
  }
}
