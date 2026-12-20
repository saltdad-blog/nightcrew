import { truncate } from './util.js';

const KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,120}$/;
const BRANCH_PATTERN = /^[A-Za-z0-9_./-]{1,120}$/;
const ORG_PATTERN = /^[A-Za-z0-9_-]{1,120}$/;

function configured(config) {
  return Boolean(config?.token && config?.projectKey);
}

function validateConfig(config) {
  const problems = [];
  if (!config?.token) problems.push('SONAR_TOKEN is not set');
  if (!config?.projectKey) problems.push('SONAR_PROJECT_KEY is not set');
  if (config?.projectKey && !KEY_PATTERN.test(config.projectKey)) problems.push('SONAR_PROJECT_KEY contains unsupported characters');
  if (config?.branch && !BRANCH_PATTERN.test(config.branch)) problems.push('SONAR_BRANCH contains unsupported characters');
  if (config?.organization && !ORG_PATTERN.test(config.organization)) problems.push('SONAR_ORGANIZATION contains unsupported characters');
  if (config?.apiUrl && !/^https?:\/\//i.test(config.apiUrl)) problems.push('SONAR_API_URL must start with http:// or https://');
  return problems;
}

function authHeader(token) {
  const encoded = Buffer.from(`${token}:`, 'utf8').toString('base64');
  return `Basic ${encoded}`;
}

function trimTrailingSlashes(url) {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end -= 1;
  return url.slice(0, end);
}

function normaliseConditions(conditions) {
  if (!Array.isArray(conditions)) return [];
  return conditions.map((condition) => ({
    metric: String(condition.metricKey ?? condition.metric ?? ''),
    status: String(condition.status ?? ''),
    actual: condition.actualValue ?? null,
    threshold: condition.errorThreshold ?? null,
    comparator: condition.comparator ?? null
  }));
}

function normaliseIssues(payload) {
  const issues = Array.isArray(payload?.issues) ? payload.issues : [];
  const bySeverity = { BLOCKER: 0, CRITICAL: 0, MAJOR: 0, MINOR: 0, INFO: 0 };
  for (const issue of issues) {
    const severity = String(issue.severity ?? 'INFO').toUpperCase();
    bySeverity[severity] = (bySeverity[severity] ?? 0) + 1;
  }
  const top = issues.slice(0, 10).map((issue) => ({
    key: String(issue.key ?? ''),
    type: String(issue.type ?? ''),
    rule: String(issue.rule ?? ''),
    severity: String(issue.severity ?? ''),
    file: String(issue.component ?? '').split(':').pop(),
    line: issue.line ?? null,
    message: truncate(String(issue.message ?? ''), 200)
  }));
  return { total: Number(payload?.total ?? issues.length), bySeverity, top };
}

/**
 * Read-only SonarQube Cloud Web API client. The token is read from the environment,
 * sent only in the Authorization header, and never written to logs or error strings.
 */
export function createSonarClient({ config, fetchImpl = globalThis.fetch, timeoutMs = 15000 }) {
  const apiUrl = trimTrailingSlashes(String(config?.apiUrl ?? 'https://sonarcloud.io'));

  async function getJson(path, params) {
    const url = `${apiUrl}${path}?${new URLSearchParams(params).toString()}`;
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { authorization: authHeader(config.token), accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) {
      const error = new Error(`SonarQube API returned HTTP ${response.status}`);
      error.httpStatus = response.status;
      throw error;
    }
    return response.json();
  }

  async function fetchStatus({ branch = config?.branch || 'main' } = {}) {
    if (!configured(config)) {
      return { checked: false, reason: 'SONAR_TOKEN / SONAR_PROJECT_KEY not set', gate: null, issues: null };
    }
    const problems = validateConfig(config);
    if (problems.length > 0) {
      return { checked: false, reason: problems.join('; '), gate: null, issues: null };
    }
    const result = { checked: true, gate: null, issues: null };
    try {
      const gatePayload = await getJson('/api/qualitygates/project_status', {
        projectKey: config.projectKey,
        branch
      });
      const status = String(gatePayload?.projectStatus?.status ?? 'NONE');
      result.gate = {
        status,
        conditions: normaliseConditions(gatePayload?.projectStatus?.conditions)
      };
    } catch (error) {
      return {
        checked: false,
        reason: `Quality gate request failed: ${truncate(error.message, 160)}`,
        gate: null,
        issues: null
      };
    }
    try {
      const issuePayload = await getJson('/api/issues/search', {
        componentKeys: config.projectKey,
        branch,
        resolved: 'false',
        types: 'BUG,VULNERABILITY,CODE_SMELL',
        ps: '50',
        sorts: 'severity'
      });
      result.issues = normaliseIssues(issuePayload);
    } catch (error) {
      result.issuesError = `Issue search failed: ${truncate(error.message, 160)}`;
    }
    return result;
  }

  return { configured: configured(config), validate: () => validateConfig(config), fetchStatus };
}
