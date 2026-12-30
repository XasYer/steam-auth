import _ from 'lodash'
import moment from 'moment'
import { App, Config } from '../../components/index.js'
import { api, utils } from '../../models/index.js'
import { logger } from '../../lib/index.js'

const channel = 'familyInventory'
const card = { kind: 'family', title: '家庭库存', label: '新增共享游戏', icon: 'home' }
const title = '家庭库存推送'

// 手动与定时触发共享同一个执行标志，开关关闭时仍允许退订。
export function createFamily (ctx, sessions) {
  const { db, signal } = ctx
  const progressKey = `steam-plugin:dlc:${ctx.id}:family:`
  const enabled = () => !signal.aborted && Config.getDlcConfig(ctx.id)?.familyPush
  let running = false

  async function getItems ({ userId, steamId }) {
    if (!enabled()) return
    const token = await sessions.session(userId, steamId)
    if (!token.success || !enabled()) return
    return ctx.withRequestSignal(token.signal, async () => {
      const family = await api.IFamilyGroupsService.GetFamilyGroupForUser(token.accessToken, steamId)
      if (!family?.family_groupid || !enabled()) return
      const inventory = await api.IFamilyGroupsService.GetSharedLibraryApps(token.accessToken, family.family_groupid, steamId)
      if (token.signal.aborted || !enabled() || !await sessions.hasLogin(userId, steamId)) return
      return inventory?.apps?.map(app => ({
        appid: app.appid, name: app.name, time: app.rt_time_acquired, owner: app.owner_steamids?.at(-1)
      }))
    })
  }

  async function callback () {
    if (running || !enabled()) return false
    running = true
    try {
      const subscriptions = await db.subscription.getAll(channel)
      await ctx.use('push.timedGames')(subscriptions, progressKey, card, getItems, getGames, signal)
      return !signal.aborted
    } finally {
      running = false
    }
  }

  // 关闭定时任务仍允许查看和退订。停用扩展时两个入口随本轮信号一起注销。
  ctx.hook('push.list', async ({ groupId }) => ({
    title, icon: card.icon, rows: await db.subscription.getAllByGroupId(channel, groupId)
  }))
  ctx.hook('push.run', async () => {
    if (!enabled()) return
    try {
      return { name: title, success: await callback() }
    } catch (error) {
      if (!signal.aborted) ctx.logger.error(title + '执行失败', error.message)
      return { name: title, success: false }
    }
  })
  return { callback }
}

export function subscription () {
  return {
    name: 'familySubscription',
    reg: App.getReg('(?:开启|关闭)家庭库存推送'),
    cfg: { group: true },
    title: '#steam(开启|关闭)家庭库存推送',
    desc: '订阅当前账号的家庭新增游戏，退订无需登录',
    async run (e, { db, uid, config, checkPermission }) {
      const check = utils.bot.checkGroup(e.group_id)
      if (!check.success) return check.message
      const steamId = await db.user.getBind(uid)
      if (!steamId) return Config.tips.noSteamIdTips
      if (e.msg.includes('关闭')) {
        await db.subscription.del(channel, uid, steamId, e.self_id, e.group_id)
        return '已关闭家庭库存推送到' + e.group_id + '~'
      }
      if (!config.familyPush) return '主人没有开启家庭库存推送功能哦'
      const access = await checkPermission('login', uid, steamId)
      if (!access.allowed) return access.message
      await db.subscription.add(channel, uid, steamId, e.self_id, e.group_id)
      return '已开启家庭库存推送到' + e.group_id + '~'
    }
  }
}

async function getGames (items) {
  const owners = _.uniq(items.map(item => item.owner).filter(Boolean))
  const names = new Map()
  if (owners.length) {
    try {
      const profiles = await api.IPlayerService.GetPlayerLinkDetails(owners)
      for (const { public_data: info } of profiles) names.set(info.steamid, info.persona_name)
    } catch (error) {
      logger.warn('获取家庭成员昵称失败', error.message)
    }
  }
  return items.map(({ appid, name, time, owner }) => ({
    appid,
    name,
    time,
    image: utils.steam.getHeaderImgUrlByAppid(appid),
    detail: moment.unix(time).format('YYYY-MM-DD HH:mm:ss'),
    desc: `来自 ${names.get(owner) || owner || '未知'}`
  }))
}
