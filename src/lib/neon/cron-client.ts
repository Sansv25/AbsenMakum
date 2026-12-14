import { createClient as createServerClient } from '@/lib/supabase/server';
import { createClient as createDirectClient, type SupabaseClient } from '@supabase/supabase-js';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { createStorageFacadeProxy, withNeonDataApi } from '@/lib/neon/data-client';
import { createServerMediaBucketHandlers } from '@/lib/media/server-storage';

type FilterOp =
  | { type: 'eq' | 'neq' | 'gte' | 'lte' | 'lt' | 'gt'; col: string; val: unknown }
  | { type: 'in'; col: string; vals: unknown[] };

type QueryAction = 'select' | 'insert' | 'upsert' | 'update' | 'delete';

interface QueryResult<T = Record<string, unknown>> {
  data: T | null;
  error: { message: string } | null;
}

const TABLE_CONFLICT_COLUMNS: Record<string, string> = {
  ticketing_settings: 'key',
  bot_workers: 'bot_id',
};

function assertSafeIdent(ident: string): string {
  const trimmed = ident.trim();
  if (!/^[a-z_][a-z0-9_]*$/i.test(trimmed)) {
    throw new Error(`Invalid SQL identifier: ${ident}`);
  }
  return `"${trimmed}"`;
}

function parseSelectColumns(columns: string | undefined): string {
  const trimmed = (columns || '*').trim();
  if (!trimmed || trimmed === '*') return '*';
  return trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map(assertSafeIdent)
    .join(', ');
}

function normalizeSqlParam(val: unknown): { value: unknown; castJsonb: boolean } {
  if (val !== null && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
    return { value: JSON.stringify(val), castJsonb: true };
  }
  return { value: val instanceof Date ? val.toISOString() : val, castJsonb: false };
}

function buildWhereClause(
  filters: FilterOp[],
  params: unknown[]
): { sql: string; emptyIn: boolean } {
  if (filters.length === 0) return { sql: '', emptyIn: false };

  const clauses: string[] = [];
  for (const f of filters) {
    const colSql = assertSafeIdent(f.col);
    if (f.type === 'in') {
      if (f.vals.length === 0) {
        return { sql: ' WHERE FALSE', emptyIn: true };
      }
      params.push(f.vals.map((v) => String(v)));
      clauses.push(`${colSql}::text = ANY($${params.length}::text[])`);
      continue;
    }

    if (f.val === null) {
      if (f.type === 'eq') {
        clauses.push(`${colSql} IS NULL`);
        continue;
      }
      if (f.type === 'neq') {
        clauses.push(`${colSql} IS NOT NULL`);
        continue;
      }
    }

    params.push(f.val instanceof Date ? f.val.toISOString() : f.val);
    const opMap = {
      eq: '=',
      neq: '<>',
      gte: '>=',
      lte: '<=',
      lt: '<',
      gt: '>',
    } as const;
    clauses.push(`${colSql} ${opMap[f.type]} $${params.length}`);
  }

  return { sql: ` WHERE ${clauses.join(' AND ')}`, emptyIn: false };
}

class NeonHttpQueryBuilder implements PromiseLike<QueryResult<unknown>> {
  private action: QueryAction = 'select';
  private selectCols = '*';
  private filters: FilterOp[] = [];
  private orderBy: Array<{ col: string; ascending: boolean }> = [];
  private limitCount: number | null = null;
  private singleMode: 'none' | 'single' | 'maybeSingle' = 'none';
  private payload: Record<string, unknown> | Array<Record<string, unknown>> | null = null;
  private onConflictCol: string | null = null;

  constructor(
    private readonly sqlEndpoint: string,
    private readonly connectionString: string,
    private readonly table: string
  ) {}

  select(columns = '*') {
    if (this.action === 'select') {
      this.selectCols = columns;
    }
    return this;
  }

  insert(values: Record<string, unknown> | Array<Record<string, unknown>>) {
    this.action = 'insert';
    this.payload = values;
    return this;
  }

  upsert(
    values: Record<string, unknown> | Array<Record<string, unknown>>,
    options?: { onConflict?: string }
  ) {
    this.action = 'upsert';
    this.payload = values;
    this.onConflictCol = options?.onConflict || null;
    return this;
  }

  update(values: Record<string, unknown>) {
    this.action = 'update';
    this.payload = values;
    return this;
  }

  delete() {
    this.action = 'delete';
    return this;
  }

  eq(col: string, val: unknown) {
    this.filters.push({ type: 'eq', col, val });
    return this;
  }

  neq(col: string, val: unknown) {
    this.filters.push({ type: 'neq', col, val });
    return this;
  }

  gte(col: string, val: unknown) {
    this.filters.push({ type: 'gte', col, val });
    return this;
  }

  lte(col: string, val: unknown) {
    this.filters.push({ type: 'lte', col, val });
    return this;
  }

  lt(col: string, val: unknown) {
    this.filters.push({ type: 'lt', col, val });
    return this;
  }

  gt(col: string, val: unknown) {
    this.filters.push({ type: 'gt', col, val });
    return this;
  }

  in(col: string, vals: unknown[]) {
    this.filters.push({ type: 'in', col, vals });
    return this;
  }

  order(col: string, options?: { ascending?: boolean }) {
    this.orderBy.push({ col, ascending: options?.ascending !== false });
    return this;
  }

  limit(count: number) {
    this.limitCount = count;
    return this;
  }

  single() {
    this.singleMode = 'single';
    this.limitCount = 1;
    return this;
  }

  maybeSingle() {
    this.singleMode = 'maybeSingle';
    this.limitCount = 1;
    return this;
  }

  private async runSql(query: string, params: unknown[]): Promise<Record<string, unknown>[]> {
    const res = await fetch(this.sqlEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Neon-Connection-String': this.connectionString,
      },
      body: JSON.stringify({ query, params }),
    });

    const json = (await res.json().catch(() => null)) as
      | { rows?: Record<string, unknown>[]; message?: string; error?: string }
      | null;

    if (!res.ok) {
      throw new Error(json?.message || json?.error || `Neon HTTP SQL error (${res.status})`);
    }
    return Array.isArray(json?.rows) ? json.rows : [];
  }

  private async execute(): Promise<QueryResult<unknown>> {
    try {
      const tableSql = `"public".${assertSafeIdent(this.table)}`;
      const params: unknown[] = [];
      let rows: Record<string, unknown>[] = [];

      if (this.action === 'select') {
        const colsSql = parseSelectColumns(this.selectCols);
        const where = buildWhereClause(this.filters, params);
        if (where.emptyIn) {
          return {
            data: this.singleMode === 'none' ? [] : null,
            error: null,
          };
        }

        const orderSql =
          this.orderBy.length > 0
            ? ` ORDER BY ${this.orderBy
                .map((o) => `${assertSafeIdent(o.col)} ${o.ascending ? 'ASC' : 'DESC'}`)
                .join(', ')}`
            : '';
        const limitSql =
          typeof this.limitCount === 'number' && this.limitCount >= 0
            ? ` LIMIT ${Math.floor(this.limitCount)}`
            : '';

        rows = await this.runSql(
          `SELECT ${colsSql} FROM ${tableSql}${where.sql}${orderSql}${limitSql}`,
          params
        );
      } else if (this.action === 'insert' || this.action === 'upsert') {
        const items = Array.isArray(this.payload)
          ? this.payload
          : this.payload
          ? [this.payload]
          : [];
        if (items.length === 0) {
          return { data: [], error: null };
        }

        const keys = Array.from(
          new Set(items.flatMap((item) => Object.keys(item)))
        );
        const colsSql = keys.map(assertSafeIdent).join(', ');
        const valueTuples = items.map((item) => {
          const placeholders = keys.map((k) => {
            const { value, castJsonb } = normalizeSqlParam(item[k] === undefined ? null : item[k]);
            params.push(value);
            return `$${params.length}${castJsonb ? '::jsonb' : ''}`;
          });
          return `(${placeholders.join(', ')})`;
        });

        let conflictSql = '';
        if (this.action === 'upsert') {
          const conflictCol =
            this.onConflictCol || TABLE_CONFLICT_COLUMNS[this.table] || 'id';
          const conflictIdent = assertSafeIdent(conflictCol);
          const updatableCols = keys.filter((k) => k !== conflictCol);
          if (updatableCols.length > 0) {
            const assignments = updatableCols
              .map((k) => `${assertSafeIdent(k)} = EXCLUDED.${assertSafeIdent(k)}`)
              .join(', ');
            conflictSql = ` ON CONFLICT (${conflictIdent}) DO UPDATE SET ${assignments}`;
          } else {
            conflictSql = ` ON CONFLICT (${conflictIdent}) DO NOTHING`;
          }
        }

        rows = await this.runSql(
          `INSERT INTO ${tableSql} (${colsSql}) VALUES ${valueTuples.join(', ')}${conflictSql} RETURNING *`,
          params
        );
      } else if (this.action === 'update') {
        const record = (Array.isArray(this.payload) ? this.payload[0] : this.payload) || {};
        const entries = Object.entries(record).filter(([, v]) => v !== undefined);
        if (entries.length === 0) {
          return { data: [], error: null };
        }
        const setClauses = entries.map(([k, v]) => {
          const { value, castJsonb } = normalizeSqlParam(v);
          params.push(value);
          return `${assertSafeIdent(k)} = $${params.length}${castJsonb ? '::jsonb' : ''}`;
        });
        const where = buildWhereClause(this.filters, params);
        if (where.emptyIn) {
          return { data: [], error: null };
        }

        rows = await this.runSql(
          `UPDATE ${tableSql} SET ${setClauses.join(', ')}${where.sql} RETURNING *`,
          params
        );
      } else if (this.action === 'delete') {
        const where = buildWhereClause(this.filters, params);
        if (where.emptyIn) {
          return { data: [], error: null };
        }
        if (!where.sql) {
          throw new Error(`Refusing unfiltered DELETE on ${this.table}`);
        }
        rows = await this.runSql(`DELETE FROM ${tableSql}${where.sql} RETURNING *`, params);
      }

      if (this.singleMode === 'maybeSingle') {
        return { data: rows[0] ?? null, error: null };
      }
      if (this.singleMode === 'single') {
        if (!rows[0]) {
          return { data: null, error: { message: 'Row not found' } };
        }
        return { data: rows[0], error: null };
      }
      return { data: rows, error: null };
    } catch (err: unknown) {
      return {
        data: null,
        error: { message: err instanceof Error ? err.message : 'Neon cron SQL query failed' },
      };
    }
  }

  then<TResult1 = QueryResult<unknown>, TResult2 = never>(
    onfulfilled?: ((value: QueryResult<unknown>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

export function createNeonSqlCronClient(databaseUrl: string): SupabaseClient | null {
  const trimmed = databaseUrl.trim();
  if (!trimmed) return null;

  let host = '';
  try {
    host = new URL(trimmed).host;
  } catch {
    return null;
  }
  if (!host) return null;

  const sqlEndpoint = `https://${host}/sql`;
  const storageClient =
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
      ? createDirectClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL,
          process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
        )
      : null;

  const baseStorage = (storageClient?.storage ?? { from: () => ({}) }) as object;
  const cronStorage = createStorageFacadeProxy(baseStorage, (fallbackBucket, bucket) =>
    createServerMediaBucketHandlers(fallbackBucket, bucket)
  );

  return {
    from(table: string) {
      return new NeonHttpQueryBuilder(sqlEndpoint, trimmed, table);
    },
    storage: cronStorage,
  } as unknown as SupabaseClient;
}

export async function verifyNeonBearerJwt(token: string): Promise<{ sub: string; email?: string } | null> {
  const jwksUrl =
    process.env.NEON_AUTH_JWKS_URL ||
    (process.env.NEON_AUTH_BASE_URL
      ? `${process.env.NEON_AUTH_BASE_URL.replace(/\/+$/, '')}/.well-known/jwks.json`
      : null);
  if (!jwksUrl) return null;
  try {
    const jwks = createRemoteJWKSet(new URL(jwksUrl));
    const { payload } = await jwtVerify(token, jwks);
    if (!payload.sub) return null;
    return {
      sub: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
    };
  } catch {
    return null;
  }
}

function getRuntimeEnv(name: string): string {
  if (typeof process === 'undefined' || !process.env) return '';
  return (process.env[name] || '').trim();
}

export async function resolveCronRequestClient(req: Request): Promise<
  | { ok: true; supabase: SupabaseClient }
  | { ok: false; status: number; error: string }
> {
  const { searchParams } = new URL(req.url);
  const authHeader = req.headers.get('authorization');
  const secret = searchParams.get('secret');
  const cronSecret = getRuntimeEnv('CRON_SECRET');

  const tokenParam = searchParams.get('token');
  let bearerToken: string | null = null;
  if (authHeader?.startsWith('Bearer ')) {
    bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();
  } else if (tokenParam) {
    bearerToken = tokenParam.trim();
  }

  const hasCronAuthorization = Boolean(
    cronSecret && (authHeader === `Bearer ${cronSecret}` || secret === cronSecret)
  );

  if (bearerToken && cronSecret && bearerToken === cronSecret) {
    bearerToken = null;
  }

  if (cronSecret && !hasCronAuthorization) {
    let userId: string | null = null;
    let userEmail: string | undefined;
    let supabase: SupabaseClient;

    if (bearerToken) {
      const claims = await verifyNeonBearerJwt(bearerToken);
      if (!claims) {
        return { ok: false, status: 401, error: 'Unauthorized cron request.' };
      }
      userId = claims.sub;
      userEmail = claims.email;
      supabase = withNeonDataApi(
        createDirectClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
          { global: { headers: { Authorization: `Bearer ${bearerToken}` } } }
        ),
        bearerToken,
        (fallbackBucket, bucket) => createServerMediaBucketHandlers(fallbackBucket, bucket)
      );
    } else {
      supabase = await createServerClient();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser();
      if (authError || !user) {
        return { ok: false, status: 401, error: 'Unauthorized cron request.' };
      }
      userId = user.id;
      userEmail = user.email;
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('role, roles')
      .eq('id', userId)
      .maybeSingle();
    const roles = Array.isArray(profile?.roles) ? profile.roles : [];
    const isOwner = userEmail?.toLowerCase() === 'madesanjaya255@gmail.com' || roles.includes('owner');
    const isAdmin = profile?.role === 'master' || roles.includes('admin');

    if (!isOwner && !isAdmin) {
      return { ok: false, status: 403, error: 'Forbidden.' };
    }

    return { ok: true, supabase };
  }

  if (bearerToken) {
    const supabase = withNeonDataApi(
      createDirectClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        { global: { headers: { Authorization: `Bearer ${bearerToken}` } } }
      ),
      bearerToken,
      (fallbackBucket, bucket) => createServerMediaBucketHandlers(fallbackBucket, bucket)
    );
    return { ok: true, supabase };
  }

  const dbUrl = getRuntimeEnv(['DATABASE', 'URL'].join('_')) || getRuntimeEnv(['DATABASE_URL', 'UNPOOLED'].join('_'));
  if (dbUrl) {
    const sqlClient = createNeonSqlCronClient(dbUrl);
    if (sqlClient) {
      return { ok: true, supabase: sqlClient };
    }
  }

  const supabase = await createServerClient();
  return { ok: true, supabase };
}
