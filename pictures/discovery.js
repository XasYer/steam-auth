import * as cards from '../../../models/pictures/covers.js'
import { wrapWords } from '../../../models/layout/text.js'

export function discoverySheet ({ games, total, skipped, country, owner }) {
  const region = country === 'CN' ? '国区' : country
  const summary = `${region}　·　队列共 ${total} 款　·　已跳过 ${skipped} 款`
  const p = cards.gamePage('discovery', '探索队列', summary, cards.gameWidth(games.length), owner)
  const y = cards.coverGrid(p, games, 150, 139, (game, x, top, w, i) => {
    const { price, tags, appid } = game
    const badge = String(i + 1).padStart(2, '0')
    const artY = top - Math.round(w * 215 / 460)
    p.rect(x + 9, artY + 9, 48, 34, cards.ink, 9, true)
    p.rect(x + 11, artY + 11, 44, 30, '#ffe082', 7, true)
    p.text(badge, x + 10, artY + 26, 46, 18, cards.ink, true, 'center', 14)
    cards.coverTitle(p, game.name, x, top, w)
    // 空间不足时保留完整的前几个标签，避免最后一个词只显示一半。
    let count = tags.length
    while (count > 1 && wrapWords(tags.slice(0, count).join(' · '), (w - 30) / 14, 2).length > 1) count--
    p.text(count ? tags.slice(0, count).join(' · ') : game.kind, x + 15, top + 61, w - 30, 16, cards.muted, false, 'left', 14)
    p.text('AppID ' + appid, x + 15, top + 84, w - 30, 15, cards.muted)
    if (price.discount) {
      p.rect(x + 15, top + 98, 65, 28, '#b5e6c9', 6, true)
      p.text(price.discount, x + 15, top + 112, 65, 17, cards.mint, true, 'center', 13)
      p.text(price.original, x + 89, top + 112, w * 0.61 - 95, 16, cards.muted, false, 'left', 12)
    } else p.text(price.note, x + 15, top + 112, w * 0.5, 16, cards.muted)
    p.text(price.current, x + w * 0.61, top + 111, w * 0.39 - 15, 23, cards.ink, true, 'right', 14)
  })
  return cards.gameFooter(p, y, total > games.length ? '按队列顺序展示前 ' + games.length + ' 款' : '按 Steam 探索队列顺序排列')
}
