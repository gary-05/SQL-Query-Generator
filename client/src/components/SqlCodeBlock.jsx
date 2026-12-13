import React from 'react';

const SQL_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS',
  'ON', 'AS', 'GROUP', 'BY', 'HAVING', 'ORDER', 'ASC', 'DESC', 'LIMIT', 'OFFSET',
  'WITH', 'DISTINCT', 'UNION', 'ALL', 'INTERSECT', 'EXCEPT', 'INTO', 'INSERT', 'VALUES',
  'UPDATE', 'SET', 'DELETE', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'TABLE', 'AND', 'OR',
  'NOT', 'IN', 'IS', 'NULL', 'EXISTS', 'BETWEEN', 'LIKE', 'ILIKE', 'CASE', 'WHEN',
  'THEN', 'ELSE', 'END', 'OVER', 'PARTITION', 'ROWS', 'RANGE', 'FETCH', 'FIRST', 'NEXT',
  'ONLY', 'RETURNING', 'NULLS', 'LAST',
]);

const SQL_FUNCTIONS = new Set([
  'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'RANK', 'DENSE_RANK', 'ROW_NUMBER', 'NTILE',
  'LAG', 'LEAD', 'COALESCE', 'NULLIF', 'ROUND', 'CAST', 'LOWER', 'UPPER', 'TRIM',
]);

const TOKEN_REGEX =
  /(--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

function highlightSql(sql) {
  if (!sql) return null;
  const parts = [];
  let lastIndex = 0;
  let match;

  TOKEN_REGEX.lastIndex = 0;
  while ((match = TOKEN_REGEX.exec(sql)) !== null) {
    if (match.index > lastIndex) {
      parts.push(sql.slice(lastIndex, match.index));
    }

    const token = match[0];
    const upper = token.toUpperCase();

    if (token.startsWith('--') || token.startsWith('/*')) {
      parts.push(
        <span key={match.index} className="sql-tok-comment">
          {token}
        </span>
      );
    } else if (token.startsWith("'") || token.startsWith('"')) {
      parts.push(
        <span key={match.index} className="sql-tok-string">
          {token}
        </span>
      );
    } else if (/^\d/.test(token)) {
      parts.push(
        <span key={match.index} className="sql-tok-number">
          {token}
        </span>
      );
    } else if (SQL_KEYWORDS.has(upper)) {
      parts.push(
        <span key={match.index} className="sql-tok-keyword">
          {token}
        </span>
      );
    } else if (SQL_FUNCTIONS.has(upper)) {
      parts.push(
        <span key={match.index} className="sql-tok-func">
          {token}
        </span>
      );
    } else {
      parts.push(token);
    }

    lastIndex = TOKEN_REGEX.lastIndex;
  }

  if (lastIndex < sql.length) {
    parts.push(sql.slice(lastIndex));
  }

  return parts;
}

/**
 * Syntax-highlighted PostgreSQL code block with copy-to-clipboard support.
 */
export default function SqlCodeBlock({ sql, isCopied, onCopy }) {
  return (
    <div className="sql-block">
      <pre className="sql-code">
        <code>{highlightSql(sql)}</code>
      </pre>
      <button type="button" className="btn-copy" onClick={onCopy}>
        {isCopied ? 'Copied!' : 'Copy'}
      </button>
    </div>
  );
}
