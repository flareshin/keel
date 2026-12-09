import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  WORKFLOWS_DIR, readScript, extractMetaText, isPureLiteral, createRuntime, createSandbox,
  reportBetweenMarkers, evidenceLines, parseEvidenceLine, preparePromptCommands, preparedLine, cleanRuleChecksNotes, KEEL_HOME,
} from './helpers.mjs'

const SCRIPTS = ['adversarial-audit', 'lens-review']

for (const name of SCRIPTS) {
  test(`${name}_metaIsAPureLiteralNamedAfterTheFile_whenLoaded`, () => {
    const metaText = extractMetaText(readScript(name))
    const meta = new Function(`return (${metaText})`)()
    assert.ok(isPureLiteral(metaText))
    assert.equal(meta.name, name)
    assert.equal(typeof meta.description, 'string')
  })

  test(`${name}_avoidsNonReplayableBuiltIns_whenScanned`, () => {
    const source = readScript(name)
    const banned = source.match(/Date\.now\(|Math\.random\(|new Date\(/g)
    assert.equal(banned, null)
  })

  test(`${name}_namesModelAndEffortAtEveryAgentCallSite_whenScanned`, () => {
    const callSites = agentCallSites(readScript(name))
    const unnamed = callSites.filter((site) => !/\bmodel:/.test(site) || !/\beffort:/.test(site))
    assert.ok(callSites.length > 0)
    assert.deepEqual(unnamed, [])
  })
}

test('workflowAgentTypes_shipAsLinkedAgentFilesWithTheirToolLimitAndNoPin_whenScanned', () => {
  const named = [...new Set(SCRIPTS.flatMap((name) => [...readScript(name).matchAll(/_AGENT = '([\w-]+)'/g)].map((match) => match[1])))].sort()
  const links = readFileSync(join(KEEL_HOME, 'settings', 'links.tsv'), 'utf8')

  const definitions = named.map((type) => {
    const frontmatter = readFileSync(join(KEEL_HOME, 'agents', `${type}.md`), 'utf8').split('\n---\n')[0]
    const field = (key) => (frontmatter.match(new RegExp(`^${key}:\\s*(.*)$`, 'm')) || [])[1]
    return { type, name: field('name'), tools: field('tools'), model: field('model'), effort: field('effort'), linked: links.includes(`{{KEEL}}/agents/${type}.md\tagents/${type}.md\n`) }
  })

  assert.deepEqual(definitions, [
    { type: 'auditor', name: 'auditor', tools: 'Bash, Read, Skill', model: undefined, effort: undefined, linked: true },
    { type: 'reporter', name: 'reporter', tools: 'Read', model: undefined, effort: undefined, linked: true },
  ])
})

test('isPureLiteral_rejectsInterpolationAndVariables_whenMetaIsNotLiteral', () => {
  const samples = ["{ name: NAME }", "{ name: `x${y}` }", "{ ...base, name: 'x' }", "{ name: make('x') }"]
  const verdicts = samples.map(isPureLiteral)
  assert.deepEqual(verdicts, [false, false, false, false])
  assert.equal(isPureLiteral("{ name: 'x', phases: [{ title: 'A', n: 2, ok: true }] }"), true)
})

test('reviewLenses_holdsKeyedPromptsAndGuardrails_whenParsed', () => {
  const file = JSON.parse(readFileSync(join(WORKFLOWS_DIR, 'review-lenses.json'), 'utf8'))
  const shapes = file.lenses.map((lens) => typeof lens.key === 'string' && typeof lens.prompt === 'string')
  assert.ok(file.lenses.length > 0)
  assert.ok(shapes.every(Boolean))
  assert.equal(typeof file.guardrails, 'string')
})

const GRADED_SAFETY_FACT = 'In your notes, name the one fact the change is safe because of (for example: the new parser accepts only the format the real files use) and grade it: cited (a file:line), reasoned (the failure case walked step by step and shown not to reach), or run (a command or test that exercises the real code or real data, its output quoted); write unproven when none applies. The graded fact informs the owner and is a finding only when it is shown false.'

test('reviewLenses_contractLensAsksForTheGradedSafetyFactInNotes_whenParsed', () => {
  const file = JSON.parse(readFileSync(join(WORKFLOWS_DIR, 'review-lenses.json'), 'utf8'))
  const contract = file.lenses.find((lens) => lens.key === 'contract')
  assert.ok(contract.prompt.includes(GRADED_SAFETY_FACT), contract.prompt)
})

const FLAKY_PATCH_RULE = 'Flaky-test patches are fake green too: a change that makes an intermittent test pass by adding a sleep, a fixed delay or a longer timeout, by wrapping it in a retry or turning retries on (a retry helper, jest.retryTimes, rerunFailingTestsCount, @RetryingTest, pytest --reruns, a --retries flag), or by skipping, quarantining or deleting it, instead of removing what makes it nondeterministic. Waiting on the condition the test needs (polling until a state holds) removes the cause and is not a patch. Report such a patch with the nondeterminism it hides; when the change gives no root cause, the finding says to stop and ask the owner.'

test('reviewLenses_testsLensReportsFlakyTestPatches_whenParsed', () => {
  const file = JSON.parse(readFileSync(join(WORKFLOWS_DIR, 'review-lenses.json'), 'utf8'))
  const tests = file.lenses.find((lens) => lens.key === 'tests')
  assert.ok(tests.prompt.includes(FLAKY_PATCH_RULE), tests.prompt)
})

test('lensReview_prepareCommandsYieldEvidenceForRealRepo_whenRunInBash', async () => {
  const box = createSandbox()
  const repo = join(box.root, 'app')
  execFileSync('git', ['init', '-q', repo], { env: box.env })
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  box.git(repo, 'add', '-A')
  box.git(repo, 'commit', '-qm', 'base')
  const baseSha = box.git(repo, 'rev-parse', 'HEAD')
  writeFileSync(join(repo, 'a.txt'), 'two\n')
  writeFileSync(join(repo, 'b.txt'), 'new\n')
  const rt = createRuntime({ respond: shellResponder(box) })
  const result = await rt.run('lens-review', { auditMode: 'split', diffs: [{ repo, base: 'main' }] })
  assert.equal(result.verdict, 'PASS')
  const evidence = parseEvidenceLine(evidenceLines(result.report)[0])
  assert.equal(evidence.repo_root, repo)
  assert.equal(evidence.review_base, baseSha)
  assert.match(evidence.run_id, /^rv-\d{8}T\d{6}Z-[0-9a-f]{6}$/)
  assert.equal(box.git(repo, 'diff', '--name-only', evidence.review_base, evidence.snapshot_tree), 'a.txt\nb.txt')
  assert.equal(box.git(repo, 'diff', '--cached', '--name-only'), '')
  assert.match(result.report, /2 files changed/)
  assert.deepEqual(result.lensesFired, ['reuse', 'contract', 'tests', 'writing-readable-code', 'rule-checks'])
})

test('lensReview_cliPreparedSnapshotRunsWithoutPrepareAgent_whenCandidateMovesLater', async () => {
  const box = createSandbox()
  const repo = join(box.root, 'app')
  execFileSync('git', ['init', '-q', repo], { env: box.env })
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  box.git(repo, 'add', '-A')
  box.git(repo, 'commit', '-qm', 'base')
  writeFileSync(join(repo, 'a.txt'), 'two\n')
  const request = { diffs: [{ repo, base: 'main' }] }
  const prepared = JSON.parse(execFileSync(join(KEEL_HOME, 'bin', 'keel'), ['review', 'prepare'], {
    env: box.env, input: JSON.stringify(request), encoding: 'utf8',
  }))
  const target = JSON.parse(prepared.diff_outputs[0])
  writeFileSync(join(repo, 'a.txt'), 'three\n')
  const rt = createRuntime({ respond: (prompt, opts) => {
    if (opts.label === 'report') return reportBetweenMarkers(prompt)
    assert.equal(opts.label, 'audit:combined')
    return { audits: opts.schema.properties.audits.items.properties.lens.enum.map((lens) => ({
      lens, findings: [], notes: lens === 'rule-checks' ? cleanRuleChecksNotes(prompt) : 'inspected',
    })) }
  } })

  const result = await rt.run('lens-review', { ...request, prepared })

  assert.equal(result.verdict, 'PASS')
  assert.deepEqual(rt.record.agents.map(({ opts }) => opts.label), ['audit:combined', 'report'])
  const evidence = parseEvidenceLine(evidenceLines(result.report)[0])
  assert.equal(evidence.snapshot_tree, target.snapshot_tree)
  assert.equal(box.git(repo, 'show', `${evidence.snapshot_tree}:a.txt`), 'two')
  assert.deepEqual(result.lensesFired, ['reuse', 'contract', 'tests', 'writing-readable-code', 'rule-checks'])
  assert.equal(box.git(repo, 'diff', '--cached', '--name-only'), '')
})

test('lensReview_prepareCommandResolvesCommitRange_whenHeadIsABranch', async () => {
  const box = createSandbox()
  const repo = join(box.root, 'app')
  execFileSync('git', ['init', '-q', repo], { env: box.env })
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  box.git(repo, 'add', '-A')
  box.git(repo, 'commit', '-qm', 'base')
  const baseSha = box.git(repo, 'rev-parse', 'HEAD')
  box.git(repo, 'switch', '-qc', 'feature/x')
  writeFileSync(join(repo, 'a.txt'), 'two\n')
  box.git(repo, 'commit', '-qam', 'change')
  const headSha = box.git(repo, 'rev-parse', 'HEAD')
  const rt = createRuntime({ respond: shellResponder(box) })
  const result = await rt.run('lens-review', { auditMode: 'split', diffs: [{ repo, base: 'main', head: 'feature/x' }], runId: 'rv-fixed-0001' })
  const evidence = parseEvidenceLine(evidenceLines(result.report)[0])
  assert.deepEqual([evidence.review_base, evidence.head, evidence.snapshot_tree], [baseSha, headSha, null])
  assert.equal(evidence.root_run_id, 'rv-fixed-0001')
  assert.match(result.report, /1 file changed/)
})

test('lensReviewExamples_passArgsValidation_whenRunWithStubbedAgents', async () => {
  const examples = JSON.parse(readFileSync(join(KEEL_HOME, 'examples', 'review-engine', 'lens-review-args.example.json'), 'utf8'))
  const { lenses, guardrails } = JSON.parse(readFileSync(join(WORKFLOWS_DIR, 'review-lenses.json'), 'utf8'))
  const respond = (prompt, opts) => {
    if (opts.label === 'prepare') return { diff_outputs: [preparedLine()], run_id_output: 'rv-20261011T093000Z-0c1d2e', lenses_output: { lenses, guardrails } }
    if (opts.label === 'report') return reportBetweenMarkers(prompt)
    return { findings: [], notes: opts.label === 'audit:rule-checks' ? cleanRuleChecksNotes(prompt) : 'clean' }
  }
  const verdicts = []
  for (const scriptArgs of [examples.root, examples.delta]) verdicts.push((await createRuntime({ respond }).run('lens-review', { ...scriptArgs, auditMode: 'split' })).verdict)
  assert.deepEqual(verdicts, ['PASS', 'PASS'])
})

function shellResponder(box) {
  return (prompt, opts) => {
    if (opts.label === 'prepare') {
      const commands = preparePromptCommands(prompt)
      return {
        diff_outputs: commands.diffs.map((command) => runOrReportError(box, command)),
        run_id_output: commands.runId ? box.bash(commands.runId) : '',
        lenses_output: commands.lenses ? JSON.parse(box.bash(commands.lenses)) : { lenses: [], guardrails: '' },
        risk_class: commands.riskClass ? runOrReportError(box, commands.riskClass) : '',
      }
    }
    if (opts.label === 'report') return reportBetweenMarkers(prompt)
    if (opts.label === 'audit:rule-checks') return { findings: [], notes: runRuleChecksCommands(box, prompt) }
    return { findings: [], notes: 'clean' }
  }
}

function runOrReportError(box, command) {
  try {
    return box.bash(command)
  } catch (e) {
    return `ERROR: ${String(e.stderr).trim()}`
  }
}

function runRuleChecksCommands(box, prompt) {
  const commands = prompt.split('\n').filter((line) => line.startsWith('node '))
  return commands.map((command) => box.bash(command).split('\n').at(-1)).join('\n')
}

function agentCallSites(source) {
  const sites = []
  let from = source.indexOf('agent(')
  while (from >= 0) {
    const isCall = !/[\w.]/.test(source[from - 1] || '')
    if (isCall) sites.push(source.slice(from, closingParen(source, from + 'agent'.length) + 1))
    from = source.indexOf('agent(', from + 1)
  }
  return sites
}

function closingParen(source, open) {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '(') depth++
    if (source[i] === ')') depth--
    if (depth === 0) return i
  }
  throw new Error('unbalanced agent( call')
}

function commitTwice(box) {
  const repo = join(box.root, 'app')
  execFileSync('git', ['init', '-q', repo], { env: box.env })
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  box.git(repo, 'add', '-A')
  box.git(repo, 'commit', '-qm', 'base')
  writeFileSync(join(repo, 'a.txt'), 'two\n')
  box.git(repo, 'commit', '-qam', 'reviewed')
  return repo
}

test('lensReview_prepareCommandDiffsFromSinceTree_whenSinceIsATree', async () => {
  const box = createSandbox()
  const repo = commitTwice(box)
  const sinceTree = box.git(repo, 'rev-parse', 'HEAD^{tree}')
  writeFileSync(join(repo, 'a.txt'), 'three\n')
  const rt = createRuntime({ respond: shellResponder(box) })
  const result = await rt.run('lens-review', { auditMode: 'split', diffs: [{ repo, base: 'HEAD~1', since: sinceTree }], rootRunId: 'rv-root-0001' })
  assert.equal(result.verdict, 'PASS')
  assert.equal(parseEvidenceLine(evidenceLines(result.report)[0]).since, sinceTree)
  assert.match(result.report, /1 file changed/)
})

function gateRepo(box, repo) {
  const overlay = join(box.root, 'overlay')
  mkdirSync(overlay, { recursive: true })
  writeFileSync(join(overlay, 'gated-repos.tsv'), 'origin\tgate\tintegration_base\trisk_rules\ttests\nacme/app\tcode\tmain\t-\trequired\n')
  box.env.KEEL_OVERLAY_DIR = overlay
  box.git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git')
}

test('lensReview_auditsATrivialDiffAtLowEffort_whenThePrepareAgentRunsTheCommands', async () => {
  const box = createSandbox()
  const repo = commitTwice(box)
  gateRepo(box, repo)
  const rt = createRuntime({ respond: shellResponder(box) })

  const result = await rt.run('lens-review', { auditMode: 'split', diffs: [{ repo, base: 'HEAD~1', head: 'HEAD' }] })

  assert.equal(result.verdict, 'PASS')
  assert.equal(result.effort, 'low')
})

test('lensReview_auditsAtMediumEffort_whenThePrepareAgentFindsNoGatedRow', async () => {
  const box = createSandbox()
  const repo = commitTwice(box)
  box.env.KEEL_OVERLAY_DIR = join(box.root, 'no-overlay')
  const respond = shellResponder(box)
  let prepared = null
  const rt = createRuntime({ respond: (prompt, opts) => {
    const output = respond(prompt, opts)
    if (opts.label === 'prepare') prepared = output
    return output
  } })

  const result = await rt.run('lens-review', { auditMode: 'split', diffs: [{ repo, base: 'HEAD~1', head: 'HEAD' }] })

  assert.equal(result.verdict, 'PASS')
  assert.equal(prepared.risk_class, 'none')
  assert.equal(result.effort, 'medium')
})

test('lensReview_failsInPrepareNamingTheTree_whenSinceIsACommit', async () => {
  const box = createSandbox()
  const repo = commitTwice(box)
  const commit = box.git(repo, 'rev-parse', 'HEAD')
  const rt = createRuntime({ respond: shellResponder(box) })
  const result = await rt.run('lens-review', { auditMode: 'split', diffs: [{ repo, base: 'HEAD~1', since: commit }], rootRunId: 'rv-root-0001' })
  assert.equal(result.verdict, 'ERROR')
  assert.match(result.error, new RegExp(`prepare failed for diffs\\[0\\] [\\s\\S]*since ${commit} is not a tree id`))
  assert.deepEqual(rt.record.agents.map((call) => call.opts.label), ['prepare'])
})

test('lensReview_failsInPrepare_whenKeelIsNotOnPath', async () => {
  const box = createSandbox()
  const repo = commitTwice(box)
  box.env.PATH = process.env.PATH.split(delimiter).filter((dir) => !existsSync(join(dir, 'keel'))).join(delimiter)
  const rt = createRuntime({ respond: shellResponder(box) })
  const result = await rt.run('lens-review', { auditMode: 'split', diffs: [{ repo, base: 'HEAD~1', head: 'HEAD' }], runId: 'rv-fixed-0001', lenses: [{ key: 'contract', prompt: 'inspect' }] })
  assert.equal(result.verdict, 'ERROR')
  assert.match(result.error, /prepare failed for diffs\[0\] [\s\S]*keel is not on PATH/)
})

function precheckRepo(box) {
  const repo = join(box.root, 'app')
  execFileSync('git', ['init', '-q', repo], { env: box.env })
  mkdirSync(join(repo, 'src'))
  mkdirSync(join(repo, 'tests'))
  writeFileSync(join(repo, 'src', 'cart.ts'), 'export const a = 1\n')
  writeFileSync(join(repo, 'tests', 'cart.test.ts'), 'one\n')
  box.git(repo, 'add', '-A')
  box.git(repo, 'commit', '-qm', 'base')
  writeFileSync(join(repo, 'src', 'cart.ts'), 'export const a = 2\n')
  const precheckTree = box.bash(`cd "${box.env.KEEL_DATA_DIR}" && bin/keel snapshot '${repo}' | jq -r .tree`)
  const blob = box.git(repo, 'rev-parse', `${precheckTree}:src/cart.ts`)
  writeFileSync(join(repo, 'tests', 'cart.test.ts'), 'one\ntwo\n')
  const reviewedTree = box.bash(`cd "${box.env.KEEL_DATA_DIR}" && bin/keel snapshot '${repo}' | jq -r .tree`)
  const precheck = `precheck tree ${precheckTree} · base main · 2 paths (1 source, 1 test) · census (all candidates ran)\nblobs     src/cart.ts ${blob}\nrerun: survivors · 1 killed · 0 survived · tree ${reviewedTree}`
  return { repo, precheckTree, precheck }
}

function cliPrepared(box, request) {
  return JSON.parse(execFileSync(join(KEEL_HOME, 'bin', 'keel'), ['review', 'prepare'], { env: box.env, input: JSON.stringify(request), encoding: 'utf8' }))
}

test('lensReview_bindsAPrecheckThroughThePrepareCommand_butRefusesTheRootReviewUntilItIsCliPrepared', async () => {
  const box = createSandbox()
  const { repo, precheckTree, precheck } = precheckRepo(box)
  const request = { diffs: [{ repo, base: 'main' }], precheck }

  const fallback = await createRuntime({ respond: shellResponder(box) }).run('lens-review', { ...request, auditMode: 'split' })
  const result = await createRuntime({ respond: shellResponder(box) }).run('lens-review', { ...request, auditMode: 'split', prepared: cliPrepared(box, request) })

  assert.equal(fallback.verdict, 'ERROR')
  assert.match(fallback.error, /^a root review with a precheck needs args\.prepared/)
  assert.equal(result.verdict, 'PASS')
  assert.deepEqual(result.precheck, { status: 'bound', tree: precheckTree, reason: null, survivors: 'as-listed', rerunNotRun: 0 })
  writeFileSync(join(repo, 'src', 'cart.ts'), 'export const a = 3\n')
  const moved = await createRuntime({ respond: shellResponder(box) }).run('lens-review', { auditMode: 'split', diffs: [{ repo, base: 'main' }], precheck })
  assert.deepEqual(moved.precheck, { status: 'stale', tree: precheckTree, reason: 'src/cart.ts changed after the precheck', survivors: null, rerunNotRun: 0 })
})

test('lensReview_bindsAPrecheckFromCliPreparedMetadata_whenTheDiffEndsAtAHeadCommit', async () => {
  const box = createSandbox()
  const { repo, precheck } = precheckRepo(box)
  box.git(repo, 'add', '-A')
  box.git(repo, 'commit', '-qm', 'change')
  const head = box.git(repo, 'rev-parse', 'HEAD')
  const request = { diffs: [{ repo, base: 'main~1', head: 'HEAD' }], precheck }
  const prepared = JSON.parse(execFileSync(join(KEEL_HOME, 'bin', 'keel'), ['review', 'prepare'], {
    env: box.env, input: JSON.stringify(request), encoding: 'utf8',
  }))

  const result = await createRuntime({ respond: shellResponder(box) }).run('lens-review', { ...request, auditMode: 'split', prepared })

  assert.deepEqual(JSON.parse(prepared.diff_outputs[0]).precheck_binding.blobs, { 'src/cart.ts': box.git(repo, 'rev-parse', `${head}:src/cart.ts`) })
  assert.equal(result.precheck.status, 'bound')
})

const typescriptInstalled = await import('typescript').then(() => true, () => false)
const NEEDS_TYPESCRIPT = { skip: typescriptInstalled ? false : 'typescript is not installed; run npm ci' }
const PICK_TEST = "import assert from 'node:assert/strict'\nimport { it } from 'node:test'\nimport { pick } from '../src/pick.ts'\nit('picks', () => assert.equal(pick(true), 1))\n"

function censusRepo(box, changedPick) {
  const repo = join(box.root, 'app')
  execFileSync('git', ['init', '-q', repo], { env: box.env })
  mkdirSync(join(repo, 'src'))
  mkdirSync(join(repo, 'tests'))
  writeFileSync(join(repo, 'src', 'pick.ts'), 'export function pick(flag: boolean): number {\n  return 1\n}\n')
  writeFileSync(join(repo, 'tests', 'pick.test.ts'), PICK_TEST)
  box.git(repo, 'add', '-A')
  box.git(repo, 'commit', '-qm', 'base')
  writeFileSync(join(repo, 'src', 'pick.ts'), changedPick)
  const census = box.bash(`cd "${box.env.KEEL_DATA_DIR}" && bin/keel precheck run --repo '${repo}' --base main`)
  return { repo, census }
}

test('lensReview_refusesTheCensusThatKeelPrecheckRunPrinted_untilEachSurvivorIsDisposed_andThenKeepsTheRestOpenOnceTestsGrow', NEEDS_TYPESCRIPT, async () => {
  const box = createSandbox()
  const { repo, census } = censusRepo(box, 'export function pick(flag: boolean): number {\n  if (flag) return 1\n  return 2\n}\n')
  writeFileSync(join(repo, 'tests', 'pick.test.ts'), PICK_TEST + "it('picks the other', () => assert.equal(pick(false), 2))\n")
  const review = (precheck) => createRuntime({ respond: shellResponder(box) }).run('lens-review', { diffs: [{ repo, base: 'main' }], precheck, auditMode: 'split', prepared: cliPrepared(box, { diffs: [{ repo, base: 'main' }], precheck }) })
  const open = cliPrepared(box, { diffs: [{ repo, base: 'main' }], precheck: census })
  const openLines = JSON.parse(open.diff_outputs[0]).precheck_survivors.open
  const dispositions = openLines.map((line) => `disposed: ${line.replace(/  (?:ran|coverage|test)\b.*$/, '')} · accepted · the added pick(false) test is meant to observe it`)

  const disposed = `${census.trimEnd()}\n${dispositions.join('\n')}`
  const refused = await review(census)
  const result = await review(disposed)
  const staleRun = await createRuntime({ respond: shellResponder(box) }).run('lens-review', { diffs: [{ repo, base: 'main' }], precheck: census, auditMode: 'split', prepared: cliPrepared(box, { diffs: [{ repo, base: 'main' }], precheck: disposed }) })

  assert.match(census, /\nsurvived|\nno test reaches/)
  assert.ok(openLines.length > 0)
  assert.equal(refused.verdict, 'ERROR')
  for (const line of openLines) assert.ok(refused.error.includes(`\n  ${line}`), refused.error)
  assert.equal(result.verdict, 'PASS', result.error)
  assert.equal(result.precheck.status, 'bound', result.precheck.reason)
  assert.equal(result.precheck.survivors, 'no-rerun')
  assert.equal(staleRun.verdict, 'ERROR')
  assert.match(staleRun.error, /^args\.prepared decided the survivors from a different precheck than args\.precheck/)
})

test('lensReview_dropsTheCensusAsStale_whenKeelPrecheckRunStoppedAtARedBaseline', NEEDS_TYPESCRIPT, async () => {
  const box = createSandbox()
  const { repo, census } = censusRepo(box, 'export function pick(flag: boolean): number {\n  return 2\n}\n')

  const result = await createRuntime({ respond: shellResponder(box) }).run('lens-review', { auditMode: 'split', diffs: [{ repo, base: 'main' }], precheck: census })

  assert.match(census, /\nbaseline  red in tests\/pick\.test\.ts · precheck stopped\n/)
  assert.equal(result.precheck.status, 'stale')
  assert.equal(result.precheck.reason, 'no "blobs" line')
})

test('lensReview_bindsAPrecheckFromCliPreparedMetadata_withoutAPrepareAgent', async () => {
  const box = createSandbox()
  const { repo, precheckTree, precheck } = precheckRepo(box)
  const request = { diffs: [{ repo, base: 'main' }], precheck }
  const prepared = JSON.parse(execFileSync(join(KEEL_HOME, 'bin', 'keel'), ['review', 'prepare'], {
    env: box.env, input: JSON.stringify(request), encoding: 'utf8',
  }))
  const rt = createRuntime({ respond: shellResponder(box) })

  const result = await rt.run('lens-review', { ...request, auditMode: 'split', prepared })

  assert.ok(!rt.record.agents.some(({ opts }) => opts.label === 'prepare'))
  assert.deepEqual(result.precheck, { status: 'bound', tree: precheckTree, reason: null, survivors: 'as-listed', rerunNotRun: 0 })
})
