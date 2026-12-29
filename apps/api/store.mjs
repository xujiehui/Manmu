import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

export function check(condition, status, message) {
  if (!condition) throw Object.assign(new Error(message), { status, expose: true })
}

// Persist the episode at submission, before a later storyboard edit can move the shot.
export function jobMetadata(input, shotId, data) {
  const episodeId = typeof input?.episodeId === 'string' && input.episodeId
    ? input.episodeId
    : shotId && data.episodes?.find(ep => ep.shots?.some(shot => shot?.id === shotId))?.id
  const model = typeof input?.model === 'string' && /^[a-zA-Z0-9_.:/-]{1,150}$/.test(input.model)
    && !/^(sk-|AIza)/.test(input.model) ? input.model : null
  return { episodeId: typeof episodeId === 'string' ? episodeId : null, model }
}

export function openStore(env) {
  // npm workspace scripts start in apps/api, while existing installations use the repository root.
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const dir = resolve(root, env.MANMU_DATA || '.manmu')
  const files = join(dir, 'files')
  const work = join(dir, 'work')
  for (const folder of [dir, files, work]) mkdirSync(folder, { mode: 0o700, recursive: true })

  const secretPath = join(dir, 'secret')
  if (!existsSync(secretPath)) writeFileSync(secretPath, randomBytes(32), { flag: 'wx', mode: 0o600 })
  const secret = readFileSync(secretPath)
  if (secret.length !== 32) throw new Error('Invalid Manmu key store')

  const db = new DatabaseSync(join(dir, 'studio.sqlite'))
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT UNIQUE COLLATE NOCASE NOT NULL,
      password TEXT, admin INTEGER DEFAULT 0, credits INTEGER DEFAULT 0 CHECK(credits >= 0),
      openai TEXT, gemini TEXT
    );
    CREATE TABLE IF NOT EXISTS modelProfiles (
      id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id), version INTEGER NOT NULL,
      config TEXT NOT NULL, secret TEXT NOT NULL, enabled INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS userProfiles ON modelProfiles(userId);
    CREATE TABLE IF NOT EXISTS modelDefaults (
      userId TEXT PRIMARY KEY REFERENCES users(id), choices TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY, userId TEXT REFERENCES users(id), expiresAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, data TEXT NOT NULL, revision INTEGER DEFAULT 1,
      updatedAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projectSnapshots (
      id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id),
      name TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL,
      createdAt INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS snapshotsByProject ON projectSnapshots(projectId,kind,createdAt);
    CREATE TABLE IF NOT EXISTS members (
      projectId TEXT REFERENCES projects(id), userId TEXT REFERENCES users(id),
      role TEXT NOT NULL, PRIMARY KEY(projectId, userId)
    );
    CREATE INDEX IF NOT EXISTS memberships ON members(userId);
    CREATE TABLE IF NOT EXISTS locks (
      projectId TEXT, userId TEXT, shotId TEXT, expiresAt INTEGER,
      PRIMARY KEY(projectId, shotId),
      FOREIGN KEY(projectId, userId) REFERENCES members(projectId,userId) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS files (
      filename TEXT PRIMARY KEY, projectId TEXT REFERENCES projects(id) NOT NULL
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, userId TEXT REFERENCES users(id), projectId TEXT REFERENCES projects(id),
      type TEXT, input TEXT, snapshot TEXT, source TEXT, shotId TEXT, label TEXT, cost INTEGER,
      status TEXT, progress INTEGER DEFAULT 0, error TEXT, result TEXT, createdAt INTEGER,
      episodeId TEXT, model TEXT, batchId TEXT, profileId TEXT, profileVersion INTEGER, provider TEXT, upstreamId TEXT,
      canvasNodeId TEXT, canvasSignature TEXT
    );
    CREATE INDEX IF NOT EXISTS projectJobs ON jobs(projectId,createdAt);
    CREATE INDEX IF NOT EXISTS workerQueue ON jobs(status,createdAt);
    CREATE TABLE IF NOT EXISTS agentSessions (
      id TEXT PRIMARY KEY, userId TEXT REFERENCES users(id), projectId TEXT REFERENCES projects(id),
      title TEXT NOT NULL, updatedAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS personalSessions ON agentSessions(userId,projectId,updatedAt);
    CREATE TABLE IF NOT EXISTS agentTurns (
      id TEXT PRIMARY KEY REFERENCES jobs(id), sessionId TEXT NOT NULL REFERENCES agentSessions(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, request TEXT NOT NULL, state TEXT, answer TEXT, draft TEXT
    );
    CREATE INDEX IF NOT EXISTS conversation ON agentTurns(sessionId);
    CREATE TABLE IF NOT EXISTS retryReceipts (
      userId TEXT REFERENCES users(id), requestId TEXT, projectId TEXT REFERENCES projects(id),
      batchId TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(userId,requestId)
    );
    CREATE TABLE IF NOT EXISTS ledger (
      userId TEXT REFERENCES users(id), amount INTEGER NOT NULL, reason TEXT NOT NULL,
      jobId TEXT REFERENCES jobs(id), projectId TEXT REFERENCES projects(id),
      source TEXT NOT NULL, createdAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS userLedger ON ledger(userId,createdAt);
  `)

  function encrypt(value, context) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', secret, iv)
    cipher.setAAD(Buffer.from(context))
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
  }
  function decrypt(value, context) {
    const data = Buffer.from(value, 'base64')
    const cipher = createDecipheriv('aes-256-gcm', secret, data.subarray(0, 12))
    cipher.setAuthTag(data.subarray(12, 28))
    cipher.setAAD(Buffer.from(context))
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8')
  }

  const get = (sql, ...args) => db.prepare(sql).get(...args)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  // Only old databases need backfilling. Unknown episodes remain unassigned on future boots.
  atomic(() => {
    const columns = new Set(all('PRAGMA table_info(jobs)').map(c => c.name))
    if (!columns.has('agentSession')) run('ALTER TABLE jobs ADD COLUMN agentSession TEXT')
    for (const key of ['episodeId', 'model', 'batchId', 'profileId', 'provider', 'upstreamId', 'canvasNodeId', 'canvasSignature']) {
      if (!columns.has(key)) run('ALTER TABLE jobs ADD COLUMN ' + key + ' TEXT')
    }
    if (!columns.has('profileVersion')) run('ALTER TABLE jobs ADD COLUMN profileVersion INTEGER')
    if (!columns.has('provider')) {
      run("UPDATE jobs SET provider=CASE WHEN source='local' THEN 'local' WHEN type='video' THEN 'gemini' ELSE 'openai' END")
      run("UPDATE jobs SET profileId=provider")
    }
    if (!columns.has('episodeId')) {
      const select = db.prepare('SELECT id,shotId,input FROM jobs WHERE projectId=?')
      const update = db.prepare('UPDATE jobs SET episodeId=?,model=? WHERE id=?')
      for (const row of db.prepare('SELECT id,data FROM projects').iterate()) {
        const project = JSON.parse(row.data)
        for (const job of select.iterate(row.id)) {
          const { episodeId, model } = jobMetadata(JSON.parse(job.input), job.shotId, project)
          update.run(episodeId, model, job.id)
        }
      }
    }
    run('CREATE INDEX IF NOT EXISTS batchJobs ON jobs(projectId,userId,status,batchId)')
    run('CREATE INDEX IF NOT EXISTS episodeJobs ON jobs(projectId,episodeId,createdAt)')
    run('CREATE INDEX IF NOT EXISTS canvasJobs ON jobs(projectId,canvasNodeId,createdAt) WHERE canvasNodeId IS NOT NULL')
  })

  // Call inside the same transaction as enqueuing, refunding or granting credits.
  function post(userId, amount, reason, job) {
    const result = run('UPDATE users SET credits=credits+? WHERE id=? AND credits+?>=0',
      amount, userId, amount)
    check(result.changes, 402, '可用额度不足')
    run('INSERT INTO ledger VALUES (?,?,?,?,?,?,?)',
      userId, amount, reason, job?.id ?? null, job?.projectId ?? null, job?.source ?? 'platform', Date.now())
  }

  return { env, files, work, encrypt, decrypt, get, all, run, atomic, post, close: () => db.close() }
}
