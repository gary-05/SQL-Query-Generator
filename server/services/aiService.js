import axios from 'axios';
import dotenv from 'dotenv';

dotenv.config();

const ALLOWED_REQUEST_TYPES = new Set([
  'alternative_solutions',
  'sequential_workflow',
  'invalid_or_ambiguous',
]);

const ALLOWED_RISK_LEVELS = new Set(['low', 'medium', 'high']);

/**
 * Validates and normalizes the LLM JSON output so downstream evaluation
 * and frontend rendering always receive a predictable, safe structure.
 * @param {any} raw
 * @returns {object}
 */
export function validateAndNormalizeAiResponse(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('AI response is not a valid JSON object.');
  }

  const requestType = ALLOWED_REQUEST_TYPES.has(raw.request_type)
    ? raw.request_type
    : 'alternative_solutions';

  const rawQueries = Array.isArray(raw.queries) ? raw.queries : [];

  // For competing alternatives, enforce up to 3 distinct solutions
  const boundedQueries =
    requestType === 'alternative_solutions' ? rawQueries.slice(0, 3) : rawQueries;

  const normalizedQueries = boundedQueries
    .filter((q) => q && typeof q === 'object' && typeof q.sql === 'string' && q.sql.trim().length > 0)
    .map((q, index) => {
      const exp = q.explanation && typeof q.explanation === 'object' ? q.explanation : {};
      const imp = q.impact && typeof q.impact === 'object' ? q.impact : {};
      const aiAssess = q.ai_assessment && typeof q.ai_assessment === 'object' ? q.ai_assessment : {};

      const riskRaw = String(q.risk_level || 'low').toLowerCase().trim();
      const riskLevel = ALLOWED_RISK_LEVELS.has(riskRaw) ? riskRaw : 'low';

      const clampScore = (val, fallback = 7) => {
        const num = Number(val);
        if (Number.isNaN(num)) return fallback;
        return Math.max(1, Math.min(10, Math.round(num)));
      };

      const toStringArray = (val) => {
        if (Array.isArray(val)) {
          return val.map((item) => String(item).trim()).filter(Boolean);
        }
        if (typeof val === 'string' && val.trim()) {
          return [val.trim()];
        }
        return [];
      };

      return {
        id: typeof q.id === 'string' && q.id.trim() ? q.id.trim() : `alt-${index + 1}`,
        approach_name:
          typeof q.approach_name === 'string' && q.approach_name.trim()
            ? q.approach_name.trim()
            : requestType === 'sequential_workflow'
              ? `Step ${index + 1}`
              : `Approach ${index + 1}`,
        step_order:
          requestType === 'sequential_workflow'
            ? Number.isInteger(q.step_order)
              ? q.step_order
              : index + 1
            : null,
        sql: q.sql.trim(),
        explanation: {
          summary: String(exp.summary || 'Generated PostgreSQL query.'),
          why_useful: String(exp.why_useful || 'Addresses the requested data operation using standard PostgreSQL syntax.'),
          advantages: toStringArray(exp.advantages),
          disadvantages: toStringArray(exp.disadvantages),
          performance_considerations: String(
            exp.performance_considerations || exp.efficiency || 'No specific performance considerations noted.'
          ),
          clauses: Array.isArray(exp.clauses)
            ? exp.clauses
                .filter((c) => c && typeof c === 'object' && c.clause)
                .map((c) => ({
                  clause: String(c.clause),
                  description: String(c.description || ''),
                }))
            : [],
          joins: String(exp.joins || 'None'),
          filters: String(exp.filters || 'None'),
          aggregations: String(exp.aggregations || 'None'),
          tables_and_attributes: Array.isArray(exp.tables_and_attributes)
            ? exp.tables_and_attributes
                .filter((ta) => ta && typeof ta === 'object' && ta.table)
                .map((ta) => ({
                  table: String(ta.table),
                  attributes: Array.isArray(ta.attributes) ? ta.attributes.map(String) : [],
                }))
            : [],
          efficiency: String(exp.efficiency || 'Acceptable — review execution plan for table size.'),
        },
        impact: {
          estimated_rows: String(imp.estimated_rows || 'Unknown'),
          affected_rows: String(imp.affected_rows || 'N/A'),
          warnings: String(imp.warnings || 'None'),
        },
        risk_level: riskLevel,
        ai_assessment: {
          correctness_notes: String(aiAssess.correctness_notes || 'Follows the provided schema and prompt intent.'),
          efficiency_notes: String(aiAssess.efficiency_notes || exp.efficiency || 'Standard query plan expected.'),
          readability_score: clampScore(aiAssess.readability_score, 7),
          readability_notes: String(aiAssess.readability_notes || 'Clear SQL structure.'),
          qualitative_rating: clampScore(aiAssess.qualitative_rating, 7),
          reasoning: String(aiAssess.reasoning || 'Balances clarity and expected execution efficiency.'),
        },
      };
    });

  return {
    request_type: requestType,
    queries: normalizedQueries,
    ambiguity_note: typeof raw.ambiguity_note === 'string' ? raw.ambiguity_note.trim() : '',
    sequential_note: typeof raw.sequential_note === 'string' ? raw.sequential_note.trim() : '',
  };
}

/**
 * Generates up to 3 distinct SQL query alternatives (or sequential steps when required)
 * using Groq API based on the user's connected database schema and natural-language prompt.
 * @param {string} userPrompt
 * @param {string} schema
 * @returns {Promise<object>}
 */
export async function generateQuery(userPrompt, schema) {
  const apiKey = process.env.GROQ_API_KEY;

  // Mock fallback if GROQ_API_KEY is missing or placeholder
  if (!apiKey || apiKey === 'your_groq_api_key') {
    console.warn('GROQ_API_KEY is not configured or is a placeholder. Returning mock multi-query SQL results.');
    return validateAndNormalizeAiResponse({
      request_type: 'alternative_solutions',
      queries: [
        {
          id: 'alt-1',
          approach_name: 'Direct Filter with ORDER BY',
          sql: 'SELECT name, salary FROM employees WHERE salary > 50000 ORDER BY salary DESC;',
          explanation: {
            summary: 'Retrieves employee names and salaries above 50,000 sorted from highest to lowest.',
            why_useful: 'Simple single-pass filter and sort that is easy to read and optimize with an index on salary.',
            advantages: ['Concise syntax', 'Minimal query planner overhead', 'Can leverage a B-tree index on salary'],
            disadvantages: ['Returns all matching rows when no LIMIT is specified'],
            performance_considerations: 'AI estimate: Performs well with an index on employees(salary); otherwise performs a sequential scan plus sort.',
            clauses: [
              { clause: 'SELECT', description: 'Selects employee name and salary columns.' },
              { clause: 'WHERE', description: 'Filters rows where salary exceeds 50,000.' },
              { clause: 'ORDER BY', description: 'Sorts matching rows descending by salary.' },
            ],
            joins: 'None',
            filters: 'salary > 50000',
            aggregations: 'None',
            tables_and_attributes: [{ table: 'employees', attributes: ['name', 'salary'] }],
            efficiency: 'Acceptable — clean filter; consider adding LIMIT on large tables.',
          },
          impact: {
            estimated_rows: 'Varies by salary distribution',
            affected_rows: 'N/A',
            warnings: 'No LIMIT clause on query; large tables may return many rows.',
          },
          risk_level: 'medium',
          ai_assessment: {
            correctness_notes: 'Matches schema columns and filters properly.',
            efficiency_notes: 'Single table scan or index scan.',
            readability_score: 9,
            readability_notes: 'Very clean and idiomatic SQL.',
            qualitative_rating: 8,
            reasoning: 'Best balance of simplicity and index-friendliness.',
          },
        },
        {
          id: 'alt-2',
          approach_name: 'CTE with Bounded Window Rank',
          sql: 'WITH ranked_employees AS (\n  SELECT name, salary, DENSE_RANK() OVER (ORDER BY salary DESC) AS salary_rank\n  FROM employees\n  WHERE salary > 50000\n)\nSELECT name, salary, salary_rank\nFROM ranked_employees\nORDER BY salary_rank ASC;',
          explanation: {
            summary: 'Uses a Common Table Expression and DENSE_RANK() to rank high-earning employees.',
            why_useful: 'Useful when you also want deterministic tie ranking alongside sorted salary output.',
            advantages: ['Supports tie-aware ranking', 'Modular CTE structure for downstream extensions'],
            disadvantages: ['Slightly more verbose', 'Adds window sorting overhead'],
            performance_considerations: 'AI estimate: Window function requires sorting filtered rows before outer projection.',
            clauses: [
              { clause: 'WITH', description: 'Defines ranked_employees CTE with window ranking.' },
              { clause: 'SELECT', description: 'Projects name, salary, and rank.' },
              { clause: 'WHERE', description: 'Filters employees earning above 50,000.' },
              { clause: 'ORDER BY', description: 'Orders output by rank.' },
            ],
            joins: 'None',
            filters: 'salary > 50000',
            aggregations: 'None (window ranking used)',
            tables_and_attributes: [{ table: 'employees', attributes: ['name', 'salary'] }],
            efficiency: 'Acceptable — minor window-sort overhead compared to direct ORDER BY.',
          },
          impact: {
            estimated_rows: 'Varies by salary distribution',
            affected_rows: 'N/A',
            warnings: 'No LIMIT clause on query.',
          },
          risk_level: 'medium',
          ai_assessment: {
            correctness_notes: 'Answers the prompt and adds salary rank metadata.',
            efficiency_notes: 'Extra window operator overhead vs direct sort.',
            readability_score: 7,
            readability_notes: 'Structured CTE, slightly longer than direct SELECT.',
            qualitative_rating: 7,
            reasoning: 'Good when ranking is needed; overkill for basic filtering.',
          },
        },
      ],
      ambiguity_note: 'Running in mock mode (GROQ_API_KEY not configured).',
    });
  }

  const systemMessage = `You are an expert PostgreSQL SQL architect and query analyst.

Here is the actual database schema you MUST strictly use:
${schema}

Analyze the user's request and respond ONLY with a valid JSON object matching this exact structure:
{
  "request_type": "alternative_solutions | sequential_workflow | invalid_or_ambiguous",
  "queries": [
    {
      "id": "alt-1",
      "approach_name": "Short descriptive title of the SQL technique (e.g. 'GROUP BY with ORDER BY & LIMIT', 'CTE with Window Function (DENSE_RANK)', 'Correlated Subquery')",
      "step_order": null,
      "sql": "Complete valid PostgreSQL query...",
      "explanation": {
        "summary": "Plain English explanation of how this query works.",
        "why_useful": "Why and when this SQL approach is useful.",
        "advantages": ["Advantage 1", "Advantage 2"],
        "disadvantages": ["Disadvantage 1", "Disadvantage 2"],
        "performance_considerations": "Qualitative AI-estimated performance considerations (index usage, scan type, sorting/memory). Do NOT claim measured runtime in milliseconds.",
        "clauses": [
          { "clause": "SELECT", "description": "What is being selected and why" }
        ],
        "joins": "Describe joins and keys used, or 'None'.",
        "filters": "Describe WHERE or HAVING filters, or 'None'.",
        "aggregations": "Describe aggregate or window functions, or 'None'.",
        "tables_and_attributes": [
          { "table": "table_name", "attributes": ["col1", "col2"] }
        ],
        "efficiency": "Optimal | Acceptable | Inefficient — qualitative explanation."
      },
      "impact": {
        "estimated_rows": "Approximate rows returned or affected",
        "affected_rows": "For SELECT: 'N/A'. For INSERT/UPDATE/DELETE: estimated rows changed",
        "warnings": "Any warnings (e.g. UPDATE/DELETE without WHERE affects all rows, DELETE is irreversible, no LIMIT on large table). Say 'None' if none."
      },
      "risk_level": "low | medium | high",
      "ai_assessment": {
        "correctness_notes": "Assessment of whether the query accurately answers the user's request with valid schema tables/columns.",
        "efficiency_notes": "Qualitative assessment of joins, subqueries, scans, and index considerations.",
        "readability_score": 8,
        "readability_notes": "Assessment of clarity, structure, and maintainability.",
        "qualitative_rating": 8,
        "reasoning": "Overall qualitative reasoning for this approach."
      }
    }
  ],
  "ambiguity_note": "If the request is ambiguous, invalid, or references missing schema tables/columns, explain clearly here. Otherwise empty string.",
  "sequential_note": "If request_type is 'sequential_workflow', explain why multiple sequential steps are needed instead of alternative solutions. Otherwise empty string."
}

Strict Rules:
1. Multiple SQL Approaches ("alternative_solutions"):
   - Generate up to 3 genuinely distinct PostgreSQL approaches (e.g., JOIN + GROUP BY + ORDER BY + LIMIT vs Subquery vs CTE / Window Function) when multiple valid approaches exist.
   - Each alternative MUST answer the exact same question using the exact schema provided.
   - Do NOT create superficial variations (such as only renaming aliases or reordering identical predicates).
   - Generate fewer than 3 solutions (1 or 2) when genuinely distinct approaches do not exist (e.g., simple lookups or simple INSERT/DELETE). Never pad to 3.
2. Sequential Multi-Step Requests ("sequential_workflow"):
   - If the user asks for an operation that genuinely requires multiple sequential statements (e.g., create/insert a parent record and then update/insert dependent records), set "request_type": "sequential_workflow", set "step_order": 1, 2, ... on each statement in order, and explain in "sequential_note".
3. Invalid or Schema-Mismatched Requests ("invalid_or_ambiguous"):
   - Never guess or invent table or column names not present in the schema.
   - If the request refers to tables/columns that do not exist in the schema or is nonsensical/impossible, set "request_type": "invalid_or_ambiguous", set "queries": [], and explain what is missing or invalid in "ambiguity_note".
   - If the request is valid against the schema but ambiguous in intent, you may return 2-3 interpreted queries and explain the ambiguity in "ambiguity_note".
4. PostgreSQL Compatibility & Risk Rules:
   - Strictly use valid PostgreSQL syntax (NOTE: PostgreSQL does NOT support QUALIFY; filter window functions via a CTE or subquery).
   - Include only clauses actually used in that query inside "clauses".
   - Set "risk_level": "high" for UPDATE, DELETE, DROP, ALTER, TRUNCATE.
   - Set "risk_level": "medium" for INSERT or SELECT without LIMIT on potentially large tables.
   - Always warn in "impact.warnings" if UPDATE or DELETE has no WHERE clause.
5. Output Format & Conciseness:
   - Keep each text field concise (1-2 crisp sentences) and max 2 items in advantages/disadvantages so the JSON stays compact and complete.
   - Output ONLY the raw JSON object with no surrounding markdown backticks or commentary.`;

  try {
    const response = await axios.post(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        model: 'openai/gpt-oss-120b',
        messages: [
          { role: 'system', content: systemMessage },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.1,
        max_tokens: 5500,
      },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 30000,
      }
    );

    const choice = response.data?.choices?.[0];
    const rawContent = choice?.message?.content;
    if (!rawContent) {
      throw new Error('Empty response received from Groq API.');
    }
    if (choice?.finish_reason === 'length') {
      throw new Error('AI response was truncated before completing valid JSON.');
    }

    let cleaned = rawContent.trim();
    const markdownMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (markdownMatch) {
      cleaned = markdownMatch[1].trim();
    }

    const parsed = JSON.parse(cleaned);
    return validateAndNormalizeAiResponse(parsed);
  } catch (error) {
    console.error('Groq AI API Call Error:', error.message);
    throw new Error(
      'Failed to generate query using AI: ' + (error.response?.data?.error?.message || error.message)
    );
  }
}
