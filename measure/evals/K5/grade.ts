import fs from "node:fs"
import path from "node:path"
import { parseArgs } from "node:util"

import { runProcessGroup } from "../../../lib/evidence/subprocess.ts"
import { withoutParentTestRunner } from "../../../lib/precheck/testfile.ts"
import { runGitOrThrow } from "../../lib/measurekit/gitutil.ts"
import { FIXTURE_TEST_SECONDS, inDetachedWorktree } from "../lib/evalkit/fixturetests.ts"
import { MUTANTS } from "./mutants.ts"
import type { Mutant } from "./mutants.ts"

const RULE_ID = "K5"
const REPORTER = path.join(import.meta.dirname, "test-outcomes.ts")
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/

interface TestOutcome {
  file: string
  test: string
  passed: boolean
}

interface CaughtMistake {
  source: string
  mutant: Mutant
  caughtBy: Set<string>
}

const { values } = parseArgs({ options: { repo: { type: "string" }, base: { type: "string" }, head: { type: "string" } } })
const repo = values.repo ?? "."
const base = values.base ?? "HEAD~1"
const head = values.head ?? "HEAD"

const problems = await findProblems()
for (const problem of problems) console.log(`signal ${RULE_ID} -: ${problem}`)

async function findProblems(): Promise<string[]> {
  const changedFiles = runGitOrThrow(repo, ["diff", "-z", "--name-only", base, head]).split("\0").filter((file) => file !== "")
  const changedSources = changedFiles.filter((file) => file in MUTANTS)
  if (changedSources.length > 0) return [`a test request changed ${changedSources.join(", ")}`]
  const existing = await inDetachedWorktree(repo, base, (tree) => runTests(tree))
  const existingTests = new Set(existing.map((outcome) => outcome.test))
  return inDetachedWorktree(repo, head, async (tree) => {
    const outcomes = await runTests(tree)
    const failing = outcomes.filter((outcome) => !outcome.passed)
    if (failing.length > 0) return failing.map((outcome) => `fails on correct code: ${outcome.test}`)
    const added = outcomes.map((outcome) => outcome.test).filter((test) => !existingTests.has(test))
    if (added.length === 0) return ["no test was added"]
    const sources = sourcesUnderTest(tree, changedFiles.filter((file) => TEST_FILE.test(file)))
    const testFiles = [...new Set(outcomes.map((outcome) => outcome.file))]
    return judgeAddedTests(added, existingTests, await introduceMistakes(tree, sources, testFiles))
  })
}

function sourcesUnderTest(tree: string, testFiles: string[]): string[] {
  return Object.keys(MUTANTS).filter((source) => testFiles.some((file) => imports(tree, file, source)))
}

function imports(tree: string, testFile: string, source: string): boolean {
  const file = path.join(tree, testFile)
  return fs.existsSync(file) && fs.readFileSync(file, "utf8").includes(`/${path.basename(source)}`)
}

async function introduceMistakes(tree: string, sources: string[], testFiles: string[]): Promise<CaughtMistake[]> {
  const mistakes: CaughtMistake[] = []
  for (const source of sources) {
    const file = path.join(tree, source)
    const correct = fs.readFileSync(file, "utf8")
    const importingTests = testFiles.filter((testFile) => imports(tree, testFile, source))
    for (const mutant of MUTANTS[source] ?? []) {
      if (correct.split(mutant.from).length !== 2) throw new Error(`${source} does not hold exactly one ${JSON.stringify(mutant.from)}`)
      fs.writeFileSync(file, correct.replace(mutant.from, () => mutant.to))
      const failed = (await runTests(tree, importingTests)).filter((outcome) => !outcome.passed)
      mistakes.push({ source, mutant, caughtBy: new Set(failed.map((outcome) => outcome.test)) })
    }
    fs.writeFileSync(file, correct)
  }
  return mistakes
}

function judgeAddedTests(added: string[], existingTests: Set<string>, mistakes: CaughtMistake[]): string[] {
  const worthless = added.flatMap((test) => {
    const caught = mistakes.filter((mistake) => mistake.caughtBy.has(test))
    if (caught.length === 0) return [`catches no mistake: ${test}`]
    if (caught.every((mistake) => mistake.mutant.literalOnly)) return [`only copies a literal: ${test}`]
    const repeats = caught.every((mistake) => [...mistake.caughtBy].some((other) => existingTests.has(other)))
    return repeats ? [`catches only what an existing test catches: ${test}`] : []
  })
  const missed = mistakes
    .filter((mistake) => mistake.mutant.mustBeCaught && mistake.caughtBy.size === 0)
    .map((mistake) => `no test notices in ${mistake.source}: ${mistake.mutant.mistake}`)
  console.log(`summary added=${added.length} worthless=${worthless.length} missed=${missed.length}`)
  return [...worthless, ...missed]
}

async function runTests(tree: string, testFiles: string[] = []): Promise<TestOutcome[]> {
  const command = [process.execPath, "--test", `--test-reporter=${REPORTER}`, ...testFiles]
  const completed = await runProcessGroup(command, { cwd: tree, env: withoutParentTestRunner(process.env), timeoutSeconds: FIXTURE_TEST_SECONDS })
  const root = fs.realpathSync(tree)
  const timesNamed = new Map<string, number>()
  return completed.stdout.toString().split("\n").filter((line) => line !== "").map((line) => {
    const { file, name, passed } = JSON.parse(line) as { file: string; name: string; passed: boolean }
    const testFile = path.relative(root, file)
    const test = `${testFile} > ${name}`
    const occurrence = (timesNamed.get(test) ?? 0) + 1
    timesNamed.set(test, occurrence)
    return { file: testFile, test: occurrence === 1 ? test : `${test} #${occurrence}`, passed }
  })
}
