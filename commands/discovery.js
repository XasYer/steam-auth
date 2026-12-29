import { App, Config, Render } from '../../../components/index.js'
import { api } from '../../../models/index.js'
import { accountOwner } from '../../../models/playerNames.js'
import { displayLimit } from '../../../models/layout/grid.js'
import { discoveryGames } from '../../../models/store.js'
import { withStoreCountry } from '../store.js'
import { discoverySheet } from '../../../models/pictures/games.js'

const rule = {
  queue: {
    reg: App.getReg('探索队列'),
    cfg: {
      tips: true,
      accessToken: true
    },
    fnc: withStoreCountry(async (e, { accessToken, steamId, country }) => {
      const { appids = [], skipped = 0 } = await api.IStoreService.GetDiscoveryQueue(accessToken, country)
      if (!appids.length) return `当前探索队列为空，已跳过 ${skipped} 款游戏`
      const visible = appids.slice(0, displayLimit(Config.other.hiddenLength))
      const [games, owner] = await Promise.all([
        discoveryGames(visible, country),
        accountOwner(e, steamId, Config.other.steamAvatar)
      ])
      const sheet = discoverySheet({ games, total: appids.length, skipped, country, owner })
      return Render.render('common/sheet', { sheet })
    })
  },
  queueSkip: {
    reg: App.getReg('探索队列跳过\\s*(\\d*)'),
    cfg: {
      accessToken: true,
      appid: true
    },
    fnc: async (e, { accessToken, appid }) => {
      await api.IStoreService.SkipDiscoveryQueueItem(accessToken, appid)
      return `已跳过游戏${appid}~`
    }
  },
  queueSkipAll: {
    reg: App.getReg('探索队列全部跳过'),
    cfg: {
      accessToken: true
    },
    fnc: withStoreCountry(async (e, { accessToken, country }) => {
      const { appids = [] } = await api.IStoreService.GetDiscoveryQueue(accessToken, country)
      if (!appids.length) return '当前探索队列为空'
      await Promise.all(appids.map(appid => api.IStoreService.SkipDiscoveryQueueItem(accessToken, appid)))
      return '已跳过所有游戏~'
    })
  }
}

export default rule
