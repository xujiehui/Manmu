import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openStore } from './store.mjs'
import { assetResolver, readProject } from './projects.mjs'
import { saveReviews } from './reviews.mjs'

const picture = Buffer.from('synthetic reference image')
const filename = 'a1b2c3.png'
const image = '/api/files/' + filename
const comments = [{ id: 'note', rev: 5, author: '审片人', text: '保持夜景', time: '00:03' }]
const oldData = {
  name: '夜景', budget: 120, assets: [{ id: 'city', image }],
  episodes: [{ id: 'ep', shots: [{ id: 's', duration: 2, image, assetIds: ['city'] }] }],
  reviews: { s: { status: '已通过', comments } },
}

async function seedOldStore(directory) {
  const db = openStore({ MANMU_DATA: directory })
  try {
    db.run('DROP INDEX batchJobs')
    db.run('DROP INDEX episodeJobs')
    for (const column of ['episodeId', 'batchId', 'model']) db.run('ALTER TABLE jobs DROP COLUMN ' + column)
    db.run("INSERT INTO users(id, username, openai) VALUES('o','owner',?)", db.encrypt('synthetic', 'oopenai'))
    db.run("INSERT INTO users(id, username) VALUES('r','审片人')")
    db.run("INSERT INTO projects VALUES ('p', ?, 6, 8000)", JSON.stringify(oldData))
    db.run("INSERT INTO projects VALUES ('q', ?, 1, 7000)", JSON.stringify({ name: '个人项目', episodes: [] }))
    db.run("INSERT INTO members VALUES ('p','o','owner'),('p','r','reviewer'),('q','o','owner')")
    db.run("INSERT INTO files VALUES (?, 'p')", filename)
    db.run(`INSERT INTO jobs(id,userId,projectId,shotId,input,status,cost)
      VALUES('j','o','p','s','{"model":"legacy-model"}','success',10)`)
    await writeFile(join(db.files, filename), picture)
  } finally {
    db.close()
  }
}

async function verifyReferences(db, data) {
  assert.deepEqual(data.reviews.s.comments, comments)
  assert.deepEqual(data.assets, oldData.assets)
  assert.deepEqual(data.episodes, oldData.episodes)
  const resolve = assetResolver(db, 'p', db.files)
  assert.deepEqual(await readFile(resolve(data.episodes[0].shots[0].image)), picture)
  assert.equal(db.decrypt(db.get("SELECT openai FROM users WHERE id='o'").openai, 'oopenai'), 'synthetic')
  assert.equal(db.get('SELECT count(*) n FROM projects').n, 2)
  assert.equal(db.get('SELECT count(*) n FROM members').n, 3)
  assert.equal(db.get('PRAGMA integrity_check').integrity_check, 'ok')
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), [])
}

test('MM-001/004 offline backup, review upgrade, legacy restore and second upgrade preserve references', async t => {
  const root = await mkdtemp(join(tmpdir(), 'manmu-offline-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const live = join(root, 'live')
  const backup = join(root, 'backup')
  const restored = join(root, 'restored')
  await seedOldStore(live)
  // Copy only after close, including the private key, original database and media tree.
  await cp(live, backup, { recursive: true })
  const before = await readFile(join(backup, 'studio.sqlite'))
  const db = openStore({ MANMU_DATA: live })
  try {
    const record = readProject(db, 'r', 'p')
    assert.equal(record.data.teamReview, true)
    assert.equal(record.data.reviews.s.status, '待复核')
    assert.equal(record.data.reviews.s.history.length, 1)
    assert.equal(db.get("SELECT data FROM projects WHERE id='p'").data, JSON.stringify(oldData))
    assert.equal(db.get("SELECT episodeId FROM jobs WHERE id='j'").episodeId, 'ep')
    const next = structuredClone(record.data)
    next.reviews.s.status = '已通过'
    saveReviews(record, next, '审片人')
    db.run("UPDATE projects SET data=?, revision=7 WHERE id='p'", JSON.stringify(next))
    const saved = readProject(db, 'o', 'p')
    assert.equal(saved.data.reviews.s.approved.revision, 7)
    await verifyReferences(db, saved.data)
  } finally {
    db.close()
  }
  assert.notDeepEqual(await readFile(join(live, 'studio.sqlite')), before)
  await cp(backup, restored, { recursive: true })
  const restoredFile = join(restored, 'studio.sqlite')
  assert.deepEqual(await readFile(restoredFile), before)
  const raw = new DatabaseSync(restoredFile, { readOnly: true })
  try {
    assert.equal(raw.prepare('PRAGMA table_info(jobs)').all().some(c => c.name === 'episodeId'), false)
    const project = raw.prepare("SELECT data,revision FROM projects WHERE id='p'").get()
    assert.equal(project.revision, 6)
    assert.deepEqual(JSON.parse(project.data), oldData)
    assert.equal(raw.prepare("SELECT filename FROM files WHERE projectId='p'").get().filename, filename)
  } finally {
    raw.close()
  }
  const reopened = openStore({ MANMU_DATA: restored })
  try {
    const recovered = readProject(reopened, 'o', 'p')
    assert.equal(recovered.data.reviews.s.status, '待复核')
    assert.equal(recovered.data.reviews.s.history.length, 1)
    assert.equal(recovered.data.teamReview, true)
    await verifyReferences(reopened, recovered.data)
  } finally {
    reopened.close()
  }
})
