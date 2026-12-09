import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, chmodSync, realpathSync, copyFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, delimiter } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

export const KEEL_HOME = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const WORKFLOWS_DIR = join(KEEL_HOME, 'workflows')
export const REPORT_START = '<<<KEEL-REPORT'
export const REPORT_END = 'KEEL-REPORT>>>'
export const SHA_A = 'a'.repeat(40)
export const SHA_B = 'b'.repeat(40)
export const SHA_C = 'c'.repeat(40)
export const SHA_D = 'd'.repeat(40)

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const RUNTIME_GLOBALS = ['args', 'agent', 'parallel', 'pipeline', 'phase', 'log', 'workflow']
const META_EXPORT = 'export const meta = '
const BODY_MARKER = 'BODY'
const BODY_OFFSET = new AsyncFunction(...RUNTIME_GLOBALS, BODY_MARKER).toString().indexOf(BODY_MARKER) + 1

export function readScript(name) {
  return readFileSync(join(WORKFLOWS_DIR, `${name}.js`), 'utf8')
}

export function compileScript(name) {
  return compileWorkflowFile(join(WORKFLOWS_DIR, `${name}.js`))
}

export function compileWorkflowFile(file) {
  const source = readFileSync(file, 'utf8')
  if (!source.startsWith(META_EXPORT)) throw new Error(`${file} must begin with export const meta`)
  const sameLengthBody = ' '.repeat('export '.length) + source.slice('export '.length)
  const sourceUrl = `${pathToFileURL(file).href}#keel-prefix=${BODY_OFFSET}`
  return new AsyncFunction(...RUNTIME_GLOBALS, `${sameLengthBody}\n//# sourceURL=${sourceUrl}`)
}

export function extractMetaText(source) {
  const start = source.indexOf('{')
  const end = source.indexOf('\n}\n')
  return source.slice(start, end + 2)
}

export function isPureLiteral(text) {
  if (text.includes('`') || text.includes('...')) return false
  const withoutStrings = text.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, '""')
  const withoutKeys = withoutStrings.replace(/[A-Za-z_$][\w$]*\s*:/g, '"":')
  const withoutValues = withoutKeys.replace(/""|-?\d+(?:\.\d+)?|\btrue\b|\bfalse\b|\bnull\b/g, '')
  return /^[\s{}[\],:]*$/.test(withoutValues)
}

const PLUGIN_NAMESPACE = 'keel:'

export function createRuntime({ respond, workflowImpl, install = 'plugin' } = {}) {
  const record = { agents: [], logs: [], phases: [], workflows: [], unnamedModelOrEffort: [], unresolved: [] }
  const installedName = (name) => {
    const prefixed = name.startsWith(PLUGIN_NAMESPACE)
    if (install === 'plugin' && prefixed) return name.slice(PLUGIN_NAMESPACE.length)
    if (install === 'link' && !prefixed) return name
    record.unresolved.push(name)
    return null
  }
  const agent = async (prompt, opts = {}) => {
    if (opts.agentType !== undefined && installedName(opts.agentType) === null) throw new Error(`agent({agentType}): agent type '${opts.agentType}' not found.`)
    record.agents.push({ prompt, opts })
    if (typeof opts.model !== 'string' || !opts.model || typeof opts.effort !== 'string' || !opts.effort) record.unnamedModelOrEffort.push(opts.label)
    return respond(prompt, opts)
  }
  const parallel = (thunks) => Promise.all(thunks.map((thunk) => Promise.resolve().then(thunk).catch(() => null)))
  const pipeline = (items, ...stages) => Promise.all(items.map((item, index) => runStages(item, index, stages)))
  const phase = (title) => { record.phases.push(title) }
  const log = (message) => { record.logs.push(message) }
  const globals = { agent, parallel, pipeline, phase, log }
  const workflow = async (name, childArgs) => {
    const file = installedName(name)
    if (file === null) throw new Error(`workflow('${name}'): no workflow with that name.`)
    record.workflows.push({ name, args: childArgs })
    if (workflowImpl) return workflowImpl(name, childArgs)
    return compileScript(file)(childArgs, agent, parallel, pipeline, phase, log, rejectNestedWorkflow)
  }
  const run = (name, scriptArgs) => compileScript(name)(scriptArgs, agent, parallel, pipeline, phase, log, workflow)
  return { run, record, globals }
}

async function runStages(item, index, stages) {
  let previous = item
  try {
    for (const stage of stages) previous = await stage(previous, item, index)
    return previous
  } catch (e) {
    return null
  }
}

function rejectNestedWorkflow() {
  throw new Error('workflow() nesting is one level only')
}

export function reportBetweenMarkers(prompt) {
  const start = prompt.indexOf(`${REPORT_START}\n`)
  const end = prompt.lastIndexOf(`\n${REPORT_END}`)
  if (start < 0 || end < 0) throw new Error('reporter prompt has no report markers')
  return prompt.slice(start + REPORT_START.length + 1, end)
}

export function cleanRuleChecksNotes(prompt) {
  const repoCount = (prompt.match(/ --repo '/g) || []).length
  return Array.from({ length: repoCount }, () => CLEAN_RULE_CHECKS_SUMMARY).join('\n')
}

export const CLEAN_RULE_CHECKS_SUMMARY = 'summary repos=1 scanned_lines=3 signals=0 unscanned=none blocked=none'

export function evidenceLines(message) {
  return message.split('\n').filter((line) => line.startsWith('KEEL-EVIDENCE: '))
}

export function parseEvidenceLine(line) {
  return JSON.parse(line.slice('KEEL-EVIDENCE: '.length))
}

export function preparedLine({ repoRoot = '/work/app', reviewBase = SHA_A, head = null, snapshotTree = SHA_B, diffStat = ' 2 files changed, 5 insertions(+)' } = {}) {
  return JSON.stringify({ repo_root: repoRoot, review_base: reviewBase, head, snapshot_tree: snapshotTree, diff_stat: diffStat })
}

export function preparePromptCommands(prompt) {
  const lines = prompt.split('\n')
  const commands = { diffs: [], runId: null, lenses: null, riskClass: null, needsFixesRounds: null }
  lines.forEach((line, i) => {
    const next = lines[i + 1]
    if (/^diff \d+:$/.test(line)) commands.diffs.push(next)
    if (line === 'run id:') commands.runId = next
    if (line === 'lenses:') commands.lenses = next
    if (line === 'risk class:') commands.riskClass = next
    if (line === 'needs fixes rounds:') commands.needsFixesRounds = next
  })
  return commands
}

export function createSandbox() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'keel-workflows-')))
  const dataDir = join(root, 'data')
  const env = {
    PATH: `${join(dataDir, 'bin')}${delimiter}${process.env.PATH}`,
    KEEL_DATA_DIR: dataDir,
    HOME: join(root, 'home'),
    GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
  }
  if (!env.KEEL_DATA_DIR.startsWith(root)) throw new Error('KEEL_DATA_DIR escaped the sandbox')
  mkdirSync(env.HOME, { recursive: true })
  mkdirSync(join(dataDir, 'bin'), { recursive: true })
  mkdirSync(join(dataDir, 'workflows'), { recursive: true })
  writeFileSync(env.GIT_CONFIG_GLOBAL, '[user]\n\tname = Test\n\temail = test@example.invalid\n[init]\n\tdefaultBranch = main\n')
  writeKeelSnapshotStub(join(dataDir, 'bin', 'keel'), dataDir)
  copyFileSync(join(WORKFLOWS_DIR, 'review-lenses.json'), join(dataDir, 'workflows', 'review-lenses.json'))
  mkdirSync(join(dataDir, 'skills'), { recursive: true })
  symlinkSync(join(KEEL_HOME, 'skills', 'writing-readable-code'), join(dataDir, 'skills', 'writing-readable-code'))
  const git = (repo, ...gitArgs) => execFileSync('git', ['-C', repo, ...gitArgs], { env, encoding: 'utf8' }).trim()
  const bash = (command) => execFileSync('bash', ['-c', command], { env, encoding: 'utf8' }).trim()
  return { root, env, git, bash }
}

function writeKeelSnapshotStub(path, home) {
  writeFileSync(path, `#!/bin/bash
set -e
[ "$1" = home ] && { echo '${home}'; exit 0; }
[ "$1" = precheck ] && exec '${join(KEEL_HOME, 'bin', 'keel')}' "$@"
[ "$1" = review ] && exec '${join(KEEL_HOME, 'bin', 'keel')}' "$@"
[ "$1" = snapshot ] || exit 2
root=$(git -C "$2" rev-parse --show-toplevel)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
index="$tmp/index"
GIT_INDEX_FILE="$index" git -C "$root" read-tree HEAD
GIT_INDEX_FILE="$index" git -C "$root" add -A
tree=$(GIT_INDEX_FILE="$index" git -C "$root" write-tree)
jq -cn --arg r "$root" --arg t "$tree" '{repo_root:$r, tree:$t}'
`)
  chmodSync(path, 0o755)
}
