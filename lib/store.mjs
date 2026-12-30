import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const stateDir = join(homedir(), 'Library', 'Application Support', 'QijingPersonal', 'v2')

export function progressRow(j) {
  const waiting=!!j.settlement && j.phase!=='failed' && j.phase!=='done'
  return {key:j.key,phase:j.settlement?.phase??j.phase,
    ...(waiting?{localPhase:j.phase,needsWriteBack:true}:{}),checkedAt:j.checkedAt}
}

// A separate lock is released by the OS on exit, including a crash. Receipts
// commit to canvas.sqlite before the next network step, outside this lock DB.
export class Store {
  constructor(dir = stateDir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.inputs=join(dir,'references')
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
  *runsForOwner(owner) {
    const rows=this.db.prepare("SELECT data FROM runs WHERE json_extract(data,'$.owner')=? ORDER BY seq DESC").iterate(owner)
    for (const row of rows) yield JSON.parse(row.data)
  }
  inFlight(owner) {
    return this.db.prepare(`SELECT count(*) AS n FROM runs,json_each(runs.data,'$.jobs') AS job
      WHERE json_extract(runs.data,'$.owner')=?
      AND json_extract(job.value,'$.phase') IN ('submitting','pending','unknown','saving')
      AND json_extract(job.value,'$.settlement') IS NULL`).get(owner).n
  }
  productionRun(project) {
    return this.db.prepare("SELECT id FROM runs WHERE json_extract(data,'$.project')=? AND json_extract(data,'$.workflowMode')='production' LIMIT 1").get(project)?.id
  }
  pending(owner) {
    // Include old runs beyond the recent list. A settled result still needs
    // an explicit canvas sync, but no longer needs repeated queue polling.
    return this.db.prepare(`SELECT id FROM runs WHERE (? IS NULL OR json_extract(data,'$.owner')=?) AND EXISTS (
      SELECT 1 FROM json_each(runs.data, '$.jobs')
      WHERE json_extract(value, '$.phase') IN ('submitting','pending','unknown','saving','failed')
      AND json_extract(value, '$.settlement') IS NULL)
      ORDER BY COALESCE(json_extract(data,'$.lastAttempt'),json_extract(data,'$.lastChecked'),''),seq LIMIT 11`)
      .all(owner??null,owner??null).map(x=>x.id)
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
        source:'local',lastChecked:r.lastChecked,workflowMode:r.workflowMode??'legacy',
        jobs:r.jobs.map(progressRow) }
    })
  }
  close() { this.lock.close(); this.db.close() }
}
