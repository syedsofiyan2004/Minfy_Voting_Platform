import http from 'node:http';
import type { AddressInfo } from 'node:net';

type AttrValue =
  | { S: string }
  | { N: string }
  | { BOOL: boolean }
  | { NULL: boolean }
  | { L: AttrValue[] }
  | { M: Record<string, AttrValue> };

type DynamoItem = Record<string, AttrValue>;

function attrToComparable(v: AttrValue | undefined): string | number | boolean | undefined {
  if (!v) return undefined;
  if ('S' in v) return v.S;
  if ('N' in v) return Number(v.N);
  if ('BOOL' in v) return v.BOOL;
  return undefined;
}

function makeKey(item: DynamoItem): string {
  const pk = item.PK && 'S' in item.PK ? item.PK.S : '';
  const sk = item.SK && 'S' in item.SK ? item.SK.S : '';
  return `${pk}\u0000${sk}`;
}

function resolveName(token: string, names?: Record<string, string>): string {
  return names?.[token] ?? token;
}

function evaluateCondition(
  expr: string | undefined,
  item: DynamoItem | undefined,
  names?: Record<string, string>,
  values?: Record<string, AttrValue>
): boolean {
  if (!expr || !expr.trim()) return true;
  const trimmed = expr.trim();

  // Strip redundant outer parentheses if they wrap the whole expression
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < trimmed.length; i++) {
      if (trimmed[i] === '(') depth++;
      else if (trimmed[i] === ')') depth--;
      if (depth === 0 && i < trimmed.length - 1) {
        wrapsAll = false;
        break;
      }
    }
    if (wrapsAll) {
      return evaluateCondition(trimmed.slice(1, -1), item, names, values);
    }
  }

  // Split top-level OR
  const orParts = splitTopLevel(trimmed, 'OR');
  if (orParts.length > 1) {
    return orParts.some((p) => evaluateCondition(p, item, names, values));
  }

  // Split top-level AND
  const andParts = splitTopLevel(trimmed, 'AND');
  if (andParts.length > 1) {
    return andParts.every((p) => evaluateCondition(p, item, names, values));
  }

  const attrNotExists = trimmed.match(/^attribute_not_exists\(\s*([^)]+)\s*\)$/);
  if (attrNotExists) {
    const attr = resolveName(attrNotExists[1]!.trim(), names);
    return !item || item[attr] === undefined;
  }

  const attrExists = trimmed.match(/^attribute_exists\(\s*([^)]+)\s*\)$/);
  if (attrExists) {
    const attr = resolveName(attrExists[1]!.trim(), names);
    return Boolean(item && item[attr] !== undefined);
  }

  const cmp = trimmed.match(/^([^\s<>=]+)\s*(>=|<=|=|<|>)\s*([^\s<>=]+)$/);
  if (cmp) {
    const leftName = resolveName(cmp[1]!.trim(), names);
    const op = cmp[2]!;
    const rightToken = cmp[3]!.trim();
    const leftVal = attrToComparable(item?.[leftName]);
    const rightVal = attrToComparable(values?.[rightToken]);
    if (leftVal === undefined || rightVal === undefined) return false;
    switch (op) {
      case '=':
        return leftVal === rightVal;
      case '>=':
        return leftVal >= rightVal;
      case '<=':
        return leftVal <= rightVal;
      case '>':
        return leftVal > rightVal;
      case '<':
        return leftVal < rightVal;
      default:
        return false;
    }
  }

  throw new Error(`Unsupported ConditionExpression in local DynamoDB test server: ${trimmed}`);
}

function splitTopLevel(expr: string, keyword: 'AND' | 'OR'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const kw = ` ${keyword} `;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && expr.slice(i, i + kw.length) === kw) {
      parts.push(expr.slice(start, i).trim());
      i += kw.length - 1;
      start = i + 1;
    }
  }
  parts.push(expr.slice(start).trim());
  return parts;
}

function applyUpdateExpression(
  item: DynamoItem,
  updateExpr: string,
  names?: Record<string, string>,
  values?: Record<string, AttrValue>
): DynamoItem {
  const next: DynamoItem = structuredClone(item);
  // Extract SET and ADD clauses
  const clauses: Array<{ kind: 'SET' | 'ADD'; body: string }> = [];
  const regex = /\b(SET|ADD)\b/g;
  const matches: Array<{ kind: 'SET' | 'ADD'; idx: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(updateExpr)) !== null) {
    matches.push({ kind: m[1] as 'SET' | 'ADD', idx: m.index, end: m.index + m[0].length });
  }
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i]!;
    const nextIdx = matches[i + 1]?.idx ?? updateExpr.length;
    clauses.push({ kind: cur.kind, body: updateExpr.slice(cur.end, nextIdx).trim() });
  }

  for (const clause of clauses) {
    if (clause.kind === 'ADD') {
      for (const part of splitCommasTopLevel(clause.body)) {
        const [rawAttr, rawVal] = part.trim().split(/\s+/);
        const attr = resolveName(rawAttr!, names);
        const inc = values?.[rawVal!];
        const curNum = next[attr] && 'N' in next[attr] ? Number(next[attr].N) : 0;
        const incNum = inc && 'N' in inc ? Number(inc.N) : 0;
        next[attr] = { N: String(curNum + incNum) };
      }
    } else if (clause.kind === 'SET') {
      for (const assignment of splitCommasTopLevel(clause.body)) {
        const eqIdx = assignment.indexOf('=');
        const attr = resolveName(assignment.slice(0, eqIdx).trim(), names);
        const rhs = assignment.slice(eqIdx + 1).trim();

        const ifNotExistsPlus = rhs.match(
          /^if_not_exists\(\s*([^,]+)\s*,\s*([^)]+)\s*\)\s*\+\s*(.+)$/
        );
        if (ifNotExistsPlus) {
          const targetAttr = resolveName(ifNotExistsPlus[1]!.trim(), names);
          const fallbackVal = values?.[ifNotExistsPlus[2]!.trim()];
          const addVal = values?.[ifNotExistsPlus[3]!.trim()];
          const base =
            next[targetAttr] && 'N' in next[targetAttr]
              ? Number(next[targetAttr].N)
              : fallbackVal && 'N' in fallbackVal
                ? Number(fallbackVal.N)
                : 0;
          const delta = addVal && 'N' in addVal ? Number(addVal.N) : 0;
          next[attr] = { N: String(base + delta) };
        } else {
          const val = values?.[rhs];
          if (val !== undefined) {
            next[attr] = structuredClone(val);
          }
        }
      }
    }
  }

  return next;
}

function splitCommasTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') depth--;
    else if (s[i] === ',' && depth === 0) {
      out.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = s.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * In-process DynamoDB-compatible HTTP wire-protocol server for testing the real
 * AWS SDK v3 DynamoDBClient / DynamoDBDocumentClient and DynamoDbRepository
 * (including atomic TransactWriteItems, ConditionExpressions, GSI1, and pagination).
 */
export class DynamoDbLocalServer {
  private readonly tables = new Map<string, Map<string, DynamoItem>>();
  private server?: http.Server;
  public endpoint = '';

  private getTable(name: string): Map<string, DynamoItem> {
    let tbl = this.tables.get(name);
    if (!tbl) {
      tbl = new Map();
      this.tables.set(name, tbl);
    }
    return tbl;
  }

  async start(): Promise<string> {
    this.server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) {
        chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const target = String(req.headers['x-amz-target'] ?? '');
      const action = target.split('.').pop() ?? '';

      try {
        const input = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
        const output = this.handleAction(action, input);
        res.writeHead(200, { 'Content-Type': 'application/x-amz-json-1.0' });
        res.end(JSON.stringify(output));
      } catch (err) {
        const ddbErr = err as { type?: string; message?: string; reasons?: Array<{ Code: string; Message?: string }> };
        res.writeHead(400, { 'Content-Type': 'application/x-amz-json-1.0' });
        res.end(
          JSON.stringify({
            __type: `com.amazonaws.dynamodb.v20120810#${ddbErr.type ?? 'ValidationException'}`,
            message: ddbErr.message ?? 'DynamoDB error',
            ...(ddbErr.reasons ? { CancellationReasons: ddbErr.reasons } : {}),
          })
        );
      }
    });

    await new Promise<void>((resolve) => {
      this.server!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = this.server.address() as AddressInfo;
    this.endpoint = `http://127.0.0.1:${addr.port}`;
    return this.endpoint;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve, reject) => {
      this.server!.close((err) => (err ? reject(err) : resolve()));
    });
    this.server = undefined;
  }

  private handleAction(action: string, input: Record<string, unknown>): Record<string, unknown> {
    switch (action) {
      case 'PutItem': {
        const table = this.getTable(String(input.TableName));
        const item = input.Item as DynamoItem;
        const key = makeKey(item);
        const existing = table.get(key);
        const ok = evaluateCondition(
          input.ConditionExpression as string | undefined,
          existing,
          input.ExpressionAttributeNames as Record<string, string> | undefined,
          input.ExpressionAttributeValues as Record<string, AttrValue> | undefined
        );
        if (!ok) {
          throw { type: 'ConditionalCheckFailedException', message: 'The conditional request failed' };
        }
        table.set(key, structuredClone(item));
        return {};
      }

      case 'GetItem': {
        const table = this.getTable(String(input.TableName));
        const key = makeKey(input.Key as DynamoItem);
        const found = table.get(key);
        return found ? { Item: structuredClone(found) } : {};
      }

      case 'DeleteItem': {
        const table = this.getTable(String(input.TableName));
        const key = makeKey(input.Key as DynamoItem);
        table.delete(key);
        return {};
      }

      case 'UpdateItem': {
        const table = this.getTable(String(input.TableName));
        const keyObj = input.Key as DynamoItem;
        const key = makeKey(keyObj);
        const existing = table.get(key);
        const ok = evaluateCondition(
          input.ConditionExpression as string | undefined,
          existing,
          input.ExpressionAttributeNames as Record<string, string> | undefined,
          input.ExpressionAttributeValues as Record<string, AttrValue> | undefined
        );
        if (!ok) {
          throw { type: 'ConditionalCheckFailedException', message: 'The conditional request failed' };
        }
        const base = existing ?? structuredClone(keyObj);
        const updated = applyUpdateExpression(
          base,
          String(input.UpdateExpression ?? ''),
          input.ExpressionAttributeNames as Record<string, string> | undefined,
          input.ExpressionAttributeValues as Record<string, AttrValue> | undefined
        );
        table.set(key, updated);
        return {};
      }

      case 'BatchWriteItem': {
        const reqItems = input.RequestItems as Record<
          string,
          Array<{ PutRequest?: { Item: DynamoItem }; DeleteRequest?: { Key: DynamoItem } }>
        >;
        for (const [tableName, ops] of Object.entries(reqItems)) {
          const table = this.getTable(tableName);
          for (const op of ops) {
            if (op.PutRequest) {
              table.set(makeKey(op.PutRequest.Item), structuredClone(op.PutRequest.Item));
            } else if (op.DeleteRequest) {
              table.delete(makeKey(op.DeleteRequest.Key));
            }
          }
        }
        return { UnprocessedItems: {} };
      }

      case 'Query': {
        const table = this.getTable(String(input.TableName));
        const indexName = input.IndexName as string | undefined;
        const kce = String(input.KeyConditionExpression ?? '');
        const values = (input.ExpressionAttributeValues ?? {}) as Record<string, AttrValue>;
        const pkAttr = indexName === 'GSI1' ? 'GSI1PK' : 'PK';
        const skAttr = indexName === 'GSI1' ? 'GSI1SK' : 'SK';

        const pkMatch = kce.match(/(?:GSI1PK|PK)\s*=\s*(:\w+)/);
        const pkVal = pkMatch ? attrToComparable(values[pkMatch[1]!]) : undefined;
        const skBegins = kce.match(/begins_with\(\s*(?:GSI1SK|SK)\s*,\s*(:\w+)\s*\)/);
        const skPrefix = skBegins ? String(attrToComparable(values[skBegins[1]!]) ?? '') : undefined;

        let matched = [...table.values()].filter((item) => {
          const itemPk = attrToComparable(item[pkAttr]);
          if (itemPk !== pkVal) return false;
          if (skPrefix !== undefined) {
            const itemSk = String(attrToComparable(item[skAttr]) ?? '');
            if (!itemSk.startsWith(skPrefix)) return false;
          }
          return true;
        });

        const forward = input.ScanIndexForward !== false;
        matched.sort((a, b) => {
          const sa = String(attrToComparable(a[skAttr]) ?? '');
          const sb = String(attrToComparable(b[skAttr]) ?? '');
          return forward ? sa.localeCompare(sb) : sb.localeCompare(sa);
        });

        const startKey = input.ExclusiveStartKey as DynamoItem | undefined;
        if (startKey) {
          const startKeyStr = makeKey(startKey);
          const idx = matched.findIndex((i) => makeKey(i) === startKeyStr);
          if (idx >= 0) {
            matched = matched.slice(idx + 1);
          }
        }

        const limit = typeof input.Limit === 'number' ? input.Limit : undefined;
        let lastEvaluatedKey: DynamoItem | undefined;
        if (limit !== undefined && matched.length > limit) {
          const page = matched.slice(0, limit);
          const last = page[page.length - 1]!;
          lastEvaluatedKey = { PK: last.PK!, SK: last.SK! };
          if (indexName === 'GSI1' && last.GSI1PK && last.GSI1SK) {
            lastEvaluatedKey.GSI1PK = last.GSI1PK;
            lastEvaluatedKey.GSI1SK = last.GSI1SK;
          }
          matched = page;
        }

        return {
          Items: matched.map((i) => structuredClone(i)),
          Count: matched.length,
          ...(lastEvaluatedKey ? { LastEvaluatedKey: lastEvaluatedKey } : {}),
        };
      }

      case 'TransactWriteItems': {
        const items = (input.TransactItems ?? []) as Array<{
          ConditionCheck?: Record<string, unknown>;
          Put?: Record<string, unknown>;
          Update?: Record<string, unknown>;
          Delete?: Record<string, unknown>;
        }>;

        // Phase 1: Validate all conditions atomically against current state
        const reasons: Array<{ Code: string; Message?: string }> = [];
        let anyFailed = false;

        for (const entry of items) {
          const op = entry.ConditionCheck ?? entry.Put ?? entry.Update ?? entry.Delete;
          if (!op) {
            reasons.push({ Code: 'None' });
            continue;
          }
          const table = this.getTable(String(op.TableName));
          const keyObj = (op.Key ?? op.Item) as DynamoItem;
          const existing = table.get(makeKey(keyObj));
          const ok = evaluateCondition(
            op.ConditionExpression as string | undefined,
            existing,
            op.ExpressionAttributeNames as Record<string, string> | undefined,
            op.ExpressionAttributeValues as Record<string, AttrValue> | undefined
          );
          if (!ok) {
            anyFailed = true;
            reasons.push({ Code: 'ConditionalCheckFailed', Message: 'The conditional request failed' });
          } else {
            reasons.push({ Code: 'None' });
          }
        }

        if (anyFailed) {
          throw {
            type: 'TransactionCanceledException',
            message: 'Transaction cancelled, please refer cancellation reasons for specific reasons',
            reasons,
          };
        }

        // Phase 2: Commit all writes atomically
        for (const entry of items) {
          if (entry.Put) {
            const table = this.getTable(String(entry.Put.TableName));
            const item = entry.Put.Item as DynamoItem;
            table.set(makeKey(item), structuredClone(item));
          } else if (entry.Update) {
            const table = this.getTable(String(entry.Update.TableName));
            const keyObj = entry.Update.Key as DynamoItem;
            const key = makeKey(keyObj);
            const base = table.get(key) ?? structuredClone(keyObj);
            const updated = applyUpdateExpression(
              base,
              String(entry.Update.UpdateExpression ?? ''),
              entry.Update.ExpressionAttributeNames as Record<string, string> | undefined,
              entry.Update.ExpressionAttributeValues as Record<string, AttrValue> | undefined
            );
            table.set(key, updated);
          } else if (entry.Delete) {
            const table = this.getTable(String(entry.Delete.TableName));
            table.delete(makeKey(entry.Delete.Key as DynamoItem));
          }
        }

        return {};
      }

      default:
        throw { type: 'UnknownOperationException', message: `Unsupported action: ${action}` };
    }
  }
}
