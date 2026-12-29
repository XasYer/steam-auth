import { App } from '../../../components/index.js'
import { segment } from '../../../lib/index.js'
import { imageSource } from '../../../lib/image.js'
import moment from 'moment'

const alias = '(?:access_?token|token|ak|ck|cookie)'
const qr = '扫码(?:登[录陆]|绑定)'
const guide = [
  'Steam 网页登录仅适用于自己信任的机器人。授权后机器人能以你的身份访问商店、修改账户数据和操作客户端。',
  '先用 #steam绑定 好友码 选定自己的账号，再私聊发送 #steam确认扫码登录。',
  '只扫描自己刚刚申请的二维码。请在 Steam 手机端核对设备和地点，有疑问就拒绝。不要转发二维码或发送令牌、Cookie。',
  '发送 #steam取消扫码登录 可中止等待，#steam退出登录 清除本机授权。'
].join('\n')

function personal (name, pattern, title, desc, run) {
  return {
    name, reg: App.getReg(pattern), title, desc, cfg: { private: true },
    run (e, ctx) {
      if (e.isGroup || e.group_id || e.guild_id || e.channel_id) return '请在私聊中操作'
      return run(e, ctx)
    }
  }
}

export function loginCommands (current) {
  return [
    {
      name: 'guide', reg: App.getReg(qr + '(?:帮助)?'), title: '#steam扫码登录', desc: '查看网页登录说明',
      run: () => guide
    },
    personal('login', '确认' + qr, '#steam确认扫码登录', '私聊，用 Steam 手机端扫码', (e, ctx) => {
      return current().qr.confirm(ctx.uid, async (image, steamId, seconds) => {
        const notice = 'Steam 网页登录 · ' + steamId + '\n仅限本人，' + seconds + ' 秒内有效。核对登录信息后再确认，切勿转发。'
        await App.reply(e, [notice, segment.image(imageSource(image))], { at: false, quote: false, recallMsg: seconds, sensitive: true })
      })
    }),
    personal('cancel', '取消' + qr, '#steam取消扫码登录', '中止本次登录', (e, ctx) =>
      current().qr.cancel(ctx.uid) ? '已取消扫码登录' : '当前没有等待中的扫码'),
    personal('status', '(?:登录状态|我的' + alias + ')', '#steam登录状态', '仅显示当前绑定的会话信息', async (e, ctx) => {
      const row = await current().sessions.status(ctx.uid)
      if (!row) return '当前绑定未登录或会话已过期，请先发送 #steam扫码登录'
      return ['Steam 浏览器会话', '账号 ' + row.steamId, '授权到期 ' + moment(row.expiresAt).format('YYYY-MM-DD HH:mm:ss')].join('\n')
    }),
    personal('refresh', '刷新(?:登录|' + alias + ')', '#steam刷新登录', '重新获取商店会话', async (e, ctx) => {
      const result = await current().sessions.session(ctx.uid, undefined, 'refresh')
      return result.success ? 'Steam 商店会话已刷新' : result.message
    }),
    personal('logout', '(?:退出登录|注销登录|删除' + alias + ')', '#steam退出登录', '仅清除本机授权，保留绑定', async (e, ctx) => {
      const { sessions, qr: pending } = current()
      pending.cancel(ctx.uid)
      const steamId = await ctx.db.user.getBind(ctx.uid)
      if (!steamId || !await sessions.logout(ctx.uid, steamId)) return '当前绑定没有本地会话'
      return '已清除本机 Steam 会话。需要撤销远端授权时，请在 Steam 手机端管理已授权设备。'
    })
  ]
}
