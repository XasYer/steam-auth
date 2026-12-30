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
  if (typeof db.table !== 'function' || typeof db.run !== 'function' || typeof db.migrate !== 'function') {
    throw new Error('请先更新 steam-plugin 至支持 node:sqlite 的版本并重启机器人')
  }

  // 复用旧版的表名、外键与密钥。已存在的密文和认证数据无需重新加密。
  const table = db.table('sessions')
  await db.migrate(1, async tx => {
    await tx.run(`CREATE TABLE IF NOT EXISTS "${table}" (
      steamId TEXT NOT NULL PRIMARY KEY REFERENCES user(steamId) ON DELETE CASCADE,
      userId TEXT NOT NULL, expiresAt INTEGER NOT NULL, sealed TEXT NOT NULL
    )`)
    await tx.run(`CREATE INDEX IF NOT EXISTS "${table}_user_id_expires_at" ON "${table}" (userId, expiresAt)`)
  })
  const key = await loadKey(directory)
  const live = `FROM "${table}" WHERE userId = ? AND steamId = ? AND expiresAt > ?`
  const account = (userId, steamId) => [String(userId), String(steamId)]

  return {
    async save (userId, steamId, refreshToken, expiresAt, signal) {
      const row = { userId: String(userId), steamId: String(steamId), expiresAt }
      row.sealed = seal(key, row, refreshToken)
      await db.transaction(async tx => {
        // 用户扫码期间可能切换或解绑账号，提交前再次检查，不能替其他用户登录。
        signal.throwIfAborted()
        const current = await tx.get('SELECT 1 FROM user WHERE userId = ? AND steamId = ? AND isBind = 1',
          [row.userId, row.steamId])
        if (!current) throw new Error('当前绑定已经改变')
        await tx.run(`INSERT INTO "${table}" (userId, steamId, expiresAt, sealed) VALUES (?, ?, ?, ?)
          ON CONFLICT(steamId) DO UPDATE SET
            userId = excluded.userId, expiresAt = excluded.expiresAt, sealed = excluded.sealed`,
          [row.userId, row.steamId, row.expiresAt, row.sealed])
        signal.throwIfAborted()
      })
      return row
    },
    find (userId, steamId) {
      return db.get(`SELECT * ${live}`, [...account(userId, steamId), Date.now()])
    },
    async hasLogin (userId, steamId) {
      return !!steamId && !!await db.get(`SELECT 1 ${live}`, [...account(userId, steamId), Date.now()])
    },
    async accountIds (userId) {
      const rows = await db.all(`SELECT steamId FROM "${table}" WHERE userId = ? AND expiresAt > ?`,
        [String(userId), Date.now()])
      return rows.map(row => row.steamId)
    },
    async count () {
      return (await db.get(`SELECT COUNT(*) AS count FROM "${table}" WHERE expiresAt > ?`, [Date.now()])).count
    },
    read: row => open(key, row),
    async remove (userId, steamId, sealed) {
      // 过期请求不得删除之后新登录的会话。
      const sql = `DELETE FROM "${table}" WHERE userId = ? AND steamId = ?`
      const ids = account(userId, steamId)
      const result = sealed
        ? await db.run(sql + ' AND sealed = ?', [...ids, sealed])
        : await db.run(sql, ids)
      return result.changes
    }
  }
}
