import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

// 密钥与数据库分开保存。更换 DLC 或重载时继续使用原密钥，不在配置面板展示。
async function loadKey (directory) {
  if (process.env.STEAM_AUTH_KEY) {
    const key = Buffer.from(process.env.STEAM_AUTH_KEY, 'base64')
    if (key.length !== 32) throw new Error('STEAM_AUTH_KEY 应为 32 字节随机数据的 Base64 编码')
    return key
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const file = join(directory, 'steam-auth.key')
  try {
    await writeFile(file, randomBytes(32), { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw new Error('无法创建 Steam 登录密钥文件')
  }
  const key = await readFile(file)
  if (key.length !== 32) throw new Error('Steam 登录密钥文件损坏')
  return key
}

// 账号和有效期参与认证，防止交换不同账号的密文。仅持久化 WebBrowser 的刷新凭据。
function context (row) {
  return Buffer.from(JSON.stringify([row.userId, row.steamId, row.expiresAt]))
}

function seal (key, row, value) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(context(row))
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
}

function open (key, row) {
  const bytes = Buffer.from(row.sealed, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  decipher.setAAD(context(row))
  decipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
}

export async function createStorage (db, directory) {
  const { DataTypes, base: { Op, sequelize } } = db
  const sessions = db.define('sessions', {
    steamId: {
      type: DataTypes.STRING, primaryKey: true, allowNull: false,
      references: { model: 'user', key: 'steamId' }, onDelete: 'CASCADE'
    },
    userId: { type: DataTypes.STRING, allowNull: false },
    expiresAt: { type: DataTypes.BIGINT, allowNull: false },
    sealed: { type: DataTypes.TEXT, allowNull: false }
  }, { indexes: [{ fields: ['userId', 'expiresAt'] }] })
  await sessions.sync()
  const key = await loadKey(directory)
  const live = () => ({ [Op.gt]: Date.now() })
  const where = (userId, steamId) => ({ userId: String(userId), steamId: String(steamId) })

  return {
    async save (userId, steamId, refreshToken, expiresAt, signal) {
      const account = where(userId, steamId)
      const row = { ...account, expiresAt }
      row.sealed = seal(key, row, refreshToken)
      await sequelize.transaction({ type: 'IMMEDIATE' }, async transaction => {
        // 用户扫码期间可能切换或解绑账号，提交前再次检查，不能替其他用户登录。
        const current = await sequelize.models.user.findOne({
          where: { ...account, isBind: true }, attributes: ['id'], transaction
        })
        if (!current) throw new Error('当前绑定已经改变')
        signal.throwIfAborted()
        await sessions.upsert(row, { transaction })
        signal.throwIfAborted()
      })
      return row
    },
    find (userId, steamId) {
      return sessions.findOne({ where: { ...where(userId, steamId), expiresAt: live() }, raw: true })
    },
    async hasLogin (userId, steamId) {
      return !!steamId && !!await sessions.count({ where: { ...where(userId, steamId), expiresAt: live() } })
    },
    async accountIds (userId) {
      const rows = await sessions.findAll({ where: { userId: String(userId), expiresAt: live() }, attributes: ['steamId'], raw: true })
      return rows.map(row => row.steamId)
    },
    count: () => sessions.count({ where: { expiresAt: live() } }),
    read: row => open(key, row),
    remove (userId, steamId, sealed) {
      // 过期请求不得删除之后新登录的会话。
      return sessions.destroy({ where: { ...where(userId, steamId), ...(sealed && { sealed }) } })
    }
  }
}
