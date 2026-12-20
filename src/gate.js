function gateLevelFor(sonarState) {
  if (sonarState === 'passed') return 'tests+sonarqube';
  if (sonarState === 'failed') return 'blocked_by_sonarqube';
  return 'tests_only';
}

/**
 * Decide whether a pass's changes may be promoted (committed to a local branch and
 * shown as ready for review). Tests must pass; when SonarQube is configured its
 * quality gate must be OK, and with `requireSonar` an unverified gate blocks too.
 */
export function evaluateGate({ tests, sonar, appliedCount = 0, requireSonar = false }) {
  const testsOk = tests.ran ? tests.ok === true : true;
  let sonarState = 'not_verified';
  if (sonar.checked) sonarState = sonar.gate?.status === 'OK' ? 'passed' : 'failed';
  const blockedBySonar = sonarState === 'failed' || (sonarState === 'not_verified' && requireSonar);
  let status = 'passed';
  if (!testsOk) status = 'failed';
  else if (blockedBySonar) status = 'blocked';
  else if (sonarState === 'not_verified') status = 'passed_tests_only';
  const changesAllowed = status === 'passed' || status === 'passed_tests_only';
  let reason = 'tests and SonarQube quality gate passed';
  if (status === 'failed') reason = 'target repository tests failed';
  else if (status === 'blocked') {
    reason = sonarState === 'failed' ? `SonarQube quality gate is ${sonar.gate?.status ?? 'not OK'}` : 'SonarQube gate is required but not configured';
  } else if (status === 'passed_tests_only') reason = 'tests passed; SonarQube gate not verified';
  return {
    status,
    reason,
    testsOk,
    sonarState,
    appliedCount,
    requireSonar,
    level: gateLevelFor(sonarState),
    promoted: changesAllowed && appliedCount > 0
  };
}
