import { App, Config, Render } from '../../../components/index.js'
import { api } from '../../../models/index.js'
import _ from 'lodash'
import { libraryOwner } from '../../../models/playerNames.js'
import { displayLimit } from '../../../models/layout/grid.js'

const rule = {
  familyInventory: {
    reg: App.getReg('家庭库存'),
    cfg: {
      tips: true,
      accessToken: true
    },
    fnc: async (e, { accessToken, steamId }) => {
      // 先获取家庭共享信息
      const familyInfo = await api.IFamilyGroupsService.GetFamilyGroupForUser(accessToken, steamId)
      if (!familyInfo?.family_groupid) {
        return `${steamId}未加入家庭`
      }
      // 获取家庭库存
      const familyInventory = await api.IFamilyGroupsService.GetSharedLibraryApps(accessToken, familyInfo.family_groupid, steamId)
      if (!familyInventory?.apps?.length) {
        return `${steamId}家庭库存为空`
      }
      // 过滤掉自己库存的游戏
      const shared = familyInventory.apps.filter(game => !game.owner_steamids?.includes(steamId))
      if (!shared.length) return '排除自己拥有的游戏后，家庭库存为空'
      const games = _.orderBy(shared, game => game.rt_playtime || 0, 'desc')
        .slice(0, displayLimit(Config.other.hiddenLength))
        .map(game => ({ appid: game.appid, name: game.name, playtime_forever: game.rt_playtime }))
      return Render.render('inventory/gallery', {
        username: familyInfo.family_group?.name || 'Steam 家庭',
        title: '的家庭库存',
        summary: `已排除自己拥有的 ${familyInventory.apps.length - shared.length} 款游戏`,
        count: shared.length, games
      })
    }
  },
  privateInventory: {
    reg: App.getReg('私密(库存|游戏)(列表)?'),
    cfg: {
      tips: true,
      accessToken: true
    },
    fnc: async (e, options) => {
      const appids = await api.IAccountPrivateAppsService.GetPrivateAppList(options.accessToken)
      if (!appids.length) {
        return '没有偷偷藏小黄油呢'
      }
      // 私密列表只有 AppID，沿用接口顺序，封面和名称由库存模板按需获取。
      const { name: username, steamName } = await libraryOwner(e, options)
      const games = appids.slice(0, displayLimit(Config.other.hiddenLength)).map(appid => ({ appid }))
      return Render.render('inventory/gallery', {
        username, steamName, title: '的私密库存', hidePlaytime: true,
        summary: `已显示 ${games.length} 款游戏`, order: '按 Steam 列表顺序排列',
        count: appids.length, games
      })
    }
  },
  togglePrivate: {
    reg: App.getReg('(?:添加|删除)私密(?:库存|游戏)(.*)'),
    cfg: {
      accessToken: true,
      appid: true
    },
    fnc: async (e, { accessToken, appid }) => {
      const flag = e.msg.includes('添加')
      await api.IAccountPrivateAppsService.ToggleAppPrivacy(accessToken, [appid], flag)
      return `${flag ? '添加' : '删除'}私密游戏成功~`
    }
  },
  addInventory: {
    reg: App.getReg('入库(?:游戏)?\\s*(\\d*)'),
    cfg: {
      accessToken: true,
      appid: true
    },
    fnc: async (e, { accessToken, appid }) => {
      const infos = await api.IStoreBrowseService.GetItems([appid])
      const info = infos[appid]
      if (!info) {
        return '没有找到这个游戏哦'
      }
      if (!info.is_free) {
        const price = info.best_purchase_option?.formatted_final_price
        return info.name + ' 不是免费游戏' + (price ? '，目前价格 ' + price : '')
      }
      const res = await api.ICheckoutService.AddFreeLicense(accessToken, appid)
      if (res.appids_added?.some(i => i == appid)) {
        return '入库成功~'
      } else {
        return '入库失败...'
      }
    }
  }
}

export default rule
