import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const stateDir = join(homedir(), 'Library', 'Application Support', 'QijingPersonal', 'v2')

// A separate lock is released by the OS on exit, including a crash. Receipts
// commit to canvas.sqlite before the next network step, outside this lock DB.
export class Store {
  constructor(dir = stateDir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.lock = new DatabaseSync(join(dir, 'writer.sqlite'))
    this.db = new DatabaseSync(join(dir, 'canvas.sqlite'))
    this.db.exec('PRAGMA busy_timeout=2500; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data TEXT NOT NULL)')
    this.busy = false
  }
  async exclusive(fn) {
    const busy = '另一个奇镜操作正在执行，请稍后用原编号查询。'
    if (this.busy) throw Error(busy)
    try { this.lock.exec('BEGIN IMMEDIATE') } catch { throw Error(busy) }
    this.busy = true
    try { return await fn() }
    finally { this.busy = false; this.lock.exec('ROLLBACK') }
  }
  save(run) {
    run.updated = new Date().toISOString()
    this.db.prepare('INSERT INTO runs(id,seq,data) VALUES (?,(SELECT coalesce(max(seq),0)+1 FROM runs),?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,seq=excluded.seq').run(run.id, JSON.stringify(run))
  }
  get(id) {
    const row = this.db.prepare('SELECT data FROM runs WHERE id=?').get(id)
    return row && JSON.parse(row.data)
  }
  productionRun(project) {
    return this.db.prepare("SELECT id FROM runs WHERE json_extract(data,'$.project')=? AND json_extract(data,'$.workflowMode')='production' LIMIT 1").get(project)?.id
  }
  recent(query) {
    const rows=query ? this.db.prepare(`
      SELECT data FROM runs
      WHERE instr(lower(id),lower(?1))>0
         OR instr(lower(json_extract(data,'$.title')),lower(?1))>0
         OR instr(lower(json_extract(data,'$.project')),lower(?1))>0
         OR instr(lower(json_extract(data,'$.url')),lower(?1))>0
      ORDER BY seq DESC`).all({'?1':query}) :
      this.db.prepare('SELECT data FROM runs ORDER BY seq DESC LIMIT 10').all()
    return rows.map(row => {
      const r = JSON.parse(row.data)
      return { run:r.id, title:r.title, url:r.url, updated:r.updated, state:r.state,
        jobs:r.jobs.map(j => ({key:j.key, phase:j.phase})) }
    })
  }
  close() { this.lock.close(); this.db.close() }
}
