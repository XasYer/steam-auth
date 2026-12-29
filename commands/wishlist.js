import { App } from '../../../components/index.js'
import { api } from '../../../models/index.js'

const rule = {
  add: {
    reg: App.getReg('[添增]加愿望单\\s*(\\d*)'),
    cfg: {
      accessToken: true,
      appid: true
    },
    fnc: async (e, { appid, accessToken }) => {
      await api.IWishlistService.AddToWishlist(accessToken, appid)
      return '已添加愿望单~'
    }
  },
  remove: {
    reg: App.getReg('[删移][除出]愿望单\\s*(\\d*)'),
    cfg: {
      accessToken: true,
      appid: true
    },
    fnc: async (e, { appid, accessToken }) => {
      await api.IWishlistService.RemoveFromWishlist(accessToken, appid)
      return '已移出愿望单~'
    }
  }
}

export default rule
