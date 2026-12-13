/**
 * SQL Safety Validation & Read-Only PostgreSQL Execution Plan Service
 */

const FORBIDDEN_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'TRUNCATE',
  'CREATE',
  'REPLACE',
  'MERGE',
  'GRANT',
  'REVOKE',
  'VACUUM',
  'CLUSTER',
  'REINDEX',
  'COPY',
  'CALL',
  'DO',
  'EXECUTE',
  'PREPARE',
  'DEALLOCATE',
  'LOCK',
  'SET',
  'RESET',
  'DISCARD',
  'LISTEN',
  'NOTIFY',
  'UNLISTEN',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'COMMENT',
  'REFRESH',
];

/**
 * Strips SQL comments and quoted literals so structural keyword checks
 * inspect only executable SQL tokens without leaking or misreading string literals.
 */
export function stripLiteralsAndComments(sql) {
  let out = '';
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Line comment --
    if (ch === '-' && next === '-') {
      while (i < len && sql[i] !== '\n') i++;
      out += ' ';
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }

    // Single-quoted string '...'
    if (ch === "'") {
      i++;
      while (i < len) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
        } else if (sql[i] === "'") {
          i++;
          break;
        } else {
          i++;
        }
      }
      out += " '' ";
      continue;
    }

    // Double-quoted identifier "..."
    if (ch === '"') {
      i++;
      while (i < len) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          i += 2;
        } else if (sql[i] === '"') {
          i++;
          break;
        } else {
          i++;
        }
      }
      out += ' "" ';
      continue;
    }

    // Dollar-quoted string $$...$$ or $tag$...$tag$
    if (ch === '$') {
      const rest = sql.slice(i);
      const tagMatch = rest.match(/^\$[A-Za-z_0-9]*\$/);
      if (tagMatch) {
        const tag = tagMatch[0];
        const endIdx = sql.indexOf(tag, i + tag.length);
        if (endIdx !== -1) {
          i = endIdx + tag.length;
          out += " '' ";
          continue;
        }
      }
    }

    out += ch;
    i++;
  }

  return out;
}

/**
 * Sanitizes database error messages to ensure no credentials or URIs leak.
 */
export function sanitizeDbError(err) {
  const msg = typeof err === 'string' ? err : err?.message || 'Database execution error';
  return msg
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[REDACTED_CONNECTION_URI]')
    .replace(/password\s*=\s*[^\s;]+/gi, 'password=[REDACTED]');
}

/**
 * Validates that a SQL query is strictly a single read-only SELECT / WITH-SELECT statement.
 * @param {string} sql
 * @returns {{ safe: boolean, reason: string, cleanSql: string }}
 */
export function validateReadOnlySql(sql) {
  if (!sql || typeof sql !== 'string' || !sql.trim()) {
    return { safe: false, reason: 'Empty SQL statement.', cleanSql: '' };
  }

  const trimmed = sql.trim();
  const stripped = stripLiteralsAndComments(trimmed).trim();

  if (!stripped) {
    return { safe: false, reason: 'SQL contains no executable statement.', cleanSql: '' };
  }

  // Reject multiple statements (any semicolon followed by non-whitespace)
  const withoutTrailingSemicolon = stripped.replace(/;\s*$/, '');
  if (withoutTrailingSemicolon.includes(';')) {
    return {
      safe: false,
      reason: 'Multiple SQL statements are not allowed during automatic comparative evaluation.',
      cleanSql: '',
    };
  }

  const upper = withoutTrailingSemicolon.toUpperCase().replace(/\s+/g, ' ').trim();

  // Must start with SELECT or WITH (or parenthesized SELECT)
  if (!/^(SELECT\b|WITH\b|\(\s*SELECT\b)/.test(upper)) {
    return {
      safe: false,
      reason: 'Only read-only SELECT (or WITH ... SELECT) statements are allowed for automatic evaluation.',
      cleanSql: '',
    };
  }

  // Reject forbidden keywords anywhere in executable tokens
  for (const kw of FORBIDDEN_KEYWORDS) {
    const regex = new RegExp(`\\b${kw}\\b`, 'i');
    if (regex.test(upper)) {
      return {
        safe: false,
        reason: `Statement contains non-read-only or restricted keyword: ${kw}.`,
        cleanSql: '',
      };
    }
  }

  // Reject SELECT ... INTO (creates a table)
  if (/\bSELECT\b[\s\S]*?\bINTO\b\s+[A-Z_"]/i.test(upper)) {
    return {
      safe: false,
      reason: 'SELECT INTO statements are not allowed during automatic evaluation.',
      cleanSql: '',
    };
  }

  // Strip a single trailing semicolon from the original SQL for EXPLAIN wrapping
  const cleanSql = trimmed.replace(/;\s*$/, '');
  return { safe: true, reason: 'Validated read-only query.', cleanSql };
}

/**
 * Recursively collects plan node types and buffer stats from a PostgreSQL EXPLAIN JSON node.
 */
function inspectPlanTree(node, stats) {
  if (!node || typeof node !== 'object') return;

  if (node['Node Type']) {
    stats.nodeTypes.add(node['Node Type']);
    if (node['Node Type'] === 'Seq Scan') stats.hasSeqScan = true;
    if (node['Node Type'].includes('Index')) stats.hasIndexScan = true;
  }

  if (typeof node['Shared Hit Blocks'] === 'number') {
    stats.sharedHit += node['Shared Hit Blocks'];
  }
  if (typeof node['Shared Read Blocks'] === 'number') {
    stats.sharedRead += node['Shared Read Blocks'];
  }

  if (Array.isArray(node.Plans)) {
    for (const child of node.Plans) {
      inspectPlanTree(child, stats);
    }
  }
}

/**
 * Safely measures actual PostgreSQL execution time and query plan using
 * EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) inside a READ ONLY transaction with timeout.
 *
 * @param {import('pg').Pool} pool
 * @param {string} sql
 * @param {number} timeoutMs
 * @returns {Promise<object>}
 */
export async function runSafeExplainAnalyze(pool, sql, timeoutMs = 3000) {
  const validation = validateReadOnlySql(sql);
  if (!validation.safe) {
    return {
      status: 'skipped_unsafe',
      explain_mode: 'SKIPPED',
      execution_time_ms: null,
      planning_time_ms: null,
      total_cost: null,
      startup_cost: null,
      plan_rows: null,
      actual_rows: null,
      node_types: [],
      has_seq_scan: false,
      has_index_scan: false,
      buffers_shared_hit: null,
      buffers_shared_read: null,
      plan_summary: validation.reason,
      error: null,
    };
  }

  if (!pool) {
    return {
      status: 'unavailable',
      explain_mode: 'UNAVAILABLE',
      execution_time_ms: null,
      planning_time_ms: null,
      total_cost: null,
      startup_cost: null,
      plan_rows: null,
      actual_rows: null,
      node_types: [],
      has_seq_scan: false,
      has_index_scan: false,
      buffers_shared_hit: null,
      buffers_shared_read: null,
      plan_summary: 'No database connection pool available for live EXPLAIN ANALYZE.',
      error: null,
    };
  }

  let client;
  try {
    client = await pool.connect();
  } catch (connErr) {
    return {
      status: 'unavailable',
      explain_mode: 'UNAVAILABLE',
      execution_time_ms: null,
      planning_time_ms: null,
      total_cost: null,
      startup_cost: null,
      plan_rows: null,
      actual_rows: null,
      node_types: [],
      has_seq_scan: false,
      has_index_scan: false,
      buffers_shared_hit: null,
      buffers_shared_read: null,
      plan_summary: 'Live database unavailable for EXPLAIN ANALYZE measurement.',
      error: sanitizeDbError(connErr),
    };
  }

  try {
    await client.query('BEGIN READ ONLY');
    const safeTimeout = Math.max(500, Math.min(Number(timeoutMs) || 3000, 10000));
    await client.query(`SET LOCAL statement_timeout = '${safeTimeout}'`);

    const explainSql = `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${validation.cleanSql}`;
    const res = await client.query(explainSql);
    await client.query('ROLLBACK');

    const jsonPlan = res.rows?.[0]?.['QUERY PLAN']?.[0];
    if (!jsonPlan || !jsonPlan.Plan) {
      return {
        status: 'failed',
        explain_mode: 'FAILED',
        execution_time_ms: null,
        planning_time_ms: null,
        total_cost: null,
        startup_cost: null,
        plan_rows: null,
        actual_rows: null,
        node_types: [],
        has_seq_scan: false,
        has_index_scan: false,
        buffers_shared_hit: null,
        buffers_shared_read: null,
        plan_summary: 'PostgreSQL returned an empty query plan.',
        error: 'Empty EXPLAIN JSON response',
      };
    }

    const rootPlan = jsonPlan.Plan;
    const stats = {
      nodeTypes: new Set(),
      hasSeqScan: false,
      hasIndexScan: false,
      sharedHit: 0,
      sharedRead: 0,
    };
    inspectPlanTree(rootPlan, stats);

    const execTime = typeof jsonPlan['Execution Time'] === 'number'
      ? Number(jsonPlan['Execution Time'].toFixed(3))
      : null;
    const planTime = typeof jsonPlan['Planning Time'] === 'number'
      ? Number(jsonPlan['Planning Time'].toFixed(3))
      : null;
    const totalCost = typeof rootPlan['Total Cost'] === 'number'
      ? Number(rootPlan['Total Cost'].toFixed(2))
      : null;
    const startupCost = typeof rootPlan['Startup Cost'] === 'number'
      ? Number(rootPlan['Startup Cost'].toFixed(2))
      : null;
    const nodeList = Array.from(stats.nodeTypes);

    return {
      status: 'measured',
      explain_mode: 'EXPLAIN ANALYZE',
      execution_time_ms: execTime,
      planning_time_ms: planTime,
      total_cost: totalCost,
      startup_cost: startupCost,
      plan_rows: rootPlan['Plan Rows'] ?? null,
      actual_rows: rootPlan['Actual Rows'] ?? null,
      node_types: nodeList,
      has_seq_scan: stats.hasSeqScan,
      has_index_scan: stats.hasIndexScan,
      buffers_shared_hit: stats.sharedHit,
      buffers_shared_read: stats.sharedRead,
      plan_summary: `Root: ${rootPlan['Node Type']} | Operations: ${nodeList.join(' -> ')} | Total Cost: ${totalCost ?? 'N/A'}`,
      error: null,
    };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback failure on dead connection
    }

    const sanitized = sanitizeDbError(err);
    const isConnectionIssue =
      err.code === 'ECONNREFUSED' ||
      err.code === 'ENOTFOUND' ||
      sanitized.toLowerCase().includes('connect') ||
      sanitized.toLowerCase().includes('connection');

    if (isConnectionIssue) {
      return {
        status: 'unavailable',
        explain_mode: 'UNAVAILABLE',
        execution_time_ms: null,
        planning_time_ms: null,
        total_cost: null,
        startup_cost: null,
        plan_rows: null,
        actual_rows: null,
        node_types: [],
        has_seq_scan: false,
        has_index_scan: false,
        buffers_shared_hit: null,
        buffers_shared_read: null,
        plan_summary: 'Live database unavailable for EXPLAIN ANALYZE.',
        error: sanitized,
      };
    }

    return {
      status: 'failed',
      explain_mode: 'FAILED',
      execution_time_ms: null,
      planning_time_ms: null,
      total_cost: null,
      startup_cost: null,
      plan_rows: null,
      actual_rows: null,
      node_types: [],
      has_seq_scan: false,
      has_index_scan: false,
      buffers_shared_hit: null,
      buffers_shared_read: null,
      plan_summary: `Execution plan failed: ${sanitized}`,
      error: sanitized,
    };
  } finally {
    if (client) {
      client.release();
    }
  }
}
