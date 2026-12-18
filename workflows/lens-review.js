export const meta = {
  name: 'lens-review',
  description: 'Code review of a ready candidate (tests green, removing-comments pass done): run keel review prepare first and pass its output as args.prepared with args.diffs; the caller lenses plus writing-readable-code, rule-checks and, when a ui check record is bound, ui-ux through adversarial-audit, ending with a reporter agent whose message starts with VERDICT and carries one KEEL-EVIDENCE line per repo',
  phases: [
    { title: 'Prepare', detail: 'resolve review bases, snapshot working trees, derive the run id, load default lenses' },
    { title: 'Report', detail: 'reporter agent hands back the verdict and KEEL-EVIDENCE lines' },
  ],
}

const A = readArgs()
const DIFFS = A.diffs || null
const CALLER_LENSES = A.lenses
const PRIOR_FINDINGS = A.priorFindings
const UI_CHECK_RECORDS = A.uiCheck === undefined ? [] : Array.isArray(A.uiCheck) ? A.uiCheck : [A.uiCheck]
const MODEL = A.model || 'opus'
const AUDIT_EFFORT = 'medium'
const TRIVIAL_EFFORT_TIERS = ['smoke-only', 'standard']
const TRIVIAL_EFFORT = 'low'
const TRIVIAL_MAX_FILES = 2
const TRIVIAL_MAX_LINES = 10
const MECHANICAL_MODEL = A.mechanicalModel || 'sonnet'
const MECHANICAL_EFFORT = 'low'
const REPORTER_AGENT = 'reporter'
const AUDIT_WORKFLOW = 'adversarial-audit'
const KEEL_NAMESPACE = 'keel:'
const REVIEW_KIND = 'lens-review'
const READABLE_KEY = 'writing-readable-code'
const UI_UX_KEY = 'ui-ux'
const RULE_CHECKS_KEY = 'rule-checks'
const TESTS_LENS_KEY = 'tests'
const BLOCKING_IMPACT = ['high', 'medium']
const FIX_DELTA_BLOCKING_IMPACT = ['high']
const UNVERIFIED_NON_BLOCKING = { verdict: 'UNVERIFIED', evidence: 'not verified: the verifier failed, and this finding cannot block this review' }
const NOT_VERIFIED_VERDICTS = ['UNVERIFIED_LOW', UNVERIFIED_NON_BLOCKING.verdict]
const PRE_EXISTING = 'pre-existing'
const NEEDS_FIXES_ROUND_CAP = 3
const SCORE_VERSION = 2
const SCORE_MAX = 100
const SCORE_PENALTY = { high: 22, medium: 11, low: 1 }
const AUTHOR_TEXT_ARGS = ['readingGuide', 'guardrails', 'precheck']
const KNOWN_ARGS = ['diffs', 'lenses', 'guardrails', 'requirement', 'readingGuide', 'precheck', 'priorFindings', 'runId', 'rootRunId', 'maxFindingsPerLens', 'model', 'effort', 'mechanicalModel', 'auditMode', 'prepared', 'precheckFile', 'uiCheck']
const AUTHOR_CLAIMS = [
  /\btests? (?:all |now )?(?:pass|passes|passed|passing)\b/i,
  /\b(?:all|is|are|now) green\b/i,
  /\bLGTM\b/i,
  /\b(?:I|we) (?:fixed|changed|verified|tested|checked|confirmed)\b/i,
  /\bworks (?:correctly|as expected|fine)\b/i,
  /\bconfirm(?:s|ed)?\b[^.\n]{0,40}\bcorrect\b/i,
  /\bno (?:bugs|issues|regressions)\b/i,
]
const SHA = /^[0-9a-f]{40}$/
const SHA256 = /^[0-9a-f]{64}$/
const PREPARED_WITHOUT_PRECHECK = 'args.prepared carries no precheck binding: rerun keel review prepare with this request, precheck included, and pass its new output as args.prepared'
const PREPARED_WITHOUT_LENSES = 'args.prepared carries no default lenses: keel review prepare leaves them out when its request has a lenses key; rerun it without lenses, or pass args.lenses'
const UI_CHECK_NOT_READ = 'the prepare step did not bind every args.uiCheck record to a reviewed repository: run keel review prepare with this request, uiCheck included, read its refusal, and pass its output as args.prepared'
const UI_CHECK_FORMAT = 'a first line "ui-check tree <40-hex tree>", then one line per capture "capture: <absolute image path> · viewport <W>x<H> · state <state>" and one line per user task walked on the running screen "flow: <task, step by step> · <what the screen did>", or instead one line "waived: <reason no screen could be opened>"'
const PRECHECK_FILE_NOT_READ = 'args.prepared did not read args.precheckFile: run keel review prepare with this request, precheckFile included, and pass its output as args.prepared'
const RUN_ID = /^[A-Za-z0-9._-]{8,64}$/
const DERIVED_RUN_ID = /^rv-\d{8}T\d{6}Z-[0-9a-f]{6}$/
const SAFE_REF = /^[A-Za-z0-9._\/~^@{}-]+$/
const CONTROL_CHARS = /[\x00-\x1f\x7f\x85\u2028\u2029]/
const KEEL_HOME = '"$(keel home)"'
const KEEL_ON_PATH_CHECK = '{ command -v keel >/dev/null || { echo "keel is not on PATH" >&2; false; }; }'
const RULE_CHECKS = `${KEEL_HOME}/skills/writing-readable-code/scripts/rule-checks.ts`
const DEFAULT_LENSES_FILE = `${KEEL_HOME}/workflows/review-lenses.json`
const DERIVE_RUN_ID_COMMAND = `printf 'rv-%s-%s\\n' "$(date -u +%Y%m%dT%H%M%SZ)" "$(od -An -N3 -tx1 /dev/urandom | tr -d ' \\n')"`
const LOAD_LENSES_COMMAND = `jq -c '{lenses, guardrails}' ${DEFAULT_LENSES_FILE}`
const NO_RISK_CLASS = 'none'
const REPORT_START = '<<<KEEL-REPORT'
const REPORT_END = 'KEEL-REPORT>>>'
const AUTO_MODE_WARNING = /^SECURITY WARNING: auto mode blocked [^\n]*/
const HARNESS_NOTICE = /^\[harness: [^\n]*\]\n\s*\n/
const RULE_CHECKS_SUMMARY = /summary repos=\d+ scanned_lines=\d+ signals=\d+ unscanned=[^\n]*? blocked=(\S+)/g
const TRAILING_QUOTE_OR_PUNCTUATION = /[`'".,;:)\]]+$/
const EVIDENCE_PREFIX = 'KEEL-EVIDENCE: '
const SPACE_CHARS = String.raw`\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000`
const EVIDENCE_LINE = new RegExp(`^[${SPACE_CHARS}]*KEEL-EVIDENCE:`)
const LINE_BREAKS = /\s*[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]+\s*/g
const JOINED_LINES = ' / '
const INVISIBLE_CHARACTERS = /(?![ \n])[\s\p{Cc}\p{Cf}]/gu
const BLANK_TO_EVIDENCE_WRITER = /^[\s\x1c-\x1f\x85]*$/
const PRECHECK_HEADER = /^precheck tree ([0-9a-f]{40})(?: ·|$)/
const PRECHECK_BLOBS = /^blobs\s+(.+)$/m
const BLOB_ENTRY = /^(.+) ([0-9a-f]{40})$/
const BLOB_SEPARATOR = ' · '
const NO_BLOBS = 'none'
const RERUN_SURVIVORS = /^rerun: survivors\b/m
const RERUN_TREE = /^rerun: survivors\b.* · tree ([0-9a-f]{40})\b/m
const RERUN_NOT_RUN = /^rerun: survivors\b.* · (\d+) not run\b/m
const DISPOSITION_LINE = /^disposed: /m
const DISPOSITION_FORMAT = 'disposed: <mutant> · equivalent|unreachable|accepted · <reason>'
const DELTA_NOTE = 'A `since` diff is a delta review: the branch passed review at that tree, so judge only the change after it (read the surrounding code for context, and say so if the change breaks something the earlier PASS relied on).'
const FIX_DELTA_NOTE = 'A `since` diff is a delta review of a fix: the review at that tree returned NEEDS_FIXES with the merge-blocking findings below, so judge only the change after it (read the surrounding code for context). Each finding below that the change leaves unresolved is a finding again, impact high, at its file:line. A finding is resolved only when its defect is fixed: a change that makes it stop applying by deleting, hiding, renaming or exempting the flagged code, or by editing the check or test that caught it, leaves it unresolved unless the change shows the finding was wrong. In a fix delta only impact high is merge-blocking; a new medium finding is reported as non-blocking. This overrides the high-or-medium rule in the review rules.\nPrior merge-blocking findings:'
const REVIEW_GUARDRAILS = 'Review rules: a finding is valid only as a failure scenario (input leads to wrong output, an exception or a broken caller) with file:line evidence; style or impression critique is void; nothing outside the request. Impact high or medium = merge-blocking (wrong behavior, data loss, security, a broken caller or contract, fake-green tests); low = non-blocking. A merge-blocking finding needs a repro: a command or input with the observed and the expected result, or `static: <caller|contract|security|concurrency|rule> at file:line` when nothing can be run; without one it is reported as non-blocking. Comments: git-guard C-comments denies new and changed code comments at write time, so a retained comment is not a finding, rule-checks K5.14 signals included. Test obligation: changed logic with no test that would fail if the change were reverted is impact high, never low. Do not build the project or run its tests: the recorded `keel test` run is the test evidence and the gate checks it; judge whether a test would fail on revert by reading the test and the code. Origin: set origin pre-existing only when the failing lines and the failure they cause are already present at the review base (read them with the review base command); otherwise introduced. A prior merge-blocking finding is introduced.'
const PREPARE_SCHEMA = {
  type: 'object',
  properties: {
    diff_outputs: { type: 'array', items: { type: 'string' }, description: 'per diff command, in order: its exact stdout line, or "ERROR: <stderr>" when it failed' },
    run_id_output: { type: 'string', description: 'exact stdout of the run id command, or "" when none was given' },
    lenses_output: {
      type: 'object',
      description: 'the lenses and guardrails of the object the lenses command printed, copied as fields; lenses [] and guardrails "" when none was given',
      properties: {
        lenses: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, prompt: { type: 'string' } }, required: ['key', 'prompt'] } },
        guardrails: { type: 'string' },
      },
      required: ['lenses', 'guardrails'],
    },
    risk_class: { type: 'string', description: 'exact stdout of the risk class command; empty when it printed nothing' },
    ui_check_output: { type: 'string', description: 'exact stdout of the ui check command' },
    needs_fixes_rounds: { type: 'integer', description: 'the number the needs fixes rounds command printed; 0 when none was given or it printed no number' },
  },
  required: ['diff_outputs', 'run_id_output', 'lenses_output', 'risk_class', 'ui_check_output', 'needs_fixes_rounds'],
}

const argsProblem = findArgsProblem()
if (argsProblem) {
  log(`FATAL: ${argsProblem}`)
  return failed(argsProblem)
}

const precheckFileRead = readPrecheckFile()
if (precheckFileRead.problem) {
  log(`FATAL: ${precheckFileRead.problem}`)
  return failed(precheckFileRead.problem)
}
const PRECHECK_FILE = precheckFileRead.file
const PRECHECK_TEXT = A.precheck ?? PRECHECK_FILE?.digest
const PRECHECK = PRECHECK_TEXT === undefined ? null : parsePrecheck(PRECHECK_TEXT)

phase('Prepare')
const prepared = await prepareReview()
if (prepared.error) return failed(prepared.error)
const { runId, rootRunId, reviewed, lensSet, priorNeedsFixesRounds, effort, autoMerge } = prepared
const missingPrecheck = findMissingPrecheck(reviewed[0])
if (missingPrecheck) return failed(missingPrecheck)
const uiCheckProblem = findUiCheckProblem(reviewed)
if (uiCheckProblem) return failed(uiCheckProblem)
log(`audit effort: ${effort}`)
const precheck = PRECHECK && bindPrecheck(PRECHECK, reviewed[0])
const undisposedSurvivors = findUndisposedSurvivors(precheck, reviewed[0])
if (undisposedSurvivors) return failed(undisposedSurvivors)
if (precheck) log(`precheck: ${describePrecheck(precheck)}`)

const audit = await runAudit(reviewed, lensSet, effort, precheck)
if (audit.error) return failed(audit.error)

const outcome = judge(audit, lensSet, reviewed.length, priorNeedsFixesRounds, PRIOR_FINDINGS ? FIX_DELTA_BLOCKING_IMPACT : BLOCKING_IMPACT)
log(`${outcome.verdict}: ${outcome.blocking.length} merge-blocking, ${outcome.nonBlocking.length} non-blocking, ${outcome.unverified.length} unverified, ${outcome.failedLenses.length} lens(es) not run, ${audit.refuted.length} refuted`)
const evidenceLines = reviewed.map((target) => buildEvidenceLine(target, runId, rootRunId, findNoTestReason(audit, target)))
const score = scoreNewCode(outcome, runId === rootRunId)
const expectedReport = buildReport(outcome, score, audit, reviewed, evidenceLines, precheck)

phase('Report')
const handBack = await handBackWithOneRetry(expectedReport, evidenceLines)
if (handBack.problem) return failed(`reporter agent: ${handBack.problem}`, expectedReport)

return {
  verdict: outcome.verdict,
  runId,
  rootRunId,
  fixableFindings: outcome.fixableFindings,
  report: handBack.message,
  landing: outcome.verdict === 'PASS' ? describeLanding() : null,
  evidence: evidenceLines.map((line) => JSON.parse(line.slice(EVIDENCE_PREFIX.length))),
  lensesFired: outcome.lensesFired,
  failedLenses: outcome.failedLenses,
  blocking: outcome.blocking,
  nonBlocking: outcome.nonBlocking,
  preExisting: outcome.preExisting,
  needsFixesRound: outcome.needsFixesRound,
  score,
  effort,
  unverified: outcome.unverified,
  refutedCount: audit.refuted.length,
  refuted: audit.refuted,
  precheck,
}

function readArgs() {
  const raw = (typeof args !== 'undefined' && args) || {}
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw)
  } catch (e) {
    log('FATAL: args is a JSON string that does not parse: ' + e.message)
    return {}
  }
}

function findArgsProblem() {
  const unknownKey = Object.keys(A).find((key) => !KNOWN_ARGS.includes(key))
  if (unknownKey) return `args.${unknownKey} is not an argument; reviewer briefs take only ${KNOWN_ARGS.join(', ')}`
  if (A.mechanicalModel !== undefined && (typeof A.mechanicalModel !== 'string' || !A.mechanicalModel.trim())) return 'args.mechanicalModel is nonempty text'
  if (A.auditMode !== undefined && !['combined', 'split'].includes(A.auditMode)) return 'args.auditMode must be combined or split'
  if (!Array.isArray(DIFFS) || DIFFS.length === 0) return 'args.diffs ([{repo, base}]) is required; an empty review does not run'
  const badDiffIndex = DIFFS.findIndex((d) => !isDiffShaped(d))
  if (badDiffIndex >= 0) return `diffs[${badDiffIndex}] has the wrong shape: {repo: absolute path without quotes, base: ref, head?: ref} or {repo, base, since: 40-hex tree id}`
  if (CALLER_LENSES !== undefined && (!Array.isArray(CALLER_LENSES) || CALLER_LENSES.length === 0)) return 'args.lenses, when given, is a non-empty list of {key, prompt}'
  const deltaCount = DIFFS.filter((d) => d.since).length
  if (deltaCount > 0 && deltaCount < DIFFS.length) return 'one run is either a root review or a delta review: give since on every diff or on none'
  if (PRIOR_FINDINGS !== undefined && (deltaCount === 0 || !isFindingList(PRIOR_FINDINGS))) return 'priorFindings is a non-empty list of finding texts, given only with since diffs on the fix delta after a NEEDS_FIXES; after a PASS, review the delta without it'
  if (A.precheck !== undefined && DIFFS.length !== 1) return 'args.precheck binds one repo: give it with exactly one diff'
  const precheckFileProblem = findPrecheckFileArgProblem()
  if (precheckFileProblem) return precheckFileProblem
  const uiCheckProblem = findUiCheckArgProblem()
  if (uiCheckProblem) return uiCheckProblem
  return findAuthorClaimProblem() || findRunIdProblem(deltaCount > 0)
}

function findUiCheckArgProblem() {
  if (A.uiCheck === undefined) return null
  if (!UI_CHECK_RECORDS.length || !UI_CHECK_RECORDS.every((record) => typeof record === 'string' && record.trim() !== '')) return 'args.uiCheck is a ui check record, or a nonempty list of them, as text'
  return null
}

function findPrecheckFileArgProblem() {
  if (A.precheckFile === undefined) return null
  if (A.precheck !== undefined) return 'give args.precheck or args.precheckFile, not both'
  if (!isPastableAbsolutePath(A.precheckFile)) return 'args.precheckFile is an absolute path without quotes'
  if (A.prepared === undefined) return 'args.precheckFile needs args.prepared: run keel review prepare with this request, precheckFile included, and pass its output as args.prepared'
  return DIFFS.length !== 1 ? 'args.precheckFile binds one repo: give it with exactly one diff' : null
}

function readPrecheckFile() {
  const file = readPreparedPrecheckFile()
  if (A.precheckFile === undefined && file == null) return { file: null }
  if (A.precheckFile === undefined) return { problem: `args.prepared read the precheck file ${file.source}, but args.precheckFile is missing: pass the same path as args.precheckFile` }
  if (!isPrecheckFileShaped(file) || file.source !== A.precheckFile) return { problem: PRECHECK_FILE_NOT_READ }
  if (file.claim !== null) return { problem: `args.precheckFile claims "${file.claim}"; a reviewer brief states the request, never that the work is correct` }
  return { file }
}

function readPreparedPrecheckFile() {
  try {
    return JSON.parse(A.prepared.diff_outputs[0]).precheck_file
  } catch (e) {
    return null
  }
}

function isPrecheckFileShaped(f) {
  if (!f || typeof f.source !== 'string' || !isPastableAbsolutePath(f.path) || !SHA256.test(f.sha256)) return false
  return typeof f.digest === 'string' && (f.claim === null || typeof f.claim === 'string')
}

function findAuthorClaimProblem() {
  const nonText = ['requirement', ...AUTHOR_TEXT_ARGS].find((key) => A[key] !== undefined && typeof A[key] !== 'string')
  if (nonText) return `args.${nonText} is text`
  for (const key of AUTHOR_TEXT_ARGS.filter((k) => A[k] !== undefined)) {
    const claim = AUTHOR_CLAIMS.map((pattern) => A[key].match(pattern)).find(Boolean)
    if (claim) return `args.${key} claims "${claim[0]}"; a reviewer brief states the request, never that the work is correct`
  }
  return null
}

function isDiffShaped(d) {
  if (!d || !isPastableAbsolutePath(d.repo)) return false
  if (typeof d.base !== 'string' || !SAFE_REF.test(d.base)) return false
  if (d.head !== undefined && (typeof d.head !== 'string' || !SAFE_REF.test(d.head))) return false
  if (d.since === undefined) return true
  return d.head === undefined && typeof d.since === 'string' && SHA.test(d.since)
}

function isPastableAbsolutePath(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.includes("'") && !CONTROL_CHARS.test(value)
}

function isFindingList(findings) {
  return Array.isArray(findings) && findings.length > 0 && findings.every((f) => typeof f === 'string' && f.trim() !== '')
}

function findRunIdProblem(isDelta) {
  const malformedKey = ['runId', 'rootRunId'].find((key) => A[key] !== undefined && !(typeof A[key] === 'string' && RUN_ID.test(A[key])))
  if (malformedKey) return `args.${malformedKey} must match ${RUN_ID.source}`
  if (isDelta && A.rootRunId === undefined) return 'args.rootRunId is required for a delta review (since diffs)'
  if (isDelta && A.runId !== undefined && A.runId === A.rootRunId) return 'a delta review needs its own runId, different from rootRunId'
  if (!isDelta && A.rootRunId !== undefined && A.rootRunId !== A.runId) return 'a root review has rootRunId equal to runId; omit rootRunId'
  return null
}

async function prepareReview() {
  const output = A.prepared !== undefined ? A.prepared : await agent(buildPreparePrompt(), {
    label: 'prepare', phase: 'Prepare', schema: PREPARE_SCHEMA, model: MECHANICAL_MODEL, effort: MECHANICAL_EFFORT,
  })
  if (!output) return { error: 'prepare agent returned nothing' }
  const parsed = parseReviewedTargets(output.diff_outputs)
  if (parsed.error) return parsed
  const reviewed = A.prepared !== undefined ? parsed : withUiCheckRequirements(parsed.targets, output.ui_check_output)
  if (reviewed.error) return reviewed
  const runId = resolveRunId(output.run_id_output)
  if (!runId) return { error: `prepare agent returned no valid run id: ${JSON.stringify(output.run_id_output)}` }
  const lensSet = resolveLensSet(output.lenses_output, reviewed.targets)
  if (lensSet.error) return lensSet
  return { runId, rootRunId: A.rootRunId || runId, reviewed: reviewed.targets, lensSet, priorNeedsFixesRounds: resolvePriorRounds(output.needs_fixes_rounds), effort: resolveEffort(output.risk_class, reviewed.targets), autoMerge: output.auto_merge === true }
}

function withUiCheckRequirements(targets, uiCheckOutput) {
  if (uiCheckOutput === undefined || uiCheckOutput === '') return { targets }
  let requirements
  try {
    requirements = JSON.parse(uiCheckOutput)
  } catch (e) {
    return { error: `prepare agent returned a ui check output that is not JSON: ${String(uiCheckOutput).slice(0, 300)}` }
  }
  if (!Array.isArray(requirements) || requirements.length !== targets.length) return { error: `prepare agent returned ${Array.isArray(requirements) ? requirements.length : 'no'} ui check requirements for ${targets.length} diffs` }
  return { targets: targets.map((target, i) => withUiCheckOf(target, requirements[i])) }
}

function withUiCheckOf(target, decided) {
  const required = { ...target, ui_check_required: decided?.ui_check_required ?? null }
  return decided?.ui_check == null ? required : { ...required, ui_check: decided.ui_check }
}

function findUiCheckProblem(reviewed) {
  const checked = reviewed.filter((target) => target.ui_check !== undefined)
  if (checked.some((target) => !UI_CHECK_RECORDS.includes(target.ui_check?.record))) return 'args.prepared bound a ui check record that args.uiCheck does not carry: run keel review prepare with this request, the same uiCheck included, and pass its output as args.prepared'
  if (UI_CHECK_RECORDS.length !== checked.length) return UI_CHECK_NOT_READ
  const missing = reviewed.filter((target) => target.ui_check_required?.required === true && target.ui_check === undefined)
  if (missing.length === 0) return null
  return [
    `this diff changes UI files, so the author's screen check comes first: open each changed screen, capture it in every state the change touches, walk each user task the change affects (docs/review-policy.md, C-ui-check), run keel review prepare with the record as uiCheck and pass the same record as args.uiCheck. A record is ${UI_CHECK_FORMAT}`,
    ...missing.map((target) => `  ${target.repo_root}: ${target.ui_check_required.paths.join(', ')}`),
  ].join('\n')
}

function describeUiChecks(reviewed) {
  const lines = reviewed.flatMap((target) => {
    if (target.ui_check !== undefined) return [`${target.repo_root}: ${describeUiCheck(target.ui_check)}`]
    if (target.ui_check_required?.required === true) return [`${target.repo_root}: none`]
    return []
  })
  return lines.length === 0 ? [] : [`UI check (author claims, not evidence): ${toOneLine(lines.join('; '))}`]
}

function describeUiCheck(check) {
  const captures = check.captures.map((capture) => `${capture.viewport} ${capture.state}`)
  const parts = [
    ...(captures.length ? [`${captures.length} captures (${captures.join(', ')})`] : []),
    ...(check.flows.length ? [`${check.flows.length} flows (${check.flows.map((flow) => flow.task).join('; ')})`] : []),
    ...(check.waiver ? [`waived: ${check.waiver}`] : []),
  ]
  return parts.join(', ')
}

function parsePrecheck(text) {
  const header = PRECHECK_HEADER.exec(text.split('\n')[0])
  if (!header) return { problem: 'the first line is not "precheck tree <40-hex tree id>"' }
  const blobsLine = PRECHECK_BLOBS.exec(text)
  if (!blobsLine) return { problem: 'no "blobs" line' }
  const listed = blobsLine[1].trim()
  const entries = listed === NO_BLOBS ? [] : listed.split(BLOB_SEPARATOR).map((entry) => BLOB_ENTRY.exec(entry.trim()))
  if (entries.some((entry) => !entry)) return { problem: 'a "blobs" entry is not "<repo-relative path> <40-hex blob id>"' }
  return { tree: header[1], blobs: new Map(entries.map((entry) => [entry[1], entry[2]])), rerun: parseRerun(text) }
}

function parseRerun(text) {
  if (!RERUN_SURVIVORS.test(text)) return null
  return { tree: RERUN_TREE.exec(text)?.[1] ?? null, notRun: Number(RERUN_NOT_RUN.exec(text)?.[1] ?? 0) }
}

function buildPreparePrompt() {
  const steps = DIFFS.map((d, i) => `diff ${i}:\n${buildPrepareCommand(d)}`)
  const runIdStep = A.runId === undefined ? `run id:\n${DERIVE_RUN_ID_COMMAND}` : 'run id: none, return ""'
  const lensesStep = CALLER_LENSES === undefined ? `lenses:\n${LOAD_LENSES_COMMAND}` : 'lenses: none, return lenses [] and guardrails ""'
  const roundsStep = A.rootRunId === undefined ? 'needs fixes rounds: none, return 0' : `needs fixes rounds:\n${buildNeedsFixesRoundsCommand()}`
  return `Mechanical step; do not modify any file and do not judge anything. Run each bash command below exactly as written, once. Copy the stdout of each diff, run id, risk class and ui check command verbatim (one line, no edits) into the matching field. The lenses command prints a JSON object: copy its lenses and guardrails values into the lenses_output fields, not as text. Return the number the needs fixes rounds command prints as needs_fixes_rounds. When a diff command exits non-zero, return "ERROR: " followed by its stderr for that diff instead.

${steps.join('\n\n')}

${runIdStep}

${lensesStep}

risk class:
${buildRiskClassCommand()}

ui check:
${buildUiCheckCommand()}

${roundsStep}`
}

function buildNeedsFixesRoundsCommand() {
  const request = JSON.stringify({ diffs: DIFFS.map(({ repo, base, head, since }) => ({ repo, base, head, since })), lenses: [], rootRunId: A.rootRunId })
  return `${KEEL_ON_PATH_CHECK} && printf '%s' '${request}' | keel review prepare | jq -r '.needs_fixes_rounds // 0'`
}

function buildRiskClassCommand() {
  const targets = JSON.stringify(DIFFS.map(({ repo, base, head, since }) => ({ repo, base, head, since })))
  return `${KEEL_ON_PATH_CHECK} && jq -cn --argjson d '${targets}' '{diffs: $d, lenses: []}' | keel review prepare | jq -r '.risk_class // "${NO_RISK_CLASS}"'`
}

function buildUiCheckCommand() {
  const targets = toShellJson(DIFFS.map(({ repo, base, head, since }) => ({ repo, base, head, since })))
  const records = UI_CHECK_RECORDS.length ? ` --argjson u '${toShellJson(UI_CHECK_RECORDS)}'` : ''
  const request = UI_CHECK_RECORDS.length ? '{diffs: $d, lenses: [], uiCheck: $u}' : '{diffs: $d, lenses: []}'
  return `${KEEL_ON_PATH_CHECK} && jq -cn --argjson d '${targets}'${records} '${request}' | keel review prepare | jq -c '[.diff_outputs[] | fromjson | {ui_check_required, ui_check}]'`
}

function toShellJson(value) {
  return JSON.stringify(value).replace(/'/g, '\\u0027')
}

function buildPrepareCommand(d) {
  const root = `${KEEL_ON_PATH_CHECK} && root=$(git -C '${d.repo}' rev-parse --show-toplevel)`
  if (d.head) {
    return `${root} && head=$(git -C "$root" rev-parse --verify '${d.head}^{commit}') && base=$(git -C "$root" merge-base '${d.base}' "$head") && stat=$(git -C "$root" diff --stat "$base" "$head" | tail -n 1) && ${precheckProbe('"$head"').step}jq -cn --arg r "$root" --arg b "$base" --arg h "$head" --arg s "$stat"${precheckProbe().arg} '{repo_root:$r, review_base:$b, head:$h, snapshot_tree:null, diff_stat:$s${precheckProbe().field}}'`
  }
  const from = d.since ? `'${d.since}'` : '"$base"'
  const sinceCheck = d.since ? `{ [ "$(git -C "$root" cat-file -t '${d.since}' 2>/dev/null)" = tree ] || { echo "since ${d.since} is not a tree id: pass the snapshot_tree the earlier review named (for a commit, <commit>^{tree})" >&2; false; }; } && ` : ''
  return `${root} && ${sinceCheck}base=$(git -C "$root" merge-base '${d.base}' HEAD) && tree=$(keel snapshot "$root" | jq -r .tree) && stat=$(git -C "$root" diff --stat ${from} "$tree" | tail -n 1) && ${precheckProbe('"$tree"').step}jq -cn --arg r "$root" --arg b "$base" --arg t "$tree" --arg s "$stat"${precheckProbe().arg} '{repo_root:$r, review_base:$b, head:null, snapshot_tree:$t, diff_stat:$s${precheckProbe().field}}'`
}

function precheckProbe(end) {
  if (isPrecheckBindable()) {
    const step = `binding=$( (keel precheck bind --repo "$root" --base "$base" --end ${end} --tree ${PRECHECK.tree}) 2>/dev/null || echo null) && `
    return { step, arg: ' --argjson p "$binding"', field: ', precheck_binding:$p' }
  }
  if (isPrecheckRequirable()) {
    const step = `required=$( (keel precheck required --repo "$root" --base "$base" --end ${end}) 2>/dev/null || echo null) && `
    return { step, arg: ' --argjson q "$required"', field: ', precheck_required:$q' }
  }
  return { step: '', arg: '', field: '' }
}

function isPrecheckBindable() {
  return Boolean(PRECHECK && PRECHECK.tree)
}

function isPrecheckRequirable() {
  return PRECHECK_TEXT === undefined && DIFFS.length === 1 && !DIFFS[0].since
}

function findMissingPrecheck(target) {
  const requirement = target.precheck_required
  if (!isPrecheckRequirable() || !requirement || requirement.required !== true) return null
  const diff = DIFFS[0]
  return `this diff changes ${requirement.sources} non-test script sources in a repo with precheck tests, so the author's precheck comes first: run keel precheck run --repo '${diff.repo}' --base '${diff.base}' after the tests are green and pass its output verbatim as args.precheck${A.prepared === undefined ? '' : ', then rerun keel review prepare with this request, precheck included, and pass its new output as args.prepared'}`
}

function findUndisposedSurvivors(precheck, target) {
  if (DIFFS[0].since) return null
  if (PRECHECK_TEXT === undefined && target.survivors_precheck !== undefined) return 'args.prepared decided the survivors from a precheck, but args.precheck is missing: pass the same precheck text as args.precheck'
  if (precheck?.status !== 'bound') return null
  const survivors = target.precheck_survivors
  if (!isSurvivorsShaped(survivors)) return 'a root review with a precheck needs args.prepared: run keel review prepare with this request, precheck included, and pass its output as args.prepared, so that it decides which survivors are undisposed'
  if (A.precheck !== undefined && target.survivors_precheck !== A.precheck) return 'args.prepared decided the survivors from a different precheck than args.precheck: run keel review prepare with this request, this precheck included, and pass its output as args.prepared'
  const { open, refused_dispositions: refused } = survivors
  if (open.length === 0 && refused.length === 0) return null
  return [
    `the precheck leaves mutants undisposed, so the review does not run: kill each with a test and pass the keel precheck rerun output, or add a line "${DISPOSITION_FORMAT}" under the census, where <mutant> is the census line up to its ran:, test: or coverage column`,
    ...(open.length > 0 ? [`${open.length} survived or no-test-reaches mutants are undisposed:`, ...open.map((line) => `  ${line}`)] : []),
    ...(refused.length > 0 ? [`${refused.length} disposition lines name no census mutant, or lack a kind or a reason:`, ...refused.map((line) => `  ${line}`)] : []),
  ].join('\n')
}

function isSurvivorsShaped(s) {
  const isTextList = (list) => Array.isArray(list) && list.every((line) => typeof line === 'string')
  return Boolean(s) && isTextList(s.open) && isTextList(s.refused_dispositions)
}

function parseReviewedTargets(diffOutputs) {
  if (!Array.isArray(diffOutputs) || diffOutputs.length !== DIFFS.length) return { error: `prepare agent returned ${Array.isArray(diffOutputs) ? diffOutputs.length : 'no'} diff outputs for ${DIFFS.length} diffs` }
  const targets = []
  for (const [i, line] of diffOutputs.entries()) {
    const target = parseReviewedTarget(line, DIFFS[i])
    if (!target) return { error: `prepare failed for diffs[${i}] (${DIFFS[i].repo}): ${String(line).slice(0, 300)}` }
    targets.push(target)
  }
  return { targets }
}

function parseReviewedTarget(line, diff) {
  try {
    const parsed = JSON.parse(line)
    return isPreparedShaped(parsed) ? { ...parsed, since: diff.since || null } : null
  } catch (e) {
    return null
  }
}

function bindPrecheck(parsed, target) {
  if (parsed.problem) return stalePrecheck(null, parsed.problem)
  const binding = target.precheck_binding
  if (binding == null && A.prepared !== undefined) return stalePrecheck(parsed.tree, PREPARED_WITHOUT_PRECHECK)
  if (!isBindingShaped(binding)) return stalePrecheck(parsed.tree, 'the snapshot blobs could not be read')
  if (binding.test_change === null) return stalePrecheck(parsed.tree, `precheck tree ${parsed.tree} is not in ${target.repo_root}`)
  const mismatch = findBlobMismatch(parsed.blobs, binding.blobs)
  if (mismatch) return stalePrecheck(parsed.tree, mismatch)
  if (binding.test_change.lines_removed) return stalePrecheck(parsed.tree, 'existing test lines changed or were removed after the precheck; rerun the whole precheck')
  const survivors = survivorState(parsed.rerun, binding)
  return { status: 'bound', tree: parsed.tree, reason: null, survivors, rerunNotRun: survivors === 'partial-rerun' ? parsed.rerun.notRun : 0 }
}

function survivorState(rerun, binding) {
  if (rerun === null) return binding.test_change.lines_added ? 'no-rerun' : 'as-listed'
  if (rerun.tree === null || rerun.tree !== binding.end_tree) return 'stale-rerun'
  return rerun.notRun > 0 ? 'partial-rerun' : 'as-listed'
}

function stalePrecheck(tree, reason) {
  return { status: 'stale', tree, reason, survivors: null, rerunNotRun: 0 }
}

function isBindingShaped(b) {
  if (!b || typeof b.blobs !== 'object' || b.blobs === null || Object.values(b.blobs).some((blob) => typeof blob !== 'string')) return false
  return b.test_change === null || (typeof b.test_change === 'object' && typeof b.test_change.lines_removed === 'boolean' && typeof b.test_change.lines_added === 'boolean')
}

function findBlobMismatch(recorded, current) {
  for (const [path, blob] of Object.entries(current)) {
    if (!recorded.has(path)) return `${path} changed in the diff but is not in the precheck blobs`
    if (recorded.get(path) !== blob) return `${path} changed after the precheck`
  }
  const unchanged = [...recorded.keys()].find((path) => !Object.hasOwn(current, path))
  return unchanged ? `${unchanged} is in the precheck blobs but not changed in the diff` : null
}

function describePrecheck(precheck) {
  if (precheck.status === 'stale') return `stale precheck (${precheck.reason})`
  return `bound to tree ${precheck.tree}${describeOpenSurvivors(precheck)}`
}

function describeOpenSurvivors({ survivors, rerunNotRun }) {
  if (survivors === 'stale-rerun') return '; its "rerun: survivors" result does not name the reviewed tree, so its survived and no-test-reaches lines stay open unless disposed'
  if (survivors === 'no-rerun') return '; tests were added after it with no "rerun: survivors" result, so its survived and no-test-reaches lines stay open unless disposed'
  if (survivors === 'partial-rerun') return `; its rerun left ${rerunNotRun} mutants not run, and those stay open unless disposed`
  return ''
}

function isPreparedShaped(p) {
  if (!p || !isPastableAbsolutePath(p.repo_root)) return false
  if (!SHA.test(p.review_base) || typeof p.diff_stat !== 'string') return false
  return (SHA.test(p.head) && p.snapshot_tree === null) || (p.head === null && SHA.test(p.snapshot_tree))
}

function resolvePriorRounds(count) {
  return Number.isInteger(count) && count > 0 ? count : 0
}

function resolveEffort(riskClass, targets) {
  if (A.effort) return A.effort
  if (TRIVIAL_EFFORT_TIERS.includes(riskClass) && targets.every(isTrivialRootDiff)) return TRIVIAL_EFFORT
  return AUDIT_EFFORT
}

function isTrivialRootDiff(target) {
  const files = target.diff_stat.match(/(\d+) files? changed/)
  if (target.since || !files) return false
  const lines = [...target.diff_stat.matchAll(/(\d+) (?:insertions?|deletions?)/g)].reduce((sum, match) => sum + Number(match[1]), 0)
  return Number(files[1]) <= TRIVIAL_MAX_FILES && lines <= TRIVIAL_MAX_LINES
}

function resolveRunId(runIdOutput) {
  if (A.runId !== undefined) return A.runId
  const derived = String(runIdOutput || '').trim()
  return DERIVED_RUN_ID.test(derived) ? derived : null
}

function resolveLensSet(lensesOutput, reviewed) {
  const base = resolveBaseLenses(lensesOutput)
  if (base.error) return base
  return {
    lenses: withBuiltInLenses(base.lenses, reviewed),
    guardrails: base.guardrails,
    isRuleChecksBuiltIn: !hasLens(base.lenses, RULE_CHECKS_KEY),
  }
}

function resolveBaseLenses(fileLenses) {
  if (CALLER_LENSES !== undefined) return { lenses: CALLER_LENSES, guardrails: A.guardrails || '' }
  if (!fileLenses || typeof fileLenses !== 'object' || !Array.isArray(fileLenses.lenses)) {
    return { error: `default lenses did not load from workflows/review-lenses.json: ${String(JSON.stringify(fileLenses)).slice(0, 200)}` }
  }
  if (fileLenses.lenses.length === 0) return { error: A.prepared === undefined ? 'workflows/review-lenses.json holds no lenses' : PREPARED_WITHOUT_LENSES }
  return { lenses: fileLenses.lenses, guardrails: A.guardrails !== undefined ? A.guardrails : (fileLenses.guardrails || '') }
}

function withBuiltInLenses(lenses, reviewed) {
  return [
    ...lenses.map(withReadingGuide),
    ...(hasLens(lenses, READABLE_KEY) ? [] : [buildReadableLens()]),
    ...(hasLens(lenses, RULE_CHECKS_KEY) ? [] : [buildRuleChecksLens(reviewed)]),
    ...(hasLens(lenses, UI_UX_KEY) || !reviewed.some(hasUiCheck) ? [] : [buildUiUxLens(reviewed.filter(hasUiCheck))]),
  ]
}

function hasLens(lenses, key) {
  return lenses.some((lens) => lens && lens.key === key)
}

function withReadingGuide(lens) {
  if (!lens || lens.key !== READABLE_KEY || A.readingGuide === undefined) return lens
  return { ...lens, prompt: `${lens.prompt}\n${buildReadingGuideBlock()}` }
}

function buildReadableLens() {
  return {
    key: READABLE_KEY,
    prompt: `Lens: writing-readable-code. Load the /writing-readable-code checklist and relevant full rule sections and judge new and changed lines against its rules, tagged K5.1-K5.16. Do not report comments (git-guard C-comments judges them at write time) and do not expand the task into unrelated legacy cleanup. Verify behavior from implementation, callers and tests; comments are not evidence, and an explanatory-comment-only change cannot establish a behavior fix. Tool-consumed directive changes are behavior changes and require failing reproduction and passing tool verification. Check the author's reading guide against the code (Entry point, Flow, Changed, Read first); a guide that misstates the code is a finding.\n${buildReadingGuideBlock()}`,
  }
}

function buildReadingGuideBlock() {
  return `Author's reading guide (claims to check against the code, not evidence):\n${A.readingGuide || 'none provided; for a non-trivial diff, report the missing guide as a finding'}`
}

function buildRuleChecksLens(reviewed) {
  const commands = reviewed.map((target) => {
    const moduleRepos = reviewed.filter((other) => other !== target).map((other) => ` --module-repo '${other.repo_root}'`).join('')
    return `node ${RULE_CHECKS} --repo '${target.repo_root}' --base ${target.review_base} --head ${target.head || target.snapshot_tree}${moduleRepos}`
  })
  const deltaNote = reviewed.some((target) => target.since) ? ' In a delta review, only a line the delta changes is a candidate.' : ''
  return {
    key: RULE_CHECKS_KEY,
    prompt: `Lens: rule-checks. Run each command below and quote its \`summary\` line in your notes exactly once:\n${commands.join('\n')}\nNever quote a \`summary\` line from any other run you make; the review counts one quoted summary per listed command. Each \`signal K5.<n> <file:line> <text>\` line is a candidate, not a finding.${deltaNote} Read the line in context with /writing-readable-code rule K5.<n>. Report it only when the rule is broken and its own exception does not cover it. Exit 2 or a \`blocked=\` value other than none means that repo was not checked: report that as a finding, never as clean. \`unscanned=\` names submodules the diff adds or removes and untracked nested repos: list them in your notes, not as findings.`,
  }
}

function hasUiCheck(target) {
  return target.ui_check !== undefined
}

function buildUiUxLens(uiTargets) {
  return {
    key: UI_UX_KEY,
    prompt: `Lens: ui-ux. The diff changes UI files, and the author attached a ui check record per repository: captures of the running screen and user tasks walked on it. The record is the author's claim, not evidence. Judge whether it shows the change. First read each changed UI file's diff, so you know which screens, states and user tasks the change touches. Then open each capture with the Read tool and look at it. Report these as findings:
- a changed screen or a state the change touches (empty, loading, error, filled, permission denied, a narrow viewport when layout changed) that no capture shows, or that a capture shows without the change visible on it;
- a capture that contradicts the code or the requirement: a label, column, value, order or control that differs from what the reviewed diff renders;
- a visible defect on a capture: overlapping or clipped text, an element cut off or outside its container, an empty area where the code renders content, an unreadable contrast, a control with no label;
- a user task the change affects with no flow line, or a flow whose stated result the code cannot produce (quote the code that decides the result);
- a waiver that says a file renders nothing when it does render a screen, or that gives no reason a screen could not be opened (it only says the check was skipped).
Name the capture path and the file:line each finding rests on. Do not report taste (spacing, colour choice, wording style) when nothing is broken. A capture cannot be proven to come from the reviewed build: judge what it shows against the reviewed code, and say so in your notes when you cannot tell.
${uiTargets.map(describeUiTargetForLens).join('\n')}`,
  }
}

function describeUiTargetForLens(target) {
  const check = target.ui_check
  const paths = target.ui_check_required?.paths ?? []
  const changed = paths.length > 0
    ? `Changed UI files in ${target.repo_root}: ${paths.join(', ')}`
    : `No UI file changed since the last review in ${target.repo_root}; judge the record against the UI files the whole range changes: git -C '${target.repo_root}' diff --name-only ${target.review_base} ${target.head || target.snapshot_tree}`
  return [
    changed,
    ...check.captures.map((capture) => `capture ${capture.path} · viewport ${capture.viewport} · state ${capture.state}`),
    ...check.flows.map((flow) => `flow: ${flow.task} · ${flow.observed}`),
    ...(check.waiver ? [`waived: ${check.waiver}`] : []),
  ].join('\n')
}

async function runAudit(reviewed, lensSet, effort, precheck) {
  try {
    const audit = await callByKeelName(AUDIT_WORKFLOW, (name) => workflow(name, {
      target: buildTarget(reviewed, precheck),
      lenses: lensSet.lenses,
      guardrails: `${REVIEW_GUARDRAILS}\n${lensSet.guardrails}`,
      maxFindingsPerLens: A.maxFindingsPerLens,
      model: MODEL,
      effort,
      auditMode: A.auditMode,
    }))
    if (!audit || audit.error) return { error: (audit && audit.error) || 'adversarial-audit returned nothing' }
    return audit
  } catch (e) {
    return { error: 'adversarial-audit threw: ' + errorMessage(e) }
  }
}

function buildTarget(reviewed, precheck) {
  const commands = reviewed.flatMap((target) => [buildLensDiffCommand(target), buildReviewBaseCommand(target)]).join('\n')
  const delta = reviewed.some((target) => target.since) ? `\n${describeDelta()}` : ''
  const noTestRanges = reviewed.filter((target) => target.since).map(describeNoTestRange).join('')
  const requirement = A.requirement ? `\nRequirement (the request as stated, not a claim that the diff meets it):\n${A.requirement}` : ''
  const census = precheck ? `\n${buildPrecheckBlock(precheck)}` : ''
  return `the code diff from these commands; review only what it introduces or changes, judge new and changed lines; existing-comment cleanup is a separate requested task. Read file content at the reviewed end with \`git show <end>:<path>\`, never from the live working tree, which may have moved on:\n${commands}${delta}${noTestRanges}${requirement}${census}`
}

function describeNoTestRange(target) {
  return `\nNo-test range for ${target.repo_root}: git -C '${target.repo_root}' diff ${target.review_base} ${target.head || target.snapshot_tree}. A no_test_reasons entry for this repo waives the test obligation for this whole range, not only the delta: give one only after reading this range and finding no changed logic that needs a test.`
}

function buildPrecheckBlock(precheck) {
  if (precheck.status === 'stale') return `Stale precheck (${precheck.reason}): the author's precheck census was dropped and is not part of this review.`
  const census = A.precheck ?? `read it whole with cat '${PRECHECK_FILE.path}' (sha256 ${PRECHECK_FILE.sha256}); it is not quoted here.`
  const separator = A.precheck === undefined ? ' ' : '\n'
  return `Author's precheck census (claims to check against the code, not evidence):${separator}${census}${openSurvivorsInstruction(precheck)}${dispositionsInstruction()}`
}

function dispositionsInstruction() {
  return DISPOSITION_LINE.test(PRECHECK_TEXT) ? '\nEach "disposed:" line is the author\'s claim that no test needs to kill that mutant, not evidence: the tests and contract lenses check each claim against the code.' : ''
}

function openSurvivorsInstruction({ survivors, rerunNotRun }) {
  if (survivors === 'stale-rerun') return '\nThe "rerun: survivors" result does not name the reviewed tree: treat each survived and no-test-reaches line above as open unless a "disposed:" line claims it.'
  if (survivors === 'no-rerun') return '\nTests were added after the precheck tree and no "rerun: survivors" result is attached: treat each survived and no-test-reaches line above as open unless a "disposed:" line claims it.'
  if (survivors === 'partial-rerun') return `\nThe "rerun: survivors" result left ${rerunNotRun} mutants not run: treat each line of its "not run" section as open unless a "disposed:" line claims it.`
  return ''
}

function buildLensDiffCommand(target) {
  const end = target.head || target.snapshot_tree
  const start = target.since || target.review_base
  return `git -C '${target.repo_root}' diff ${start} ${end}`
}

function buildReviewBaseCommand(target) {
  return `Review base for origin: git -C '${target.repo_root}' show ${target.review_base}:<path>`
}

function describeDelta() {
  return PRIOR_FINDINGS ? `${FIX_DELTA_NOTE}\n${PRIOR_FINDINGS.map((f) => `- ${f}`).join('\n')}` : DELTA_NOTE
}

function judge(audit, lensSet, repoCount, priorNeedsFixesRounds, blockingImpact) {
  const failedLenses = [...(audit.failedLenses || []), ...findUnprovenRuleChecks(audit, lensSet, repoCount)]
  const preExisting = audit.confirmed.filter(isPreExisting)
  const introduced = audit.confirmed.filter((f) => !isPreExisting(f))
  const blocking = introduced.filter((f) => isMergeBlocking(f, blockingImpact))
  const unverified = audit.unverified.filter((f) => isMergeBlocking(f, blockingImpact))
  const unverifiedNonBlocking = audit.unverified.filter((f) => !isMergeBlocking(f, blockingImpact)).map((f) => ({ ...f, verdict: UNVERIFIED_NON_BLOCKING }))
  const nonBlocking = [...introduced.filter((f) => !isMergeBlocking(f, blockingImpact)), ...unverifiedNonBlocking]
  const isIncomplete = unverified.length > 0 || failedLenses.length > 0
  const verdict = blocking.length || isIncomplete ? 'NEEDS_FIXES' : 'PASS'
  return {
    verdict,
    needsFixesRound: priorNeedsFixesRounds + (verdict === 'NEEDS_FIXES' ? 1 : 0),
    fixableFindings: isIncomplete ? 0 : blocking.length,
    lensesFired: lensSet.lenses.map((lens) => lens.key).filter((key) => !failedLenses.includes(key)),
    failedLenses,
    blocking,
    nonBlocking,
    preExisting,
    unverified,
  }
}

function findUnprovenRuleChecks(audit, lensSet, repoCount) {
  if (!lensSet.isRuleChecksBuiltIn || (audit.failedLenses || []).includes(RULE_CHECKS_KEY)) return []
  const noted = (audit.lensNotes || []).find((n) => n.lens === RULE_CHECKS_KEY)
  const blockedValues = [...String((noted && noted.notes) || '').matchAll(RULE_CHECKS_SUMMARY)].map((match) => match[1].replace(TRAILING_QUOTE_OR_PUNCTUATION, ''))
  const isProven = blockedValues.length === repoCount && blockedValues.every((value) => value === 'none')
  return isProven ? [] : [RULE_CHECKS_KEY]
}

function isPreExisting(finding) {
  return finding.origin === PRE_EXISTING && finding.verdict?.origin === PRE_EXISTING
}

function isMergeBlocking(finding, blockingImpact) {
  return blockingImpact.includes(finding.impact) && hasRepro(finding)
}

function hasRepro(finding) {
  return typeof finding.repro === 'string' && finding.repro.trim() !== ''
}

function buildEvidenceLine(target, runId, rootRunId, noTestReason) {
  const evidence = {
    v: 1,
    repo_root: target.repo_root,
    review_base: target.review_base,
    head: target.head,
    snapshot_tree: target.snapshot_tree,
    since: target.since,
    run_id: runId,
    root_run_id: rootRunId,
    review_kind: REVIEW_KIND,
    ...(noTestReason ? { no_test_reason: noTestReason } : {}),
    ...(PRIOR_FINDINGS ? { fix_delta: true } : {}),
  }
  return `${EVIDENCE_PREFIX}${JSON.stringify(evidence)}`
}

function findNoTestReason(audit, target) {
  return (audit.noTestReasons || [])
    .filter((item) => item.lens === TESTS_LENS_KEY && item.repo_root === target.repo_root)
    .map((item) => item.reason)
    .filter((reason) => !BLANK_TO_EVIDENCE_WRITER.test(reason))
    .map(toOneLine)[0]
}

function scoreNewCode(outcome, isRootReview) {
  const round = isRootReview ? 'root' : 'delta'
  if (outcome.unverified.length || outcome.failedLenses.length) return { version: SCORE_VERSION, round, value: null, lenses: null }
  const newFindings = [...outcome.blocking, ...outcome.nonBlocking]
  const lenses = outcome.lensesFired.map((key) => ({ lens: key, ...scoreFindings(newFindings.filter((f) => f.lens === key)) }))
  return { version: SCORE_VERSION, round, ...scoreFindings(newFindings), lenses }
}

function scoreFindings(findings) {
  const counts = Object.fromEntries(Object.keys(SCORE_PENALTY).map((impact) => [impact, findings.filter((f) => f.impact === impact).length]))
  const penalty = Object.entries(counts).reduce((sum, [impact, count]) => sum + SCORE_PENALTY[impact] * count, 0)
  return { value: Math.max(0, SCORE_MAX - penalty), ...counts }
}

function describeScore(score) {
  const scope = `score v${score.version}, ${score.round} review`
  if (score.value === null) return `Score: n/a (the review is incomplete; ${scope})\nLens scores: n/a`
  const lensScores = score.lenses.map((l) => `${toOneLine(l.lens)} ${l.value} (${l.high}/${l.medium}/${l.low})`).join(', ')
  return `Score: ${score.value}/${SCORE_MAX} for the new code (high ${score.high}, medium ${score.medium}, low ${score.low}; ${scope})\nLens scores (high/medium/low): ${lensScores}`
}

function describeScoreBreakdown(score, outcome, audit) {
  const title = `Score breakdown (${SCORE_MAX} minus ${SCORE_PENALTY.high} per high, ${SCORE_PENALTY.medium} per medium, ${SCORE_PENALTY.low} per low finding in the new code)`
  if (score.value === null) return `${title}: n/a (the review is incomplete)`
  const newFindings = [...outcome.blocking, ...outcome.nonBlocking]
  const lensLines = score.lenses.map((l) => {
    const deductions = newFindings.filter((f) => f.lens === l.lens).sort(byPenaltyDescending)
      .map((f) => `\n  -${SCORE_PENALTY[f.impact]} ${toOneLine(f.lens)}/${toOneLine(f.id)} [${toOneLine(f.impact)}]: ${toOneLine(f.summary)}`)
    return `- ${toOneLine(l.lens)} ${l.value}: ${deductions.length ? `${deductions.length} deduction(s)${deductions.join('')}` : 'nothing deducted'}`
  })
  const notDeducted = `Not deducted: ${outcome.preExisting.length} pre-existing, ${audit.refuted.length} refuted`
  return `${title}:\n${lensLines.join('\n')}\n${notDeducted}`
}

function describeScoreRelay(score) {
  if (score.value === null) return 'Score relay: tell the owner the score is n/a and name the lens that did not run or the finding left unverified.'
  const costs = Object.entries(SCORE_PENALTY).map(([impact, penalty]) => `${impact} -${penalty}`).join(', ')
  return `Score relay: a total alone hides which part is weak. Tell the owner, in the owner's language, the total and a table of every lens with its score, lowest first, full marks included; name each severity in words with its cost (${costs}; a low skips the verifier, so it is not verified); say a deduction blocks the merge only when its finding is listed under Merge-blocking, since severity alone does not decide that; and under the table explain each deduction in the breakdown: what the problem is, why it matters, how it is fixed.`
}

function byPenaltyDescending(a, b) {
  return SCORE_PENALTY[b.impact] - SCORE_PENALTY[a.impact]
}

function buildReport(outcome, score, audit, reviewed, evidenceLines, precheck) {
  return [
    `VERDICT: ${outcome.verdict}`,
    describeScore(score),
    `Diff: ${reviewed.map((target) => `${target.repo_root}: ${toOneLine(target.diff_stat).trim() || '0 files changed'}`).join('; ')}`,
    ...(precheck ? [`Precheck: ${toOneLine(describePrecheck(precheck))}`] : describeUnsupportedPrecheck(reviewed[0])),
    ...describeUiChecks(reviewed),
    `Lenses fired: ${toOneLine(outcome.lensesFired.join(', '))}`,
    describeFindings('Merge-blocking', outcome.blocking),
    describeFindings('Non-blocking', outcome.nonBlocking),
    describeFindings('Pre-existing (present at the review base; not merge-blocking)', outcome.preExisting),
    describeFindings('Unverified (the verifier failed; re-verify before any PASS)', outcome.unverified),
    `Lenses that did not run (re-run the review): ${outcome.failedLenses.length ? toOneLine(outcome.failedLenses.join(', ')) : 'none'}`,
    `Refuted: ${audit.refuted.length}`,
    describeScoreBreakdown(score, outcome, audit),
    describeScoreRelay(score),
    ...(outcome.needsFixesRound >= NEEDS_FIXES_ROUND_CAP && outcome.verdict === 'NEEDS_FIXES' ? [describeStepBack(outcome.needsFixesRound)] : []),
    describeLensNotes(audit.lensNotes || []),
    evidenceLines.join('\n'),
  ].join('\n\n')
}

function describeUnsupportedPrecheck(target) {
  const reason = target.precheck_required?.unsupported
  return typeof reason === 'string' ? [`Precheck: unsupported: ${toOneLine(reason)}`] : []
}

function describeFindings(title, findings) {
  if (findings.length === 0) return `${title}: none`
  const items = findings.map((f) => {
    const adjusted = f.verdict && f.verdict.verdict === 'ADJUSTED' ? ', ADJUSTED' : ''
    const notVerified = NOT_VERIFIED_VERDICTS.includes(f.verdict?.verdict) ? ', not verified' : ''
    const unreproduced = BLOCKING_IMPACT.includes(f.impact) && !hasRepro(f) ? ', no repro' : ''
    return `- [${toOneLine(f.impact)}${adjusted}${notVerified}${unreproduced}] ${toOneLine(f.lens)}/${toOneLine(f.id)}: ${toOneLine(f.summary)}\n  At: ${toOneLine(f.file)} - ${toOneLine(f.quote)}\n  Repro: ${hasRepro(f) ? toOneLine(f.repro) : 'none'}\n  Fix: ${toOneLine(f.proposal)}`
  })
  return `${title} (${findings.length}):\n${items.join('\n')}`
}

function describeStepBack(round) {
  return `Step back: NEEDS_FIXES round ${round} on root ${rootRunId} (cap ${NEEDS_FIXES_ROUND_CAP}). Before another fix, reconsider the approach and tell the owner what keeps failing.`
}

function describeLanding() {
  if (autoMerge) return 'Landing: every reviewed repo sets auto_merge=true, so this PASS plus tests evidence for the exact content lands it with no approval record.'
  return `Owner approval, in your own terminal once the tests are green: keel approve ${rootRunId}`
}

function describeLensNotes(lensNotes) {
  const noted = lensNotes.filter((n) => n.notes)
  if (noted.length === 0) return 'Lens notes: none'
  return 'Lens notes:\n' + noted.map((n) => `- ${toOneLine(n.lens)}: ${toOneLine(n.notes)}`).join('\n')
}

function toOneLine(text) {
  return String(text).replace(LINE_BREAKS, JOINED_LINES).replace(INVISIBLE_CHARACTERS, toCodePoint)
}

function toCodePoint(character) {
  return `U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`
}

async function handBackWithOneRetry(report, evidenceLines) {
  const first = withoutHarnessNotice(await handBackReport(report, ''))
  const firstProblem = findHandBackProblem(first, report, evidenceLines)
  if (!firstProblem) return { message: first }
  if (findAutoModeWarning(first)) return { message: first, problem: firstProblem }
  log(`reporter agent: ${firstProblem}; asking once more`)
  const second = withoutHarnessNotice(await handBackReport(report, `Your previous message was rejected: ${firstProblem}. `))
  return { message: second, problem: findHandBackProblem(second, report, evidenceLines) }
}

function handBackReport(report, rejection) {
  const prompt = `${rejection}You carry a finished code review report back to its caller. You did not make the review: the audit agents of this workflow run judged the change, and the workflow computed the verdict from their results. Handing the report back does not make its verdict yours. Your final message must be exactly the report between the two marker lines below, character for character: no text before or after it, no markdown fences, no edits. The two marker lines frame the report and are not part of your message: it starts with the line that begins VERDICT: and ends with the last line before the closing marker. Do not run any tool and do not judge the report.
${REPORT_START}
${report}
${REPORT_END}`
  return callByKeelName(REPORTER_AGENT, (agentType) => agent(prompt, { label: 'report', phase: 'Report', model: MECHANICAL_MODEL, effort: MECHANICAL_EFFORT, agentType }))
}

async function callByKeelName(name, call) {
  try {
    return await call(KEEL_NAMESPACE + name)
  } catch (pluginError) {
    try {
      return await call(name)
    } catch (linkError) {
      throw new Error(`${KEEL_NAMESPACE}${name}: ${errorMessage(pluginError)}; ${name}: ${errorMessage(linkError)}`)
    }
  }
}

function errorMessage(error) {
  return String((error && error.message) || error)
}

function withoutHarnessNotice(message) {
  return typeof message === 'string' ? message.replace(HARNESS_NOTICE, '') : message
}

function findHandBackProblem(message, expectedReport, evidenceLines) {
  if (typeof message !== 'string' || message.trim() === '') return 'returned no message'
  const warning = findAutoModeWarning(message)
  if (warning) return `auto mode flagged the hand-back, so it is not asked again and the owner decides whether the review counts (report-gate may already have recorded the verdict): ${warning}`
  const lines = withoutReportMarkers(toComparableLines(message))
  const expected = toComparableLines(expectedReport)
  if (lines[0] !== expected[0]) return `first line is ${JSON.stringify(String(lines[0] ?? '<missing>').slice(0, 80))}, expected "${expected[0]}"`
  const handedEvidence = lines.filter((line) => EVIDENCE_LINE.test(line))
  const missing = evidenceLines.filter((line) => !handedEvidence.includes(line))
  if (missing.length) return `${missing.length} KEEL-EVIDENCE line(s) missing or altered`
  if (handedEvidence.length !== evidenceLines.length) return `${handedEvidence.length} KEEL-EVIDENCE lines for ${evidenceLines.length} reviewed repo(s)`
  const differing = findFirstDifferentLine(lines, expected)
  if (differing >= 0) return `line ${differing + 1} differs from the expected report: ${JSON.stringify(String(lines[differing] ?? '<missing>').slice(0, 80))}`
  return null
}

function findAutoModeWarning(message) {
  return typeof message === 'string' ? message.trimStart().match(AUTO_MODE_WARNING)?.[0] : undefined
}

function toComparableLines(text) {
  return text.replace(/^\s*\n/, '').replace(/\s+$/, '').split('\n').map((line) => line.replace(/\s+$/, ''))
}

function withoutReportMarkers(lines) {
  const start = lines[0].trim() === REPORT_START ? 1 : 0
  const end = lines.length > start && lines[lines.length - 1].trim() === REPORT_END ? lines.length - 1 : lines.length
  return lines.slice(start, end)
}

function findFirstDifferentLine(lines, expected) {
  const length = Math.max(lines.length, expected.length)
  for (let i = 0; i < length; i++) if (lines[i] !== expected[i]) return i
  return -1
}

function failed(error, expectedReport) {
  return { verdict: 'ERROR', error, report: `VERDICT: ERROR - ${error}`, ...(expectedReport ? { expectedReport } : {}) }
}
