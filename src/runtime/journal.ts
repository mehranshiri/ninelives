import type { Db } from "./db";
import type { Event, EventBody, EventType, Status } from "./events";
import { initialState, reduce, type JobState } from "./reducer";

export class ConflictError extends Error {
  override name = "ConflictError";
}

type From = Status | "new";

const LEGAL = {
  new: new Set<EventType>(["job_created"]),
  pending: new Set<EventType>(["job_claimed"]),
  running: new Set<EventType>([
    "job_claimed",
    "step_started",
    "step_succeeded",
    "step_failed",
    "suspended",
    "job_failed",
    "job_finished",
  ]),
  suspended: new Set<EventType>(["signalled"]),
  failed: new Set<EventType>(["job_retried"]),
  done: new Set<EventType>([]),
} satisfies Record<From, ReadonlySet<EventType>>;

function isLegal(from: From, type: EventType): boolean {
  return LEGAL[from].has(type);
}

export type JournalOptions = { clock?: () => string };

type StoredRow = { job_id: string; seq: number; payload: string; created_at: string };

export type CachedJob = { status: Status; cursor: number; reason: string | null };

type SuspendedBody = Extract<EventBody, { type: "suspended" }>;
type SignalledBody = Extract<EventBody, { type: "signalled" }>;

/** A gate is a suspension, identified by the token it minted. */
export type Gate = { jobId: string; stepIndex: number; step: string };

export class Journal {
  private readonly db: Db;
  private readonly clock: () => string;

  constructor(db: Db, options: JournalOptions = {}) {
    this.db = db;
    this.clock = options.clock ?? (() => new Date().toISOString());
  }

  exists(jobId: string): boolean {
    return this.db.prepare("SELECT 1 FROM jobs WHERE id = ?").get(jobId) !== undefined;
  }

  read(jobId: string): Event[] {
    const rows = this.db
      .prepare("SELECT job_id, seq, payload, created_at FROM events WHERE job_id = ? ORDER BY seq")
      .all(jobId) as StoredRow[];
    return rows.map((row) => {
      const body = JSON.parse(row.payload) as EventBody;
      return { ...body, jobId: row.job_id, seq: row.seq, at: row.created_at } as Event;
    });
  }

  fold(jobId: string): JobState {
    return this.read(jobId).reduce(reduce, initialState(jobId));
  }

  /** The gate a token belongs to. Tokens live in the journal, so there is no second store. */
  gateFor(token: string): Gate | null {
    const rows = this.db
      .prepare("SELECT job_id, payload FROM events WHERE type = 'suspended'")
      .all() as Array<{ job_id: string; payload: string }>;
    for (const row of rows) {
      const body = JSON.parse(row.payload) as SuspendedBody;
      if (body.token === token) {
        return { jobId: row.job_id, stepIndex: body.stepIndex, step: body.step };
      }
    }
    return null;
  }

  /** True once a token has been used. A redelivery must not apply a second decision. */
  isSpent(jobId: string, token: string): boolean {
    const rows = this.db
      .prepare("SELECT payload FROM events WHERE job_id = ? AND type = 'signalled'")
      .all(jobId) as Array<{ payload: string }>;
    return rows.some((row) => (JSON.parse(row.payload) as SignalledBody).token === token);
  }

  /**
   * Appends an event and projects it into the jobs cache in one transaction.
   * The status write is a compare-and-set, so two writers cannot both apply a transition.
   */
  append(jobId: string, body: EventBody): Event {
    return this.db.transaction(() => {
      const cached = this.cachedState(jobId);
      const from: From = cached ? cached.status : "new";
      if (!isLegal(from, body.type)) {
        throw new ConflictError(`illegal transition ${from} -> ${body.type} for job ${jobId}`);
      }

      const current = this.fold(jobId);
      const at = this.clock();
      const event = { ...body, jobId, seq: current.lastSeq + 1, at } as Event;
      const next = reduce(current, event);

      this.insert(event);

      if (cached === null) {
        this.db
          .prepare(
            `INSERT INTO jobs (id, status, cursor, reason, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(jobId, next.status, next.cursor, next.reason, at, at);
      } else {
        // A lease means "a worker is working on this right now". Anything that takes the job out
        // of running, whether suspension, completion, or a denial, must release it, otherwise
        // `jobs` advertises a lease holder for work nobody is doing.
        const result = this.db
          .prepare(
            next.status !== "running"
              ? `UPDATE jobs
                 SET status = ?, cursor = ?, reason = ?, updated_at = ?, lease_owner = NULL, lease_expires_at = NULL
                 WHERE id = ? AND status = ?`
              : `UPDATE jobs SET status = ?, cursor = ?, reason = ?, updated_at = ?
                 WHERE id = ? AND status = ?`,
          )
          .run(next.status, next.cursor, next.reason, at, jobId, cached.status);
        if (result.changes !== 1) {
          throw new ConflictError(`job ${jobId} moved while appending ${body.type}`);
        }
      }

      return event;
    })();
  }

  /**
   * Claims a job atomically. A running job whose lease has expired is claimable, which is
   * how recovery from a killed worker needs no repair step and no extra state.
   */
  claim(jobId: string, worker: string, leaseMs: number): Event | null {
    return this.db.transaction(() => {
      const at = this.clock();
      const leaseUntil = new Date(Date.parse(at) + leaseMs).toISOString();
      const result = this.db
        .prepare(
          `UPDATE jobs
           SET status = 'running', lease_owner = ?, lease_expires_at = ?, updated_at = ?
           WHERE id = ?
             AND (status = 'pending' OR (status = 'running' AND lease_expires_at < ?))`,
        )
        .run(worker, leaseUntil, at, jobId, at);
      if (result.changes !== 1) return null;

      const current = this.fold(jobId);
      const event = {
        type: "job_claimed",
        worker,
        leaseUntil,
        jobId,
        seq: current.lastSeq + 1,
        at,
      } as Event;
      this.insert(event);
      return event;
    })();
  }

  /** The cached projection of a job, read for comparison by `verify`. */
  cachedState(jobId: string): CachedJob | null {
    const row = this.db
      .prepare("SELECT status, cursor, reason FROM jobs WHERE id = ?")
      .get(jobId) as { status: string; cursor: number; reason: string | null } | undefined;
    return row ? { status: row.status as Status, cursor: row.cursor, reason: row.reason } : null;
  }

  private insert(event: Event): void {
    const { jobId, seq, at, ...body } = event;
    const stepIndex = "stepIndex" in body ? (body.stepIndex ?? null) : null;
    this.db
      .prepare(
        `INSERT INTO events (job_id, seq, type, step_index, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(jobId, seq, body.type, stepIndex, JSON.stringify(body), at);
  }
}
