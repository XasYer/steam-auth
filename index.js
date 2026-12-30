import { join } from 'node:path'
import { Version } from '../../components/index.js'
import { createStorage } from './auth/storage.js'
import { createSessions } from './auth/sessions.js'
import { createQr } from './auth/qr.js'
import { createFamily, subscription } from './family.js'
import { loginCommands } from './commands/login.js'
import cart from './commands/cart.js'
import client from './commands/client.js'
import discovery from './commands/discovery.js'
import inventory from './commands/inventory.js'
import wishlist from './commands/wishlist.js'
import expend from './commands/expend.js'
import save from './commands/save.js'

let storage
let active
const current = () => active

// 原指令继续使用现有正则与渲染器。仅将整理过的错误发送到聊天和 DLC 日志。
function command (name, rule, title, desc) {
  return {
    name, reg: rule.reg, cfg: rule.cfg, title: '#steam' + title, desc,
    async run (e, ctx) {
      try {
        return await rule.fnc(e, ctx)
      } catch (error) {
        const status = error.response?.status || error.status
        if (status === 401 || status === 302 || error.eresult === 21) {
          active?.sessions.invalidate(ctx.steamId, ctx.authSignal)
          return 'Steam 登录已失效，请一分钟后私聊发送 #steam刷新登录 或重新扫码'
        }
        if (status === 403 || error.eresult === 15) return 'Steam 未允许当前网页会话执行此操作'
        if (status === 429 || error.eresult === 84) return 'Steam 请求过于频繁，请稍后再试'
        throw new Error('Steam 请求失败，请检查网络和授权状态。若已提交操作，请先核对结果')
      }
    }
  }
}

// 只合并帮助页文字，指令匹配、授权、权限过滤仍逐条执行。
function row (title, desc, ...commands) {
  const summary = { title, desc, count: commands.length }
  return commands.map(value => ({ ...value, summary }))
}

const [guide, confirm, cancel, status, refresh, logout] = loginCommands(current)

export default {
  name: 'Steam网页登录',
  version: '1.0.0',
  author: 'XasYer',
  repository: 'https://github.com/XasYer/steam-auth',
  description: '使用 Steam 手机端确认浏览器会话，管理当前绑定账号的授权功能',
  cfg: { apiKey: false, intercept: false },
  settings: {
    familyPush: { key: '家庭库存推送', def: false, desc: '允许已登录的用户在群内订阅家庭新增游戏' },
    familyInterval: { key: '家庭库存间隔', def: '0 0 12 * * ?', desc: '家庭库存检查间隔，可填写分钟数或 cron 表达式，默认每天中午 12 点' }
  },
  commands: [
    ...row('扫码登录 / 确认扫码登录 / 取消扫码登录', '先阅读说明，私聊申请并核对本人二维码', guide, confirm, cancel),
    ...row('登录状态 / 刷新登录 / 退出登录', '私聊管理当前账号，退出只清除本机授权', status, refresh, logout),
    ...row('(开启|关闭)家庭库存推送', '在群内订阅，退订无需登录', subscription()),
    ...row('家庭库存 / 私密库存 / 入库 AppID', '查看游戏或领取免费游戏',
      command('family', inventory.familyInventory, '家庭库存', '家庭共享的游戏'),
      command('privateList', inventory.privateInventory, '私密库存', '查看私密游戏'),
      command('license', inventory.addInventory, '入库 AppID', '领取免费游戏')
    ),
    ...row('(添加|删除)私密游戏 / (添加|移除)愿望单', '附上 AppID 修改当前账号的游戏列表',
      command('privacy', inventory.togglePrivate, '(添加|删除)私密游戏 AppID', '修改游戏可见性'),
      command('wishAdd', wishlist.add, '添加愿望单 AppID', '加入愿望单'),
      command('wishRemove', wishlist.remove, '移除愿望单 AppID', '从愿望单中移除')
    ),
    ...row('(查看|清空)购物车 / (添加|删除)购物车', '修改时附上 app、sub 或 bundle 编号',
      command('cartView', cart.look, '(查看|清空)购物车', '查看或清空购物车'),
      command('cartChange', cart.modify, '(添加|删除)购物车 编号', '支持 app、sub、bundle')
    ),
    ...row('探索队列 / 探索队列跳过 / 探索队列全部跳过', '查看推荐，跳过单款时附上 AppID',
      command('queue', discovery.queue, '探索队列', '查看推荐'),
      command('skip', discovery.queueSkip, '探索队列跳过 AppID', '跳过指定游戏'),
      command('skipAll', discovery.queueSkipAll, '探索队列全部跳过', '跳过本轮推荐')
    ),
    ...row('客户端信息 / 客户端游戏列表', '查看已登录设备和游戏安装状态',
      command('clients', client.info, '客户端信息', '获取已登录设备'),
      command('apps', client.appList, '客户端游戏列表', '查看安装状态')
    ),
    ...row('客户端(安装|启动|卸载|暂停下载|继续下载)', '附上 AppID，操作已登录的客户端',
      command('install', client.install, '客户端安装 AppID', '远程安装'),
      command('launch', client.launch, '客户端启动 AppID', '远程启动'),
      command('uninstall', client.uninstall, '客户端卸载 AppID', '远程卸载'),
      command('download', client.download, '客户端(暂停|继续)下载 AppID', '管理下载')
    ),
    ...row('总消费 / 双影奇境存档数据', '汇总消费或查看云存档进度',
      command('spending', expend.total, '总消费', '查看消费记录汇总'),
      command('save', save.saveData, '双影奇境存档数据', '分析 Steam 云存档')
    )
  ],
  tasks: [{
    name: '家庭库存推送',
    cron: cfg => cfg.familyPush && cfg.familyInterval,
    run: () => active.family.callback()
  }],
  async init (ctx) {
    if (!ctx.withRequestSignal || !ctx.db.subscription) {
      throw new Error('请先更新主插件至支持权限服务和扩展订阅的版本并重启机器人')
    }
    storage = await createStorage(ctx.db, join(Version.pluginPath, 'data'))
  },
  enable (ctx) {
    const sessions = createSessions(ctx.db, storage, ctx.signal)
    const family = createFamily(ctx, sessions)
    const { session, accountIds, count, hasLogin, forget } = sessions
    // 仅为管理端和其他扩展公开本地状态，个人凭据和注销能力不进入公共服务。
    ctx.provide('steam-auth', { accountIds, count, hasLogin }, { intercept: false })
    ctx.provide('credential.steam', session)
    ctx.provide('permission.login', async ({ userId, steamId }) =>
      await hasLogin(userId, steamId) || '请先私聊机器人发送 #steam扫码登录')
    ctx.hook('binding.removed', ({ steamId }) => forget(steamId))
    ctx.hook('binding.badges', async ({ userId }) => ({
      steamIds: await accountIds(userId), label: '扫码绑定', icon: 'qr'
    }))
    ctx.hook('stats.user', async () => ({ label: '扫码', value: await count() }))
    active = { sessions, family, qr: createQr(ctx.db, sessions, ctx.signal) }
  },
  disable () {
    active = undefined
  },
  destroy () {
    storage = undefined
  }
}
