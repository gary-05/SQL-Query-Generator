import {
  validateReadOnlySql,
  stripLiteralsAndComments,
  runSafeExplainAnalyze,
} from './sqlSafetyService.js';

/**
 * Parses the formatted schema string from schemaService into a Map of table -> Set(columns).
 * @param {string} schemaText
 * @returns {Map<string, Set<string>>}
 */
export function parseSchemaMap(schemaText) {
  const map = new Map();
  if (!schemaText || typeof schemaText !== 'string') return map;

  let currentTable = null;
  for (const rawLine of schemaText.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('Table:')) {
      currentTable = line.replace('Table:', '').trim().toLowerCase();
      if (currentTable && !map.has(currentTable)) {
        map.set(currentTable, new Set());
      }
    } else if (line.startsWith('- ') && currentTable) {
      const colMatch = line.match(/^-\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
      if (colMatch) {
        map.get(currentTable).add(colMatch[1].toLowerCase());
      }
    }
  }
  return map;
}

/**
 * Extracts CTE names and referenced table identifiers from SQL statically.
 */
function inspectSqlStructure(sql, schemaMap) {
  const stripped = stripLiteralsAndComments(sql);
  const cteNames = new Set();

  // Match CTE definitions: WITH name AS (...) , name2 AS (...)
  const cteRegex = /(?:WITH|,)\s*([a-zA-Z_][a-zA-Z0-9_]*)\s+AS\s*\(/gi;
  let match;
  while ((match = cteRegex.exec(stripped)) !== null) {
    cteNames.add(match[1].toLowerCase());
  }

  // Extract table references after FROM, JOIN, INTO, UPDATE
  const tableRefRegex = /\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)?)/gi;
  const referencedTables = new Set();
  while ((match = tableRefRegex.exec(stripped)) !== null) {
    const rawName = match[1].toLowerCase();
    // Ignore subquery open paren or schema prefix
    const cleanName = rawName.includes('.') ? rawName.split('.').pop() : rawName;
    if (!cteNames.has(cleanName) && cleanName !== 'lateral') {
      referencedTables.add(cleanName);
    }
  }

  const missingTables = [];
  if (schemaMap.size > 0) {
    for (const tbl of referencedTables) {
      if (!schemaMap.has(tbl)) {
        missingTables.push(tbl);
      }
    }
  }

  const upper = stripped.toUpperCase();
  const joinCount = (upper.match(/\bJOIN\b/g) || []).length;
  const hasSubquery = /\(\s*SELECT\b/i.test(stripped);
  const hasCte = /\bWITH\b/i.test(upper);
  const hasWindowFn = /\bOVER\s*\(/i.test(upper);
  const hasLimit = /\bLIMIT\b/i.test(upper);
  const usesSelectStar = /\bSELECT\s+\*/i.test(upper);

  return {
    referencedTables: Array.from(referencedTables),
    missingTables,
    schemaValid: missingTables.length === 0,
    joinCount,
    hasSubquery,
    hasCte,
    hasWindowFn,
    hasLimit,
    usesSelectStar,
  };
}

/**
 * Builds human-readable plan & structural observations without fabricating metrics.
 */
function buildPlanObservations(structure, measured) {
  const obs = [];

  if (measured.status === 'measured') {
    if (measured.has_index_scan) {
      obs.push('Query plan uses index scan(s), reducing row scan overhead.');
    }
    if (measured.has_seq_scan) {
      obs.push('Query plan includes a Sequential Scan (normal on small tables; monitor if table grows).');
    }
    if (measured.node_types.includes('Sort')) {
      obs.push('Includes an explicit Sort operation in the execution plan.');
    }
    if (measured.node_types.includes('WindowAgg')) {
      obs.push('Executes a WindowAgg pass for window function evaluation.');
    }
    if (measured.node_types.includes('Hash Join') || measured.node_types.includes('Nested Loop')) {
      obs.push(`Uses ${measured.node_types.filter((n) => n.includes('Join') || n === 'Nested Loop').join(', ')} for table combination.`);
    }
  }

  if (structure.usesSelectStar) {
    obs.push('Uses SELECT *; specifying explicit columns reduces unnecessary I/O.');
  }
  if (!structure.hasLimit && !structure.hasCte && !/\b(COUNT|AVG|SUM|MIN|MAX)\s*\(/i.test('')) {
    // General note only if helpful
  }
  if (structure.hasSubquery) {
    obs.push('Uses nested subquery structure.');
  }
  if (structure.hasCte) {
    obs.push('Uses Common Table Expression (WITH) for step-by-step readability.');
  }

  return obs;
}

/**
 * Evaluates generated SQL alternatives (safety, schema correctness, live EXPLAIN ANALYZE,
 * efficiency, readability, and comparative recommendation).
 *
 * @param {object} aiResult Normalized result from aiService.generateQuery
 * @param {string} schemaText Formatted schema string
 * @param {import('pg').Pool | null} pool User's database pool
 * @returns {Promise<object>}
 */
export async function evaluateQueryAlternatives(aiResult, schemaText, pool) {
  const schemaMap = parseSchemaMap(schemaText);
  const queries = Array.isArray(aiResult.queries) ? aiResult.queries : [];
  const isSequential = aiResult.request_type === 'sequential_workflow';

  const evaluatedQueries = [];

  // Run sequentially so EXPLAIN ANALYZE measurements on the same pool do not contend with each other
  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    const structure = inspectSqlStructure(q.sql, schemaMap);
    const safety = validateReadOnlySql(q.sql);

    let measured;
    if (isSequential) {
      measured = {
        status: 'skipped_sequential',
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
        plan_summary: 'Sequential workflow step — automatic standalone execution skipped.',
        error: null,
      };
    } else if (!safety.safe) {
      measured = {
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
        plan_summary: safety.reason,
        error: null,
      };
    } else {
      measured = await runSafeExplainAnalyze(pool, q.sql, 3000);
    }

    // Determine correctness dimension
    let correctnessStatus = 'passed_static';
    let correctnessNote = q.ai_assessment?.correctness_notes || 'Matches schema and request intent.';

    if (measured.status === 'failed') {
      correctnessStatus = 'failed_execution';
      correctnessNote = `Failed database validation/execution: ${measured.error}`;
    } else if (!structure.schemaValid) {
      correctnessStatus = 'schema_mismatch';
      correctnessNote = `References table(s) not found in schema: ${structure.missingTables.join(', ')}.`;
    } else if (measured.status === 'measured') {
      correctnessStatus = 'verified';
      correctnessNote = `Verified against PostgreSQL (${measured.actual_rows ?? 0} actual rows in plan). ${q.ai_assessment?.correctness_notes || ''}`.trim();
    }

    const planObservations = buildPlanObservations(structure, measured);
    const readabilityScore = q.ai_assessment?.readability_score ?? 7;

    // Qualitative efficiency score baseline (adjusted below once all candidates' measured timings are known)
    let efficiencyScore = q.ai_assessment?.qualitative_rating ?? 7;
    if (measured.status === 'measured') {
      if (measured.has_index_scan && !measured.has_seq_scan) efficiencyScore = Math.min(10, efficiencyScore + 1);
      if (structure.usesSelectStar) efficiencyScore = Math.max(1, efficiencyScore - 1);
    }

    evaluatedQueries.push({
      ...q,
      evaluation: {
        measured_metrics: measured,
        correctness: {
          status: correctnessStatus,
          schema_valid: structure.schemaValid,
          missing_tables: structure.missingTables,
          read_only_safe: safety.safe,
          notes: correctnessNote,
        },
        efficiency: {
          score: efficiencyScore,
          score_basis: measured.status === 'measured' ? 'measured_plan_and_ai' : 'ai_estimated',
          plan_observations: planObservations,
          ai_estimated_notes: q.explanation?.performance_considerations || q.ai_assessment?.efficiency_notes || '',
        },
        readability: {
          score: readabilityScore,
          basis: 'ai_qualitative',
          notes: q.ai_assessment?.readability_notes || 'Clear SQL formatting.',
        },
        overall: {
          comparative_score: 0,
          rating_label: 'Evaluated',
          is_recommended: false,
          basis: 'qualitative_only',
          summary: q.ai_assessment?.reasoning || '',
        },
      },
    });
  }

  // Comparative scoring & winner selection for alternative_solutions
  let evaluationSummary;

  if (evaluatedQueries.length === 0) {
    evaluationSummary = {
      has_comparison: false,
      recommended_index: null,
      recommended_query_id: null,
      recommended_approach_name: null,
      recommendation_basis: 'none',
      recommendation_reason:
        aiResult.ambiguity_note || 'No valid SQL queries could be generated for this request.',
      measurement_disclaimer:
        'No queries were executed. Check ambiguity/schema notes for details.',
      comparison_matrix: [],
    };
  } else if (isSequential) {
    for (const q of evaluatedQueries) {
      q.evaluation.overall = {
        comparative_score: q.ai_assessment?.qualitative_rating ?? 7,
        rating_label: `Step ${q.step_order ?? ''}`.trim(),
        is_recommended: false,
        basis: 'qualitative_only',
        summary: 'Sequential workflow statement executed in order rather than competing alternatives.',
      };
    }

    evaluationSummary = {
      has_comparison: false,
      recommended_index: null,
      recommended_query_id: null,
      recommended_approach_name: null,
      recommendation_basis: 'sequential_workflow',
      recommendation_reason:
        aiResult.sequential_note ||
        'This request requires multiple sequential SQL statements rather than competing query alternatives.',
      measurement_disclaimer:
        'Sequential workflow statements are not auto-executed for comparative benchmarking.',
      comparison_matrix: [],
    };
  } else {
    // Score eligible (non-failed, schema-valid) candidates
    const measuredCandidates = evaluatedQueries.filter(
      (q) =>
        q.evaluation.measured_metrics.status === 'measured' &&
        q.evaluation.correctness.schema_valid
    );

    const hasMeasuredMetrics = measuredCandidates.length > 0;
    const minExecTime = hasMeasuredMetrics
      ? Math.min(
          ...measuredCandidates.map((q) =>
            Math.max(0.01, q.evaluation.measured_metrics.execution_time_ms ?? 0.01)
          )
        )
      : null;
    const minCost = hasMeasuredMetrics
      ? Math.min(
          ...measuredCandidates.map((q) =>
            Math.max(0.01, q.evaluation.measured_metrics.total_cost ?? 0.01)
          )
        )
      : null;

    let bestIndex = -1;
    let bestScore = -1;

    evaluatedQueries.forEach((q, idx) => {
      const { correctness, measured_metrics: m, efficiency, readability } = q.evaluation;

      if (correctness.status === 'failed_execution' || !correctness.schema_valid) {
        q.evaluation.overall = {
          comparative_score: 0,
          rating_label: 'Failed',
          is_recommended: false,
          basis: 'failed',
          summary: correctness.notes,
        };
        return;
      }

      let score;
      let basis;

      if (m.status === 'measured' && minExecTime !== null && minCost !== null) {
        const timeRatio = minExecTime / Math.max(0.01, m.execution_time_ms ?? minExecTime);
        const costRatio = minCost / Math.max(0.01, m.total_cost ?? minCost);
        const measuredPerfScore = (timeRatio * 0.65 + costRatio * 0.35) * 10;

        // Weighted score: 55% measured DB perf, 25% efficiency/plan, 20% AI readability
        score = Number(
          (measuredPerfScore * 0.55 + efficiency.score * 0.25 + readability.score * 0.2).toFixed(1)
        );
        basis = 'measured_and_qualitative';
      } else {
        const aiQual = q.ai_assessment?.qualitative_rating ?? 7;
        score = Number((aiQual * 0.6 + efficiency.score * 0.2 + readability.score * 0.2).toFixed(1));
        basis = 'qualitative_only';
      }

      const ratingLabel =
        score >= 8.5 ? 'Strong' : score >= 7.0 ? 'Good' : score >= 5.0 ? 'Fair' : 'Weak';

      q.evaluation.overall = {
        comparative_score: score,
        rating_label: ratingLabel,
        is_recommended: false,
        basis,
        summary: q.ai_assessment?.reasoning || '',
      };

      if (score > bestScore) {
        bestScore = score;
        bestIndex = idx;
      }
    });

    if (bestIndex !== -1) {
      evaluatedQueries[bestIndex].evaluation.overall.is_recommended = true;
    }

    const winner = bestIndex !== -1 ? evaluatedQueries[bestIndex] : null;
    const winnerMeasured = winner?.evaluation.measured_metrics;

    let recommendationReason;
    if (!winner) {
      recommendationReason =
        'All generated candidate queries failed validation or execution against the connected database.';
    } else if (winnerMeasured?.status === 'measured') {
      recommendationReason = `${winner.approach_name} achieved a comparative score of ${winner.evaluation.overall.comparative_score}/10 with a measured PostgreSQL execution time of ${winnerMeasured.execution_time_ms} ms and planner total cost of ${winnerMeasured.total_cost}. ${winner.ai_assessment?.reasoning || ''}`.trim();
    } else {
      recommendationReason = `${winner.approach_name} ranked highest (${winner.evaluation.overall.comparative_score}/10) based on static schema validation and qualitative AI assessment (live EXPLAIN ANALYZE was ${winnerMeasured?.status === 'skipped_unsafe' ? 'skipped for write safety' : 'unavailable'}). ${winner.ai_assessment?.reasoning || ''}`.trim();
    }

    const comparisonMatrix = evaluatedQueries.map((q, idx) => ({
      index: idx,
      id: q.id,
      approach_name: q.approach_name,
      risk_level: q.risk_level,
      correctness_status: q.evaluation.correctness.status,
      execution_time_ms: q.evaluation.measured_metrics.execution_time_ms,
      planning_time_ms: q.evaluation.measured_metrics.planning_time_ms,
      total_cost: q.evaluation.measured_metrics.total_cost,
      scan_types: q.evaluation.measured_metrics.node_types,
      measured_status: q.evaluation.measured_metrics.status,
      readability_score: q.evaluation.readability.score,
      efficiency_score: q.evaluation.efficiency.score,
      comparative_score: q.evaluation.overall.comparative_score,
      score_basis: q.evaluation.overall.basis,
      is_recommended: q.evaluation.overall.is_recommended,
    }));

    evaluationSummary = {
      has_comparison: evaluatedQueries.length > 0,
      recommended_index: bestIndex !== -1 ? bestIndex : null,
      recommended_query_id: winner ? winner.id : null,
      recommended_approach_name: winner ? winner.approach_name : null,
      recommendation_basis: hasMeasuredMetrics ? 'measured_and_qualitative' : 'qualitative_only',
      recommendation_reason: recommendationReason,
      measurement_disclaimer: hasMeasuredMetrics
        ? 'Execution time, planning time, planner cost, and scan nodes are measured directly by PostgreSQL EXPLAIN (ANALYZE, BUFFERS) inside a READ ONLY transaction. Readability and qualitative notes are AI-generated assessments.'
        : 'Live EXPLAIN ANALYZE metrics were not collected for these queries (e.g., non-read-only SQL or offline mock DB). Comparative scores reflect static validation and qualitative AI assessment only.',
      comparison_matrix: comparisonMatrix,
    };
  }

  return {
    request_type: aiResult.request_type,
    queries: evaluatedQueries,
    ambiguity_note: aiResult.ambiguity_note || '',
    sequential_note: aiResult.sequential_note || '',
    evaluation_summary: evaluationSummary,
  };
}
