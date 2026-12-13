import React from 'react';
import SqlCodeBlock from './SqlCodeBlock';

/**
 * Renders an individual SQL solution card with syntax-highlighted SQL,
 * approach trade-offs, measured DB metrics vs AI evaluation, impact, and execution.
 */
export default function QuerySolutionCard({
  query,
  index,
  totalCount,
  isSequential,
  isExpanded,
  onToggleExpand,
  isCopied,
  onCopySql,
  executionResult,
  onExecute,
  getRiskBadgeClass,
}) {
  const q = query;
  const evalData = q.evaluation;
  const measured = evalData?.measured_metrics;
  const isRecommended = evalData?.overall?.is_recommended;

  return (
    <article className={`query-card ${isRecommended ? 'query-card-recommended' : ''}`}>
      {/* CARD HEADER */}
      <div className="query-card-header">
        <div className="query-header-left">
          <div className="query-badges-row">
            <span className="query-card-index-label">
              {isSequential
                ? `Step ${q.step_order || index + 1} of ${totalCount}`
                : `Solution ${index + 1} of ${totalCount}`}
            </span>
            {isRecommended && <span className="recommended-pill">Recommended</span>}
            {evalData?.overall?.comparative_score > 0 && !isSequential && (
              <span className="score-pill">Score: {evalData.overall.comparative_score}/10</span>
            )}
          </div>
          <h3 className="query-card-title">
            {q.approach_name || `Query ${index + 1}`}
          </h3>
        </div>

        <span className={getRiskBadgeClass(q.risk_level)}>
          {q.risk_level} Risk
        </span>
      </div>

      {/* MEASURED METRICS STRIP (ONLY REAL DB TELEMETRY OR EXPLICIT STATUS) */}
      {measured && (
        <div className="measured-strip">
          {measured.status === 'measured' ? (
            <>
              <span className="measured-chip measured-ok">
                ⏱ Execution Time: <strong>{measured.execution_time_ms} ms</strong> (EXPLAIN ANALYZE)
              </span>
              <span className="measured-chip">
                Planning: <strong>{measured.planning_time_ms} ms</strong>
              </span>
              <span className="measured-chip">
                Plan Cost: <strong>{measured.total_cost}</strong>
              </span>
              <span className="measured-chip">
                Actual Rows: <strong>{measured.actual_rows}</strong>
              </span>
            </>
          ) : measured.status === 'failed' ? (
            <span className="measured-chip measured-fail">
              ⚠️ DB Plan Failed: {measured.error}
            </span>
          ) : measured.status === 'skipped_unsafe' ? (
            <span className="measured-chip measured-skip">
              🛡️ Auto-Execution Skipped (Non-read-only SQL)
            </span>
          ) : measured.status === 'skipped_sequential' ? (
            <span className="measured-chip measured-skip">
              🔗 Sequential Step (Not benchmarked standalone)
            </span>
          ) : (
            <span className="measured-chip measured-skip">
              ℹ️ Live EXPLAIN ANALYZE unavailable (qualitative assessment only)
            </span>
          )}
        </div>
      )}

      {/* SQL CODE BLOCK WITH SYNTAX HIGHLIGHTING & COPY */}
      <SqlCodeBlock
        sql={q.sql}
        isCopied={isCopied}
        onCopy={() => onCopySql(q.sql, index)}
      />

      {/* EXPLANATION & EVALUATION ACCORDION */}
      <button
        type="button"
        className="exp-toggle"
        onClick={() => onToggleExpand(index)}
      >
        <span>Explanation, Trade-offs & Evaluation Breakdown</span>
        <span>{isExpanded ? '▲' : '▼'}</span>
      </button>

      {isExpanded && q.explanation && (
        <div className="exp-content">
          <div className="exp-summary">{q.explanation.summary}</div>

          {q.explanation.why_useful && (
            <div className="why-useful-box">
              <strong>Why This Approach Is Useful:</strong> {q.explanation.why_useful}
            </div>
          )}

          {/* ADVANTAGES & DISADVANTAGES */}
          {((q.explanation.advantages && q.explanation.advantages.length > 0) ||
            (q.explanation.disadvantages && q.explanation.disadvantages.length > 0)) && (
            <div className="pros-cons-grid">
              <div className="pros-card">
                <span className="pros-title">Advantages</span>
                <ul>
                  {(q.explanation.advantages || []).map((adv, aIdx) => (
                    <li key={aIdx}>{adv}</li>
                  ))}
                </ul>
              </div>
              <div className="cons-card">
                <span className="cons-title">Disadvantages</span>
                <ul>
                  {(q.explanation.disadvantages || []).map((dis, dIdx) => (
                    <li key={dIdx}>{dis}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {/* EVALUATION DIMENSIONS */}
          {evalData && (
            <div className="eval-breakdown-box">
              <div className="eval-breakdown-header">
                <span className="clauses-title">Comparative Evaluation Breakdown</span>
                <span className="eval-source-note">
                  {measured?.status === 'measured'
                    ? 'Combines live PostgreSQL EXPLAIN ANALYZE + AI review'
                    : 'Static checks + qualitative AI assessment'}
                </span>
              </div>

              <div className="eval-dimensions-grid">
                <div className="eval-dim-item">
                  <strong>A. Correctness ({evalData.correctness?.status})</strong>
                  <p>{evalData.correctness?.notes}</p>
                </div>

                <div className="eval-dim-item">
                  <strong>B. Execution Performance (Measured DB)</strong>
                  <p>
                    {measured?.status === 'measured'
                      ? `${measured.execution_time_ms} ms execution, ${measured.planning_time_ms} ms planning. ${measured.plan_summary}`
                      : measured?.plan_summary || 'Not measured.'}
                  </p>
                </div>

                <div className="eval-dim-item">
                  <strong>C. Efficiency & Plan Observations</strong>
                  <p>{q.explanation.performance_considerations || evalData.efficiency?.ai_estimated_notes}</p>
                  {evalData.efficiency?.plan_observations?.length > 0 && (
                    <ul className="plan-obs-list">
                      {evalData.efficiency.plan_observations.map((obs, oIdx) => (
                        <li key={oIdx}>{obs}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="eval-dim-item">
                  <strong>D. Readability & Maintainability ({evalData.readability?.score}/10 AI)</strong>
                  <p>{evalData.readability?.notes}</p>
                </div>
              </div>
            </div>
          )}

          {/* CLAUSES BREAKDOWN */}
          {q.explanation.clauses && q.explanation.clauses.length > 0 && (
            <div className="clauses-container">
              <span className="clauses-title">Clauses Used</span>
              {q.explanation.clauses.map((c, cIdx) => (
                <div key={cIdx} className="clause-card">
                  <span className="clause-badge">{c.clause}</span>
                  <span className="clause-desc">{c.description}</span>
                </div>
              ))}
            </div>
          )}

          {/* JOINS, FILTERS, AGGREGATIONS */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', borderTop: '1px solid var(--border)', paddingTop: '16px' }}>
            <div className="detail-row">
              <span className="detail-icon">🔗</span>
              <div><strong>Joins:</strong> {q.explanation.joins}</div>
            </div>
            <div className="detail-row">
              <span className="detail-icon">🔍</span>
              <div><strong>Filters:</strong> {q.explanation.filters}</div>
            </div>
            <div className="detail-row">
              <span className="detail-icon">📊</span>
              <div><strong>Aggregations:</strong> {q.explanation.aggregations}</div>
            </div>
          </div>

          {/* TABLES & ATTRIBUTES */}
          {q.explanation.tables_and_attributes && q.explanation.tables_and_attributes.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '16px' }}>
              <span className="clauses-title" style={{ display: 'block', marginBottom: '10px' }}>
                Tables & Attributes
              </span>
              <div className="tags-container">
                {q.explanation.tables_and_attributes.map((ta, taIdx) => (
                  <div key={taIdx} className="table-badge-group">
                    <span className="table-name-badge">{ta.table}</span>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                      {ta.attributes && ta.attributes.map((attr, aIdx) => (
                        <span key={aIdx} className="attribute-tag">{attr}</span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* EFFICIENCY LABEL */}
          {q.explanation.efficiency && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '16px', fontSize: '13px' }}>
              <span className={`efficiency-label ${
                q.explanation.efficiency.toLowerCase().includes('optimal') ? 'eff-optimal' :
                q.explanation.efficiency.toLowerCase().includes('inefficient') ? 'eff-inefficient' : 'eff-acceptable'
              }`}>
                {q.explanation.efficiency.split(' ')[0]}
              </span>
              <span style={{ color: 'var(--text)' }}>
                {q.explanation.efficiency.substring(q.explanation.efficiency.indexOf(' ') + 1) || q.explanation.efficiency}
              </span>
            </div>
          )}
        </div>
      )}

      {/* IMPACT SECTION */}
      {q.impact && (
        <div className="impact-section">
          <div className="impact-row">
            <span>📄</span>
            <div><strong>Estimated Rows (AI):</strong> {q.impact.estimated_rows}</div>
          </div>

          {q.impact.affected_rows && q.impact.affected_rows !== 'N/A' && (
            <div className="impact-row">
              <span>⚙️</span>
              <div><strong>Affected Rows:</strong> {q.impact.affected_rows}</div>
            </div>
          )}

          {q.impact.warnings && q.impact.warnings !== 'None' && (
            <div className="yellow-warning-box">
              <span>⚠️</span>
              <div><strong>Warning:</strong> {q.impact.warnings}</div>
            </div>
          )}
        </div>
      )}

      {/* EXECUTE BUTTON & VIEWPORT */}
      <div className="execute-area">
        <button
          type="button"
          className="btn-execute"
          onClick={() => onExecute(q.sql, index)}
          disabled={executionResult?.isLoading}
        >
          {executionResult?.isLoading ? 'Executing SQL...' : 'Execute Query'}
        </button>

        {executionResult && !executionResult.isLoading && (
          <div style={{ marginTop: '10px' }}>
            {executionResult.message && (
              <div className="execution-success" style={{ marginBottom: '10px' }}>
                ✅ {executionResult.message}
              </div>
            )}

            {executionResult.error && (
              <div className="execution-error">
                ⚠️ Error: {executionResult.error}
              </div>
            )}

            {executionResult.rows && executionResult.rows.length > 0 && (
              <div className="execution-viewport">
                <table className="results-table">
                  <thead>
                    <tr>
                      {executionResult.fields && executionResult.fields.map((f) => (
                        <th key={f.name}>{f.name}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {executionResult.rows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {executionResult.fields && executionResult.fields.map((f) => (
                          <td key={f.name}>{row[f.name] !== null ? String(row[f.name]) : 'NULL'}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {executionResult.rows && executionResult.rows.length === 0 && !executionResult.error && (
              <div className="info-box">
                ℹ️ Query returned 0 rows successfully.
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
