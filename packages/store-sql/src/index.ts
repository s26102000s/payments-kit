import type { ClientAction, PaymentPatch, PaymentRecord, PaymentStatus, PaymentStore } from '@payments-kit/core';

export type SqlDialect = 'postgres' | 'mysql' | 'sqlite';

/**
 * The only thing a database driver must provide. SQL passed in uses `?` placeholders;
 * adapters for drivers that need another style (pg) convert them.
 */
export interface SqlExecutor {
  /** Run a write statement. `changes` is the number of rows inserted, updated or deleted. */
  run(sql: string, params: unknown[]): Promise<{ changes: number }>;
  /** Run a query and return rows keyed by column name. */
  all(sql: string, params: unknown[]): Promise<Record<string, unknown>[]>;
}

export interface SqlStoreOptions {
  executor: SqlExecutor;
  dialect: SqlDialect;
  /** Prefix for table names, e.g. "pk_". Letters, digits and underscores only. */
  tablePrefix?: string;
}

function tableNames(prefix = '') {
  if (!/^[A-Za-z0-9_]*$/.test(prefix)) throw new Error('tablePrefix may contain only letters, digits and underscores');
  return { payments: `${prefix}payments`, events: `${prefix}payment_events` };
}

/** CREATE TABLE statements for the chosen dialect. Safe to run repeatedly. */
export function getSchemaSql(dialect: SqlDialect, tablePrefix = ''): string[] {
  const t = tableNames(tablePrefix);
  const suffix = dialect === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';
  return [
    `CREATE TABLE IF NOT EXISTS ${t.payments} (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  provider_id VARCHAR(64) NOT NULL,
  provider_payment_id VARCHAR(255) NOT NULL,
  status VARCHAR(32) NOT NULL,
  amount BIGINT NOT NULL,
  currency VARCHAR(3) NOT NULL,
  refunded_amount BIGINT NOT NULL DEFAULT 0,
  order_id VARCHAR(255) NULL,
  owner_id VARCHAR(255) NULL,
  metadata TEXT NULL,
  idempotency_key VARCHAR(255) NOT NULL,
  client_action TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE (provider_id, idempotency_key),
  UNIQUE (provider_id, provider_payment_id)${dialect === 'mysql' ? `,\n  INDEX ${t.payments}_stale (status, updated_at)` : ''}
)${suffix}`,
    // MySQL has no CREATE INDEX IF NOT EXISTS, so it gets the index inline above.
    ...(dialect === 'mysql'
      ? []
      : [`CREATE INDEX IF NOT EXISTS ${t.payments}_stale ON ${t.payments} (status, updated_at)`]),
    `CREATE TABLE IF NOT EXISTS ${t.events} (
  provider_id VARCHAR(64) NOT NULL,
  event_id VARCHAR(255) NOT NULL,
  processed_at BIGINT NOT NULL,
  PRIMARY KEY (provider_id, event_id)
)${suffix}`,
  ];
}

/** Create the tables if they do not exist. */
export async function migrate(executor: SqlExecutor, dialect: SqlDialect, tablePrefix = ''): Promise<void> {
  for (const statement of getSchemaSql(dialect, tablePrefix)) await executor.run(statement, []);
}

const COLUMNS = [
  'id',
  'provider_id',
  'provider_payment_id',
  'status',
  'amount',
  'currency',
  'refunded_amount',
  'order_id',
  'owner_id',
  'metadata',
  'idempotency_key',
  'client_action',
  'version',
  'created_at',
  'updated_at',
] as const;

const PATCH_COLUMNS: Record<keyof PaymentPatch, string> = {
  providerId: 'provider_id',
  providerPaymentId: 'provider_payment_id',
  status: 'status',
  amount: 'amount',
  currency: 'currency',
  refundedAmount: 'refunded_amount',
  orderId: 'order_id',
  owner: 'owner_id',
  metadata: 'metadata',
  idempotencyKey: 'idempotency_key',
  clientAction: 'client_action',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

function toColumnValue(key: keyof PaymentPatch, value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.getTime();
  if (key === 'metadata' || key === 'clientAction') return JSON.stringify(value);
  return value;
}

function fromRow(row: Record<string, unknown>): PaymentRecord {
  const text = (v: unknown) => (v === null || v === undefined ? undefined : String(v));
  const record: PaymentRecord = {
    id: String(row.id),
    providerId: String(row.provider_id),
    providerPaymentId: String(row.provider_payment_id),
    status: String(row.status) as PaymentStatus,
    amount: Number(row.amount),
    currency: String(row.currency),
    refundedAmount: Number(row.refunded_amount),
    idempotencyKey: String(row.idempotency_key),
    clientAction: JSON.parse(String(row.client_action)) as ClientAction,
    version: Number(row.version),
    createdAt: new Date(Number(row.created_at)),
    updatedAt: new Date(Number(row.updated_at)),
  };
  const orderId = text(row.order_id);
  const owner = text(row.owner_id);
  const metadata = text(row.metadata);
  if (orderId !== undefined) record.orderId = orderId;
  if (owner !== undefined) record.owner = owner;
  if (metadata !== undefined) record.metadata = JSON.parse(metadata) as Record<string, string>;
  return record;
}

function isDuplicateKeyError(error: unknown): boolean {
  const e = error as { code?: unknown; errno?: unknown } | null;
  return e?.code === 'ER_DUP_ENTRY' || e?.errno === 1062;
}

/**
 * A PaymentStore on any SQL database. Atomicity comes from database constraints,
 * so it is safe across processes and servers.
 */
export function createSqlStore(options: SqlStoreOptions): PaymentStore {
  const { executor, dialect } = options;
  const t = tableNames(options.tablePrefix);

  /** Insert a row, returning false (not throwing) if a unique constraint rejects it. */
  const insertOrSkip = async (table: string, columns: readonly string[], values: unknown[]): Promise<boolean> => {
    const marks = columns.map(() => '?').join(', ');
    const list = columns.join(', ');
    try {
      if (dialect === 'mysql') {
        // INSERT IGNORE would also swallow data errors, so catch only duplicate-key errors.
        const r = await executor.run(`INSERT INTO ${table} (${list}) VALUES (${marks})`, values);
        return r.changes > 0;
      }
      const r = await executor.run(`INSERT INTO ${table} (${list}) VALUES (${marks}) ON CONFLICT DO NOTHING`, values);
      return r.changes > 0;
    } catch (error) {
      if (dialect === 'mysql' && isDuplicateKeyError(error)) return false;
      throw error;
    }
  };

  const selectOne = async (where: string, params: unknown[]): Promise<PaymentRecord | null> => {
    const rows = await executor.all(`SELECT ${COLUMNS.join(', ')} FROM ${t.payments} WHERE ${where}`, params);
    return rows[0] ? fromRow(rows[0]) : null;
  };

  const store: PaymentStore = {
    async insert(record) {
      const values = [
        record.id,
        record.providerId,
        record.providerPaymentId,
        record.status,
        record.amount,
        record.currency,
        record.refundedAmount,
        record.orderId ?? null,
        record.owner ?? null,
        record.metadata ? JSON.stringify(record.metadata) : null,
        record.idempotencyKey,
        JSON.stringify(record.clientAction),
        record.version,
        record.createdAt.getTime(),
        record.updatedAt.getTime(),
      ];
      if (await insertOrSkip(t.payments, COLUMNS, values)) return { ...record };
      const existing = await store.findByIdempotencyKey(record.providerId, record.idempotencyKey);
      if (existing) return existing;
      throw new Error('Insert rejected by a unique constraint other than idempotency key (duplicate id or provider payment id)');
    },

    get: (id) => selectOne('id = ?', [id]),

    findByProviderPaymentId: (providerId, providerPaymentId) =>
      selectOne('provider_id = ? AND provider_payment_id = ?', [providerId, providerPaymentId]),

    findByIdempotencyKey: (providerId, key) => selectOne('provider_id = ? AND idempotency_key = ?', [providerId, key]),

    async update(id, patch, expectedVersion) {
      const sets: string[] = [];
      const params: unknown[] = [];
      for (const key of Object.keys(patch) as (keyof PaymentPatch)[]) {
        if (patch[key] === undefined) continue;
        sets.push(`${PATCH_COLUMNS[key]} = ?`);
        params.push(toColumnValue(key, patch[key]));
      }
      sets.push('version = version + 1');
      let where = 'id = ?';
      params.push(id);
      if (expectedVersion !== undefined) {
        where += ' AND version = ?';
        params.push(expectedVersion);
      }
      const result = await executor.run(`UPDATE ${t.payments} SET ${sets.join(', ')} WHERE ${where}`, params);
      if (result.changes === 0) {
        if (!(await store.get(id))) throw new Error(`Payment ${id} not found`);
        return null;
      }
      return store.get(id);
    },

    async listStale({ statuses, updatedBefore, createdAfter, limit }) {
      if (statuses.length === 0) return [];
      // Inlined after validation: some drivers reject a bound LIMIT parameter.
      const max = Math.max(1, Math.min(1000, Math.floor(Number(limit)) || 1));
      const marks = statuses.map(() => '?').join(', ');
      const rows = await executor.all(
        `SELECT ${COLUMNS.join(', ')} FROM ${t.payments} WHERE status IN (${marks}) AND updated_at < ? AND created_at > ? ORDER BY updated_at ASC LIMIT ${max}`,
        [...statuses, updatedBefore.getTime(), createdAfter.getTime()],
      );
      return rows.map(fromRow);
    },

    markEventProcessed: (providerId, eventId) =>
      insertOrSkip(t.events, ['provider_id', 'event_id', 'processed_at'], [providerId, eventId, Date.now()]),

    async unmarkEventProcessed(providerId, eventId) {
      await executor.run(`DELETE FROM ${t.events} WHERE provider_id = ? AND event_id = ?`, [providerId, eventId]);
    },
  };
  return store;
}

// ---------------------------------------------------------------------------------------------
// Driver adapters. Structural types, so this package depends on no driver.
// ---------------------------------------------------------------------------------------------

const nullify = (params: unknown[]) => params.map((p) => (p === undefined ? null : p));

/** node:sqlite (DatabaseSync, built into Node 22+) and better-sqlite3. */
export function fromSqlite(db: {
  prepare(sql: string): { run(...params: any[]): { changes: number | bigint }; all(...params: any[]): any[] };
}): SqlExecutor {
  return {
    async run(sql, params) {
      return { changes: Number(db.prepare(sql).run(...nullify(params)).changes) };
    },
    async all(sql, params) {
      return db.prepare(sql).all(...nullify(params)) as Record<string, unknown>[];
    },
  };
}

/** node-postgres `Pool` or `Client`. Converts `?` placeholders to `$1, $2, ...`. */
export function fromPg(pool: {
  query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}): SqlExecutor {
  const numbered = (sql: string) => {
    let n = 0;
    return sql.replace(/\?/g, () => `$${++n}`);
  };
  return {
    async run(sql, params) {
      const r = await pool.query(numbered(sql), nullify(params));
      return { changes: r.rowCount ?? 0 };
    },
    async all(sql, params) {
      return (await pool.query(numbered(sql), nullify(params))).rows as Record<string, unknown>[];
    },
  };
}

/** mysql2/promise `Pool` or `Connection`. */
export function fromMysql2(pool: {
  execute(sql: string, values?: any): Promise<any>;
}): SqlExecutor {
  return {
    async run(sql, params) {
      const [result] = await pool.execute(sql, nullify(params));
      return { changes: Number(result?.affectedRows ?? 0) };
    },
    async all(sql, params) {
      const [rows] = await pool.execute(sql, nullify(params));
      return rows as Record<string, unknown>[];
    },
  };
}
