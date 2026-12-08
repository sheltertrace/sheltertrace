// A minimal in-memory stand-in for the slice of the supabase-js query builder
// that lib/volunteerAuth.ts actually uses (.select/.eq/.is/.gt/.gte/.ilike/
// .order/.limit/.maybeSingle/.insert/.update, and the {count:'exact',head:true}
// shape) — real behavior, not a call-recording mock, so tests exercise actual
// rate-limit counting, lockout thresholds, etc. rather than just "was called".
type Row = Record<string, unknown>;
type Result = { data: unknown; count: number | null; error: { message: string; code?: string } | null };
/** Returns a key for rows covered by a unique index, or null for rows it doesn't cover (a partial index). */
type UniqueKey = (r: Row) => string | null;

function genId(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

const escapeRe = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, (m) => "\\" + m);

// Postgres ILIKE: % and _ are wildcards, a backslash escapes the next character, case-insensitive.
function ilikeMatches(value: string, pattern: string): boolean {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\" && i + 1 < pattern.length) { re += escapeRe(pattern[++i]); continue; }
    re += c === "%" ? ".*" : c === "_" ? "." : escapeRe(c);
  }
  return new RegExp(`^${re}$`, "is").test(value);
}

class FakeQuery implements PromiseLike<Result> {
  private filters: Array<(r: Row) => boolean> = [];
  private countMode = false;
  private headMode = false;
  private orderCol: string | null = null;
  private orderAsc = true;
  private limitN: number | null = null;
  private offset = 0;
  private singleRow = false;
  private op: { kind: "insert"; value: Row } | { kind: "update"; value: Row } | null = null;

  constructor(private rows: Row[], private failure: string | null, private uniques: UniqueKey[] = []) {}

  select(_cols?: string, opts?: { count?: string; head?: boolean }) {
    if (opts?.count) this.countMode = true;
    if (opts?.head) this.headMode = true;
    return this;
  }
  eq(col: string, val: unknown) { this.filters.push((r) => r[col] === val); return this; }
  ilike(col: string, val: unknown) { this.filters.push((r) => typeof r[col] === "string" && ilikeMatches(r[col] as string, String(val))); return this; }
  is(col: string, val: null) { this.filters.push((r) => (r[col] ?? null) === val); return this; }
  gt(col: string, val: string) { this.filters.push((r) => !!r[col] && new Date(r[col] as string) > new Date(val)); return this; }
  gte(col: string, val: string) { this.filters.push((r) => !!r[col] && new Date(r[col] as string) >= new Date(val)); return this; }
  lt(col: string, val: string) { this.filters.push((r) => !!r[col] && new Date(r[col] as string) < new Date(val)); return this; }
  in(col: string, vals: unknown[]) { this.filters.push((r) => vals.includes(r[col])); return this; }
  not(col: string, op: string, val: null) {
    if (op !== "is" || val !== null) throw new Error(`fakeSupabase: not(${col}, ${op}) unsupported`);
    this.filters.push((r) => (r[col] ?? null) !== null);
    return this;
  }
  range(from: number, to: number) { this.offset = from; this.limitN = to - from + 1; return this; }
  single() { this.singleRow = true; return this; }
  order(col: string, opts?: { ascending?: boolean }) { this.orderCol = col; this.orderAsc = opts?.ascending !== false; return this; }
  limit(n: number) { this.limitN = n; return this; }
  maybeSingle() { this.singleRow = true; return this; }
  insert(value: Row) { this.op = { kind: "insert", value }; return this; }
  update(value: Row) { this.op = { kind: "update", value }; return this; }

  private matched(): Row[] {
    return this.rows.filter((r) => this.filters.every((f) => f(r)));
  }

  private run(): Result {
    if (this.failure) return { data: null, count: null, error: { message: this.failure } };
    if (this.op?.kind === "insert") {
      const row: Row = { id: genId(), created_at: new Date().toISOString(), attempts: 0, ...this.op.value };
      for (const key of this.uniques) {
        const k = key(row);
        if (k !== null && this.rows.some((r) => key(r) === k)) {
          return { data: null, count: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } };
        }
      }
      this.rows.push(row);
      return { data: row, count: null, error: null };
    }
    if (this.op?.kind === "update") {
      const targets = this.matched();
      targets.forEach((r) => Object.assign(r, (this.op as { value: Row }).value));
      return { data: targets, count: null, error: null };
    }
    let result = this.matched();
    const count = result.length;
    if (this.orderCol) {
      const col = this.orderCol;
      result = [...result].sort((a, b) => {
        const av = String(a[col]), bv = String(b[col]);
        const cmp = av < bv ? -1 : av > bv ? 1 : 0;
        return this.orderAsc ? cmp : -cmp;
      });
    }
    if (this.limitN != null) result = result.slice(this.offset, this.offset + this.limitN);
    if (this.headMode) return { data: null, count, error: null };
    if (this.singleRow) return { data: result[0] ?? null, count: null, error: null };
    return { data: result, count: this.countMode ? count : null, error: null };
  }

  then<TResult1 = Result, TResult2 = never>(
    onfulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.run()).then(onfulfilled);
  }
}

export class FakeSupabase {
  tables = new Map<string, Row[]>();
  /** Tables whose every query returns this error, as a real permission or network failure would. */
  failing = new Map<string, string>();
  /** Unique indexes enforced on insert, per table (code 23505 on conflict, as Postgres reports it). */
  uniques = new Map<string, UniqueKey[]>();

  seed(table: string, rows: Row[]) {
    this.tables.set(table, rows.map((r) => ({ ...r })));
  }
  rows(table: string): Row[] {
    return this.tables.get(table) || [];
  }
  from(table: string) {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return new FakeQuery(this.tables.get(table)!, this.failing.get(table) ?? null, this.uniques.get(table) ?? []);
  }

  /** Database functions: a test registers what the SQL function does (the real SQL is exercised in PGlite tests). */
  rpcs = new Map<string, (args: Row, db: FakeSupabase) => { data: unknown; error?: { message: string; code?: string } | null }>();
  /** Every rpc call, in order, with its arguments, so tests can check what the app sent. */
  rpcCalls: { fn: string; args: Row }[] = [];
  async rpc(fn: string, args: Row = {}): Promise<Result> {
    this.rpcCalls.push({ fn, args: { ...args } });
    const failure = this.failing.get(`rpc:${fn}`);
    if (failure) return { data: null, count: null, error: { message: failure } };
    const handler = this.rpcs.get(fn);
    if (!handler) return { data: null, count: null, error: { message: `function ${fn} does not exist`, code: "42883" } };
    const r = handler(args, this);
    return { data: r.error ? null : r.data, count: null, error: r.error ?? null };
  }
}
