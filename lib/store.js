import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
export class Store {
  constructor(dir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dir, 'sim.sqlite'));
    this.db.exec(
      'PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL)',
    );
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS reviews (session TEXT, turn INTEGER, version INTEGER, decision TEXT, at TEXT, PRIMARY KEY(session,turn))',
    );
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS rounds (id TEXT PRIMARY KEY, session TEXT NOT NULL, result TEXT NOT NULL)',
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS feedback_jobs (key TEXT PRIMARY KEY,session TEXT NOT NULL,workspace TEXT NOT NULL,topic TEXT NOT NULL,status TEXT NOT NULL,payload TEXT, detail TEXT NOT NULL DEFAULT '',token TEXT, due INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0); CREATE INDEX IF NOT EXISTS sim_job_due ON feedback_jobs(status,due); CREATE INDEX IF NOT EXISTS sim_workspace ON sessions(workspace)",
    );
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  topics(workspace) {
    return this.db
      .prepare(
        "SELECT id, data FROM sessions WHERE workspace=? AND id LIKE 'auto:%' ORDER BY rowid DESC",
      )
      .all(workspace)
      .map((row) => {
        const state = JSON.parse(row.data);
        return { id: row.id, topic: state.topic, state };
      });
  }
  enqueue(key, session, workspace, topic, payload) {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO feedback_jobs(key,session,workspace,topic,status,payload) VALUES(?,?,?,?,'queued',?)",
      )
      .run(key, session, workspace, topic, JSON.stringify(payload));
  }
  claim(now = Date.now()) {
    return this.transaction(() => {
      const row = this.db
        .prepare(
          "SELECT * FROM feedback_jobs WHERE status IN ('queued','running') AND due<=? ORDER BY rowid LIMIT 1",
        )
        .get(now);
      if (!row) return;
      const token = randomUUID();
      this.db
        .prepare(
          "UPDATE feedback_jobs SET status='running', token=?, due=?, attempts=attempts+1 WHERE key=?",
        )
        .run(token, now + 9 * 60_000, row.key);
      return { ...row, token, attempts: row.attempts + 1, payload: JSON.parse(row.payload) };
    });
  }
  owns(job) {
    return !!this.db
      .prepare("SELECT 1 FROM feedback_jobs WHERE key=? AND token=? AND status='running'")
      .get(job.key, job.token);
  }
  settle(job, status, detail = '', delay = 0) {
    this.db
      .prepare(
        "UPDATE feedback_jobs SET status=?,detail=?,token=NULL,due=?,payload=CASE WHEN ?='queued' THEN payload ELSE NULL END WHERE key=? AND token=?",
      )
      .run(status, detail, Date.now() + delay, status, job.key, job.token);
  }
  cancelJobs(session, keyPrefix, except = '') {
    const sql =
      "UPDATE feedback_jobs SET status='cancelled', payload=NULL,token=NULL WHERE session=? AND status IN ('queued','running')";
    if (keyPrefix)
      this.db.prepare(sql + ' AND instr(key,?)=1 AND key<>?').run(session, keyPrefix, except);
    else this.db.prepare(sql).run(session);
  }
  latestJobs(session) {
    return this.db
      .prepare(
        'SELECT key,topic,status,detail,attempts FROM feedback_jobs WHERE session=? ORDER BY rowid DESC LIMIT 8',
      )
      .all(session);
  }
  recordReview(session, turn, version, decision) {
    this.db
      .prepare('INSERT OR REPLACE INTO reviews VALUES(?,?,?,?,?)')
      .run(session, turn, version, decision, new Date().toISOString());
  }
  lastReview(session) {
    return this.db
      .prepare('SELECT turn,version,decision,at FROM reviews WHERE session=? ORDER BY turn DESC LIMIT 1')
      .get(session);
  }
  journal(session, workspace, revision, job) {
    const db = this.db,
      self = this;
    const update = (id, data) =>
      db
        .prepare('UPDATE rounds SET result=? WHERE id=? AND session=?')
        .run(JSON.stringify(data), id, session);
    return {
      prior() {
        return self
          .recent(session)
          .filter((r) => r.status === 'finished')
          .map((r) => ({
            base: r.base,
            rule: r.rule,
            fixed: r.fixed,
            regressed: r.regressed,
            stillFailed: r.after.filter((outcome) => !outcome.pass).map((outcome) => outcome.id),
            accepted: r.accepted,
            selection: r.selection,
          }));
      },
      start(record) {
        db.prepare('INSERT INTO rounds VALUES(?,?,?)').run(
          record.id,
          session,
          JSON.stringify({ status: 'proposed', ...record }),
        );
      },
      finish(result, state) {
        db.exec('BEGIN IMMEDIATE');
        try {
          if (job && !self.owns(job)) throw Error('后台任务已取消或被接管');
          self.save(session, workspace, revision, state);
          if (job) self.settle(job, result.accepted ? 'adopted' : 'retained', result.id);
          update(result.id, { status: 'finished', ...result });
          db.exec('COMMIT');
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      },
      fail(id, error) {
        const row = db.prepare('SELECT result FROM rounds WHERE id=? AND session=?').get(id, session);
        if (row)
          update(id, {
            ...JSON.parse(row.result),
            status: 'failed',
            error: String(error.message).slice(0, 240),
          });
      },
    };
  }
  recent(id) {
    return this.db
      .prepare('SELECT result FROM rounds WHERE session=? ORDER BY rowid DESC LIMIT 8')
      .all(id)
      .map((x) => JSON.parse(x.result));
  }
  load(id) {
    const row = this.db.prepare('SELECT workspace,revision,data FROM sessions WHERE id=?').get(id);
    return row && { workspace: row.workspace, revision: row.revision, state: JSON.parse(row.data) };
  }
  save(id, workspace, revision, state) {
    const data = JSON.stringify(state);
    const result =
      revision === 0
        ? this.db.prepare('INSERT OR IGNORE INTO sessions VALUES(?,?,1,?)').run(id, workspace, data)
        : this.db
            .prepare(
              'UPDATE sessions SET revision=revision+1,data=? WHERE id=? AND revision=? AND workspace=?',
            )
            .run(data, id, revision, workspace);
    if (result.changes !== 1) throw Error('会话策略已被另一项操作更新，请查看 /sim status 后重试');
  }
  close() {
    this.db.close();
  }
}
