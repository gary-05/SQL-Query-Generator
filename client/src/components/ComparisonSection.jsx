import React from 'react';

function getCorrectnessLabel(status) {
  switch (status) {
    case 'verified':
      return { text: 'DB Verified', cls: 'eval-badge-good' };
    case 'passed_static':
      return { text: 'Static Pass', cls: 'eval-badge-neutral' };
    case 'failed_execution':
      return { text: 'Failed Execution', cls: 'eval-badge-bad' };
    case 'schema_mismatch':
      return { text: 'Schema Mismatch', cls: 'eval-badge-bad' };
    default:
      return { text: 'Evaluated', cls: 'eval-badge-neutral' };
  }
}

/**
 * Displays side-by-side comparison cards for generated SQL approaches,
 * highlights the recommended approach, and distinguishes measured DB metrics
 * from qualitative AI assessments.
 */
export default function ComparisonSection({
  evaluationSummary,
  queries = [],
  activeViewIndex,
  onSelectQuery,
}) {
  if (!evaluationSummary) return null;

  const matrix = evaluationSummary.comparison_matrix || [];
  const isSequential = evaluationSummary.recommendation_basis === 'sequential_workflow';

  if (isSequential) {
    return (
      <div className="comparison-panel">
        <div className="comparison-header">
          <div>
            <span className="comparison-eyebrow">Sequential Multi-Step Workflow</span>
            <h3 className="comparison-title">Ordered Statements ({queries.length} Steps)</h3>
          </div>
        </div>
        <p className="comparison-reason">{evaluationSummary.recommendation_reason}</p>
        <p className="comparison-disclaimer">{evaluationSummary.measurement_disclaimer}</p>
      </div>
    );
  }

  if (!evaluationSummary.has_comparison || matrix.length === 0) {
    return null;
  }

  return (
    <section className="comparison-panel" aria-label="Comparative Query Evaluation">
      <div className="comparison-header">
        <div>
          <span className="comparison-eyebrow">Comparative Evaluation</span>
          <h3 className="comparison-title">
            {evaluationSummary.recommended_approach_name
              ? `Recommended: ${evaluationSummary.recommended_approach_name}`
              : 'Approach Comparison'}
          </h3>
        </div>

        <div className="comparison-basis-pill">
          {evaluationSummary.recommendation_basis === 'measured_and_qualitative'
            ? 'Measured DB + AI Assessment'
            : 'Qualitative AI Assessment'}
        </div>
      </div>

      <p className="comparison-reason">{evaluationSummary.recommendation_reason}</p>
      <p className="comparison-disclaimer">{evaluationSummary.measurement_disclaimer}</p>

      {/* View Filter Tabs to switch smoothly between all cards or a focused card */}
      {queries.length > 1 && (
        <div className="comparison-switcher" role="tablist" aria-label="Switch SQL approach view">
          <button
            type="button"
            role="tab"
            aria-selected={activeViewIndex === null}
            className={`switch-tab ${activeViewIndex === null ? 'active' : ''}`}
            onClick={() => onSelectQuery(null)}
          >
            Show All ({queries.length})
          </button>
          {queries.map((q, idx) => (
            <button
              key={q.id || idx}
              type="button"
              role="tab"
              aria-selected={activeViewIndex === idx}
              className={`switch-tab ${activeViewIndex === idx ? 'active' : ''}`}
              onClick={() => onSelectQuery(idx)}
            >
              {idx + 1}. {q.approach_name || `Approach ${idx + 1}`}
              {q.evaluation?.overall?.is_recommended ? ' ★' : ''}
            </button>
          ))}
        </div>
      )}

      {/* Side-by-side Comparable Cards */}
      <div className="comparison-grid">
        {matrix.map((item) => {
          const correctness = getCorrectnessLabel(item.correctness_status);
          const isFocused = activeViewIndex === item.index;

          return (
            <div
              key={item.id || item.index}
              className={`compare-card ${item.is_recommended ? 'recommended' : ''} ${
                isFocused ? 'focused' : ''
              }`}
            >
              <div className="compare-card-top">
                <span className="compare-card-index">Approach {item.index + 1}</span>
                {item.is_recommended && <span className="recommended-pill">Recommended</span>}
              </div>

              <h4 className="compare-card-name">{item.approach_name}</h4>

              <div className="compare-metrics-list">
                <div className="compare-metric-row">
                  <span>Correctness</span>
                  <span className={`eval-badge ${correctness.cls}`}>{correctness.text}</span>
                </div>

                <div className="compare-metric-row">
                  <span>Exec Time (DB)</span>
                  <strong>
                    {typeof item.execution_time_ms === 'number'
                      ? `${item.execution_time_ms} ms`
                      : item.measured_status === 'skipped_unsafe'
                        ? 'Skipped (Write)'
                        : item.measured_status === 'failed'
                          ? 'Failed'
                          : 'Not measured'}
                  </strong>
                </div>

                <div className="compare-metric-row">
                  <span>Plan Cost (DB)</span>
                  <strong>{typeof item.total_cost === 'number' ? item.total_cost : '—'}</strong>
                </div>

                <div className="compare-metric-row">
                  <span>Readability (AI)</span>
                  <strong>{item.readability_score}/10</strong>
                </div>

                <div className="compare-metric-row">
                  <span>Overall Score</span>
                  <strong className="score-highlight">{item.comparative_score}/10</strong>
                </div>
              </div>

              {Array.isArray(item.scan_types) && item.scan_types.length > 0 && (
                <div className="compare-scans">
                  {item.scan_types.slice(0, 3).map((node) => (
                    <span key={node} className="scan-chip">
                      {node}
                    </span>
                  ))}
                </div>
              )}

              <button
                type="button"
                className="btn-inspect-sql"
                onClick={() => onSelectQuery(isFocused ? null : item.index)}
              >
                {isFocused ? 'Show All Solutions' : 'Inspect SQL & Details'}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
