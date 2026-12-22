import fs from 'node:fs';
import path from 'node:path';
import { getTableColumns, getTableName, type SQL } from 'drizzle-orm';
import { PgDialect, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';

const dialect = new PgDialect();

type Row = Record<string, unknown>;

interface TableStore {
  nextId: number;
  rows: Row[];
}

declare global {
  var _mockDbStore: Map<string, TableStore> | undefined;
  var _mockDbLoadedFromDisk: boolean | undefined;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const MOCK_DB_FILE = path.join(DATA_DIR, 'mock-db.json');
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

function reviveValue(_key: string, val: unknown): unknown {
  if (typeof val === 'string' && ISO_DATE_RE.test(val)) {
    const parsed = new Date(val);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return val;
}

function getStore(): Map<string, TableStore> {
  if (!global._mockDbStore) {
    global._mockDbStore = new Map();
  }
  if (!global._mockDbLoadedFromDisk) {
    global._mockDbLoadedFromDisk = true;
    try {
      if (fs.existsSync(MOCK_DB_FILE)) {
        const raw = fs.readFileSync(MOCK_DB_FILE, 'utf8');
        const parsed = JSON.parse(raw, reviveValue) as Record<string, TableStore>;
        if (parsed && typeof parsed === 'object') {
          for (const [tableName, tableStore] of Object.entries(parsed)) {
            if (
              tableStore &&
              typeof tableStore.nextId === 'number' &&
              Array.isArray(tableStore.rows)
            ) {
              global._mockDbStore.set(tableName, tableStore);
            }
          }
        }
      }
    } catch {
      // Ignore corrupt/missing local mock store and start clean
    }
  }
  return global._mockDbStore;
}

function persistStore(): void {
  try {
    const store = getStore();
    const serializable: Record<string, TableStore> = {};
    for (const [k, v] of store.entries()) {
      serializable[k] = v;
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = `${MOCK_DB_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(serializable), 'utf8');
    fs.renameSync(tmpFile, MOCK_DB_FILE);
  } catch {
    // Ignore persistence write failures in read-only environments
  }
}

function getTableStore(tableName: string): TableStore {
  const store = getStore();
  let tableStore = store.get(tableName);
  if (!tableStore) {
    tableStore = { nextId: 1, rows: [] };
    store.set(tableName, tableStore);
  }
  return tableStore;
}

function getColumnMappings(table: PgTable) {
  const cols = getTableColumns(table) as Record<string, PgColumn>;
  const dbToJs = new Map<string, string>();
  const jsToCol = new Map<string, PgColumn>();
  for (const [jsKey, col] of Object.entries(cols)) {
    dbToJs.set(col.name, jsKey);
    jsToCol.set(jsKey, col);
  }
  return { cols, dbToJs, jsToCol };
}

function buildRowWithDefaults(table: PgTable, input: Row, store: TableStore): Row {
  const { cols } = getColumnMappings(table);
  const row: Row = {};
  for (const [jsKey, col] of Object.entries(cols)) {
    if (input[jsKey] !== undefined) {
      row[jsKey] = input[jsKey];
      continue;
    }
    if (col.primary && col.dataType === 'number') {
      row[jsKey] = store.nextId++;
      continue;
    }
    if (col.hasDefault) {
      if (col.dataType === 'date') {
        row[jsKey] =
          col.default instanceof Date
            ? new Date(col.default.getTime())
            : new Date();
      } else if (typeof col.default === 'function') {
        row[jsKey] = (col.default as () => unknown)();
      } else if (col.default !== undefined) {
        row[jsKey] = col.default;
      } else {
        row[jsKey] = null;
      }
      continue;
    }
    row[jsKey] = null;
  }
  if (typeof row.id === 'number' && row.id >= store.nextId) {
    store.nextId = row.id + 1;
  }
  return row;
}

type Token =
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' }
  | { type: 'param'; index: number }
  | { type: 'string'; value: string }
  | { type: 'number'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string };

function tokenizeSql(sqlStr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < sqlStr.length) {
    const ch = sqlStr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i++;
      continue;
    }
    if (ch === '$') {
      let j = i + 1;
      while (j < sqlStr.length && /\d/.test(sqlStr[j])) j++;
      const idx = Number(sqlStr.slice(i + 1, j)) - 1;
      tokens.push({ type: 'param', index: idx });
      i = j;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      let val = '';
      while (j < sqlStr.length) {
        if (sqlStr[j] === "'" && sqlStr[j + 1] === "'") {
          val += "'";
          j += 2;
        } else if (sqlStr[j] === "'") {
          j++;
          break;
        } else {
          val += sqlStr[j++];
        }
      }
      tokens.push({ type: 'string', value: val });
      i = j;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let ident = '';
      while (j < sqlStr.length && sqlStr[j] !== '"') {
        ident += sqlStr[j++];
      }
      j++; // closing quote
      if (sqlStr[j] === '.' && sqlStr[j + 1] === '"') {
        j += 2;
        let colName = '';
        while (j < sqlStr.length && sqlStr[j] !== '"') {
          colName += sqlStr[j++];
        }
        j++;
        tokens.push({ type: 'ident', value: colName });
      } else {
        tokens.push({ type: 'ident', value: ident });
      }
      i = j;
      continue;
    }
    if (ch === '<' && sqlStr[i + 1] === '>') {
      tokens.push({ type: 'op', value: '<>' });
      i += 2;
      continue;
    }
    if ((ch === '!' || ch === '<' || ch === '>') && sqlStr[i + 1] === '=') {
      tokens.push({ type: 'op', value: sqlStr.slice(i, i + 2) });
      i += 2;
      continue;
    }
    if (ch === '=' || ch === '<' || ch === '>') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (/[-\d]/.test(ch) && (ch !== '-' || /\d/.test(sqlStr[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < sqlStr.length && /[\d.]/.test(sqlStr[j])) j++;
      tokens.push({ type: 'number', value: Number(sqlStr.slice(i, j)) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < sqlStr.length && /[A-Za-z0-9_.]/.test(sqlStr[j])) j++;
      const word = sqlStr.slice(i, j);
      const lastPart = word.includes('.') ? word.split('.').pop()! : word;
      tokens.push({ type: 'ident', value: lastPart });
      i = j;
      continue;
    }
    i++;
  }
  return tokens;
}

function ilikeMatch(value: unknown, pattern: unknown): boolean {
  if (value === null || value === undefined || typeof pattern !== 'string') {
    return false;
  }
  const str = String(value);
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regexStr = '^' + escaped.replace(/%/g, '.*').replace(/_/g, '.') + '$';
  return new RegExp(regexStr, 'is').test(str);
}

function evaluateSqlExpression(
  sqlExpr: SQL,
  row: Row,
  dbToJs: Map<string, string>,
): unknown {
  const { sql, params } = dialect.sqlToQuery(sqlExpr);
  const tokens = tokenizeSql(sql);
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];
  const isKw = (t: Token | undefined, kw: string) =>
    t?.type === 'ident' && t.value.toLowerCase() === kw;

  function parseOr(): unknown {
    let left = parseAnd();
    while (isKw(peek(), 'or')) {
      consume();
      const right = parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  }

  function parseAnd(): unknown {
    let left = parseComparison();
    while (isKw(peek(), 'and')) {
      consume();
      const right = parseComparison();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  }

  function parseComparison(): unknown {
    const left = parsePrimary();
    const next = peek();
    if (!next) return left;

    if (next.type === 'op') {
      consume();
      const right = parsePrimary();
      const toNum = (val: unknown): number => {
        if (val instanceof Date) return val.getTime();
        if (typeof val === 'number') return val;
        if (typeof val === 'string') {
          const trimmed = val.trim();
          if (trimmed && !Number.isNaN(Number(trimmed))) return Number(trimmed);
          if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
            const parsed = Date.parse(trimmed);
            if (!Number.isNaN(parsed)) return parsed;
          }
        }
        return Number(val);
      };
      switch (next.value) {
        case '=':
          return left === right;
        case '<>':
        case '!=':
          return left !== right;
        case '<':
          return toNum(left) < toNum(right);
        case '<=':
          return toNum(left) <= toNum(right);
        case '>':
          return toNum(left) > toNum(right);
        case '>=':
          return toNum(left) >= toNum(right);
      }
    }

    if (isKw(next, 'ilike') || isKw(next, 'like')) {
      consume();
      const right = parsePrimary();
      return ilikeMatch(left, right);
    }

    if (isKw(next, 'in')) {
      consume();
      if (peek()?.type === 'lparen') consume();
      const items: unknown[] = [];
      while (peek() && peek()?.type !== 'rparen') {
        items.push(parsePrimary());
        if (peek()?.type === 'comma') consume();
      }
      if (peek()?.type === 'rparen') consume();
      return items.includes(left);
    }

    if (isKw(next, 'is')) {
      consume();
      let negated = false;
      if (isKw(peek(), 'not')) {
        consume();
        negated = true;
      }
      if (isKw(peek(), 'null')) consume();
      const isNull = left === null || left === undefined;
      return negated ? !isNull : isNull;
    }

    return left;
  }

  function parsePrimary(): unknown {
    const tok = peek();
    if (!tok) return undefined;

    if (tok.type === 'lparen') {
      consume();
      const val = parseOr();
      if (peek()?.type === 'rparen') consume();
      return val;
    }
    if (isKw(tok, 'not')) {
      consume();
      return !parseComparison();
    }
    if (isKw(tok, 'case')) {
      consume();
      const targetVal = !isKw(peek(), 'when') ? parsePrimary() : undefined;
      let resolved: unknown = null;
      let matched = false;
      while (isKw(peek(), 'when')) {
        consume();
        const condOrVal = targetVal !== undefined ? parsePrimary() : parseOr();
        if (isKw(peek(), 'then')) consume();
        const thenVal = parsePrimary();
        const isMatch = targetVal !== undefined ? targetVal === condOrVal : Boolean(condOrVal);
        if (!matched && isMatch) {
          resolved = thenVal;
          matched = true;
        }
      }
      if (isKw(peek(), 'else')) {
        consume();
        const elseVal = parsePrimary();
        if (!matched) resolved = elseVal;
      }
      if (isKw(peek(), 'end')) consume();
      return resolved;
    }
    if (tok.type === 'param') {
      consume();
      return params[tok.index];
    }
    if (tok.type === 'string') {
      consume();
      return tok.value;
    }
    if (tok.type === 'number') {
      consume();
      return tok.value;
    }
    if (tok.type === 'ident') {
      consume();
      const low = tok.value.toLowerCase();
      if (low === 'true') return true;
      if (low === 'false') return false;
      if (low === 'null') return null;
      const jsKey = dbToJs.get(tok.value) ?? tok.value;
      return row[jsKey];
    }
    consume();
    return undefined;
  }

  return parseOr();
}

function compareOrderValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (a instanceof Date || b instanceof Date) {
    const ta = a instanceof Date ? a.getTime() : Date.parse(String(a));
    const tb = b instanceof Date ? b.getTime() : Date.parse(String(b));
    if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

function sortRows(
  rows: Row[],
  orderExprs: SQL[],
  dbToJs: Map<string, string>,
): Row[] {
  if (orderExprs.length === 0) return rows;
  const specs = orderExprs.map((expr) => {
    const { sql } = dialect.sqlToQuery(expr);
    const trimmed = sql.trim();
    if (/\s+desc$/i.test(trimmed)) {
      return { expr, dir: -1, colMatch: trimmed.replace(/\s+desc$/i, '').trim() };
    }
    if (/\s+asc$/i.test(trimmed)) {
      return { expr, dir: 1, colMatch: trimmed.replace(/\s+asc$/i, '').trim() };
    }
    return { expr, dir: 1, colMatch: null };
  });

  return [...rows].sort((rowA, rowB) => {
    for (const spec of specs) {
      let valA: unknown;
      let valB: unknown;
      if (spec.colMatch) {
        const tokens = tokenizeSql(spec.colMatch);
        if (tokens.length === 1 && tokens[0].type === 'ident') {
          const jsKey = dbToJs.get(tokens[0].value) ?? tokens[0].value;
          valA = rowA[jsKey];
          valB = rowB[jsKey];
        } else {
          valA = evaluateSqlExpression(spec.expr, rowA, dbToJs);
          valB = evaluateSqlExpression(spec.expr, rowB, dbToJs);
        }
      } else {
        valA = evaluateSqlExpression(spec.expr, rowA, dbToJs);
        valB = evaluateSqlExpression(spec.expr, rowB, dbToJs);
      }
      const cmp = compareOrderValues(valA, valB) * spec.dir;
      if (cmp !== 0) return cmp;
    }
    return 0;
  });
}

function isCountField(val: unknown): boolean {
  if (!val || typeof val !== 'object') return false;
  try {
    const { sql } = dialect.sqlToQuery(val as SQL);
    return /count\s*\(/i.test(sql);
  } catch {
    return false;
  }
}

function projectFields(
  rows: Row[],
  fields: Record<string, unknown> | undefined,
  groupByCol: PgColumn | null,
  table: PgTable,
): Row[] {
  const { dbToJs } = getColumnMappings(table);

  if (!fields) {
    return rows.map((r) => ({ ...r }));
  }

  const entries = Object.entries(fields);
  const hasCount = entries.some(([, v]) => isCountField(v));

  if (hasCount && groupByCol) {
    const groupJsKey = dbToJs.get(groupByCol.name) ?? groupByCol.name;
    const groups = new Map<unknown, Row[]>();
    for (const row of rows) {
      const key = row[groupJsKey];
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    }
    const out: Row[] = [];
    for (const [groupVal, groupRows] of groups.entries()) {
      const item: Row = {};
      for (const [outKey, expr] of entries) {
        if (isCountField(expr)) {
          item[outKey] = groupRows.length;
        } else if (expr && typeof expr === 'object' && 'name' in expr) {
          const colName = String((expr as PgColumn).name);
          const jsKey = dbToJs.get(colName) ?? colName;
          item[outKey] = groupVal ?? groupRows[0]?.[jsKey];
        }
      }
      out.push(item);
    }
    return out;
  }

  if (hasCount) {
    const item: Row = {};
    for (const [outKey, expr] of entries) {
      if (isCountField(expr)) {
        item[outKey] = rows.length;
      }
    }
    return [item];
  }

  return rows.map((row) => {
    const item: Row = {};
    for (const [outKey, expr] of entries) {
      if (expr && typeof expr === 'object' && 'name' in expr) {
        const colName = String((expr as PgColumn).name);
        const jsKey = dbToJs.get(colName) ?? colName;
        item[outKey] = row[jsKey];
      }
    }
    return item;
  });
}

interface MockRunner {
  select: (fields?: Record<string, unknown>) => unknown;
  insert: (table: PgTable) => unknown;
  update: (table: PgTable) => unknown;
  delete: (table: PgTable) => unknown;
  transaction: <T>(fn: (tx: MockRunner) => Promise<T>) => Promise<T>;
}

function createQueryRunner(): MockRunner {
  const runner: MockRunner = {
    select(fields?: Record<string, unknown>) {
      let targetTable: PgTable | null = null;
      let whereExpr: SQL | null = null;
      let groupCol: PgColumn | null = null;
      let orderExprs: SQL[] = [];
      let limitCount: number | null = null;
      let offsetCount = 0;

      const execute = async (): Promise<Row[]> => {
        if (!targetTable) return [];
        const tableName = getTableName(targetTable);
        const store = getTableStore(tableName);
        const { dbToJs } = getColumnMappings(targetTable);

        let matched = whereExpr
          ? store.rows.filter((r) => Boolean(evaluateSqlExpression(whereExpr!, r, dbToJs)))
          : [...store.rows];

        if (orderExprs.length > 0) {
          matched = sortRows(matched, orderExprs, dbToJs);
        }
        if (offsetCount > 0) {
          matched = matched.slice(offsetCount);
        }
        if (limitCount !== null) {
          matched = matched.slice(0, limitCount);
        }
        return projectFields(matched, fields, groupCol, targetTable);
      };

      const chain = {
        from(table: PgTable) {
          targetTable = table;
          return chain;
        },
        where(expr?: SQL) {
          whereExpr = expr ?? null;
          return chain;
        },
        groupBy(col: PgColumn) {
          groupCol = col;
          return chain;
        },
        orderBy(...exprs: SQL[]) {
          orderExprs = exprs;
          return chain;
        },
        limit(n: number) {
          limitCount = n;
          return chain;
        },
        offset(n: number) {
          offsetCount = n;
          return chain;
        },
        then<TResult1 = Row[], TResult2 = never>(
          onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return execute().then(onfulfilled, onrejected);
        },
      };

      return chain;
    },

    insert(table: PgTable) {
      let valuesList: Row[] = [];
      let conflictTargets: PgColumn[] | null = null;
      let skipOnConflict = false;
      let returningFields: Record<string, unknown> | undefined;

      const execute = async (): Promise<Row[]> => {
        const tableName = getTableName(table);
        const store = getTableStore(tableName);
        const { dbToJs } = getColumnMappings(table);
        const inserted: Row[] = [];

        for (const item of valuesList) {
          const prevNextId = store.nextId;
          const built = buildRowWithDefaults(table, item, store);
          if (skipOnConflict && conflictTargets && conflictTargets.length > 0) {
            const targetKeys = conflictTargets.map((c) => dbToJs.get(c.name) ?? c.name);
            const exists = store.rows.some((existing) =>
              targetKeys.every((k) => existing[k] === built[k]),
            );
            if (exists) {
              store.nextId = prevNextId;
              continue;
            }
          }
          store.rows.push(built);
          inserted.push(built);
        }

        if (inserted.length > 0) persistStore();
        return projectFields(inserted, returningFields, null, table);
      };

      const chain = {
        values(val: Row | Row[]) {
          valuesList = Array.isArray(val) ? val : [val];
          return chain;
        },
        onConflictDoNothing(opts?: { target?: PgColumn | PgColumn[] }) {
          skipOnConflict = true;
          if (opts?.target) {
            conflictTargets = Array.isArray(opts.target) ? opts.target : [opts.target];
          }
          return chain;
        },
        returning(fields?: Record<string, unknown>) {
          returningFields = fields;
          return chain;
        },
        then<TResult1 = Row[], TResult2 = never>(
          onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return execute().then(onfulfilled, onrejected);
        },
      };

      return chain;
    },

    update(table: PgTable) {
      let updates: Row = {};
      let whereExpr: SQL | null = null;
      let returningFields: Record<string, unknown> | undefined;

      const execute = async (): Promise<Row[]> => {
        const tableName = getTableName(table);
        const store = getTableStore(tableName);
        const { dbToJs } = getColumnMappings(table);
        const updatedRows: Row[] = [];

        for (const row of store.rows) {
          const matches = whereExpr
            ? Boolean(evaluateSqlExpression(whereExpr, row, dbToJs))
            : true;
          if (matches) {
            for (const [k, v] of Object.entries(updates)) {
              if (v !== undefined) {
                row[k] = v;
              }
            }
            updatedRows.push(row);
          }
        }

        if (updatedRows.length > 0) persistStore();
        return projectFields(updatedRows, returningFields, null, table);
      };

      const chain = {
        set(val: Row) {
          updates = val;
          return chain;
        },
        where(expr?: SQL) {
          whereExpr = expr ?? null;
          return chain;
        },
        returning(fields?: Record<string, unknown>) {
          returningFields = fields;
          return chain;
        },
        then<TResult1 = Row[], TResult2 = never>(
          onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return execute().then(onfulfilled, onrejected);
        },
      };

      return chain;
    },

    delete(table: PgTable) {
      let whereExpr: SQL | null = null;
      let returningFields: Record<string, unknown> | undefined;

      const execute = async (): Promise<Row[]> => {
        const tableName = getTableName(table);
        const store = getTableStore(tableName);
        const { dbToJs } = getColumnMappings(table);
        const deleted: Row[] = [];
        const kept: Row[] = [];

        for (const row of store.rows) {
          const matches = whereExpr
            ? Boolean(evaluateSqlExpression(whereExpr, row, dbToJs))
            : true;
          if (matches) {
            deleted.push(row);
          } else {
            kept.push(row);
          }
        }
        store.rows = kept;

        if (deleted.length > 0) {
          if (tableName === 'devices') {
            const deletedIds = new Set(
              deleted.map((row) => row.id).filter((id): id is number => typeof id === 'number'),
            );
            if (deletedIds.size > 0) {
              for (const childTable of [
                'router_interfaces',
                'router_traffic_samples',
                'ups_telemetry_samples',
                'probe_results',
                'device_logs',
              ]) {
                const childStore = getStore().get(childTable);
                if (childStore) {
                  childStore.rows = childStore.rows.filter(
                    (r) => typeof r.deviceId !== 'number' || !deletedIds.has(r.deviceId),
                  );
                }
              }
              for (const nullableTable of ['tickets', 'updown_events']) {
                const refStore = getStore().get(nullableTable);
                if (refStore) {
                  for (const refRow of refStore.rows) {
                    if (typeof refRow.deviceId === 'number' && deletedIds.has(refRow.deviceId)) {
                      refRow.deviceId = null;
                    }
                  }
                }
              }
            }
          } else if (tableName === 'tickets') {
            const deletedIds = new Set(
              deleted.map((row) => row.id).filter((id): id is number => typeof id === 'number'),
            );
            if (deletedIds.size > 0) {
              for (const childTable of ['ticket_actions', 'ticket_attachments']) {
                const childStore = getStore().get(childTable);
                if (childStore) {
                  childStore.rows = childStore.rows.filter(
                    (r) => typeof r.ticketId !== 'number' || !deletedIds.has(r.ticketId),
                  );
                }
              }
            }
          }
          persistStore();
        }
        return projectFields(deleted, returningFields, null, table);
      };

      const chain = {
        where(expr?: SQL) {
          whereExpr = expr ?? null;
          return chain;
        },
        returning(fields?: Record<string, unknown>) {
          returningFields = fields;
          return chain;
        },
        then<TResult1 = Row[], TResult2 = never>(
          onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return execute().then(onfulfilled, onrejected);
        },
      };

      return chain;
    },

    async transaction<T>(fn: (tx: MockRunner) => Promise<T>): Promise<T> {
      const snapshot = new Map<string, TableStore>();
      for (const [name, s] of getStore().entries()) {
        snapshot.set(name, {
          nextId: s.nextId,
          rows: s.rows.map((r) => ({ ...r })),
        });
      }
      try {
        const result = await fn(runner);
        persistStore();
        return result;
      } catch (err) {
        global._mockDbStore = snapshot;
        persistStore();
        throw err;
      }
    },
  };

  return runner;
}

export function createMockDb() {
  return createQueryRunner();
}
