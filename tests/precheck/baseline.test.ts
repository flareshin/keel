import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { performance } from "node:perf_hooks"
import { after, describe, it, mock } from "node:test"
import { GitError, snapshotTree } from "../../lib/evidence/gitcmd.ts"
import { baselineTimeoutSeconds, loadFactor, materializeTree, runBaseline } from "../../lib/precheck/baseline.ts"
import { afterAllEnd, parallelTestFiles } from "../../lib/precheck/parallel.ts"
import { runTestFile } from "../../lib/precheck/testfile.ts"
import { committedRepo, executedLineNumbers, writeFiles as write } from "./fixture.ts"

const EXECUTABLE_BITS = 0o111
const TIMEOUT_SECONDS = 60
const MISSING_TREE = "0".repeat(40)
const git = (directory: string, ...args: string[]): string => execFileSync("git", ["-C", directory, ...args]).toString().trim()

describe("precheck baseline", () => {
  const directories: string[] = []
  after(() => directories.forEach((directory) => rmSync(directory, { recursive: true, force: true })))
  const repo = (committed: Record<string, string>): string => {
    const root = committedRepo(committed)
    directories.push(root)
    return root
  }
  const materialized = (files: Record<string, string>): string => {
    const root = repo(files)
    const directory = materializeTree(root, snapshotTree(root))
    directories.push(directory)
    return directory
  }
  const passing = (name: string, body = "") => `import { it } from "node:test"\n${body}\nit("${name}", () => {})\n`

  it("materializeTree_checksOutTheSnapshotWithUncommittedEdits_andKeepsTheExecutableBit", () => {
    const root = repo({ "lib/a.ts": "export const a = 1\n", "bin/run": "#!/bin/bash\necho run\n" })
    chmodSync(join(root, "bin", "run"), 0o755)
    write(root, { "lib/a.ts": "export const a = 2\n", "lib/new.ts": "export const fresh = true\n" })
    const statusBefore = execFileSync("git", ["-C", root, "status", "--porcelain"]).toString()

    const directory = materializeTree(root, snapshotTree(root))
    directories.push(directory)

    assert.equal(readFileSync(join(directory, "lib", "a.ts"), "utf8"), "export const a = 2\n")
    assert.equal(readFileSync(join(directory, "lib", "new.ts"), "utf8"), "export const fresh = true\n")
    assert.notEqual(statSync(join(directory, "bin", "run")).mode & EXECUTABLE_BITS, 0)
    assert.equal(execFileSync("git", ["-C", root, "status", "--porcelain"]).toString(), statusBefore)
  })

  it("materializeTree_linksTheRepoDependencies_onlyWhenTheRepoHasThem", () => {
    const withDependencies = repo({ ".gitignore": "node_modules/\n", "node_modules/pkg/index.js": "export default 1\n" })
    const withoutDependencies = repo({ "lib/a.ts": "export const a = 1\n" })

    const linked = materializeTree(withDependencies, snapshotTree(withDependencies))
    const bare = materializeTree(withoutDependencies, snapshotTree(withoutDependencies))
    directories.push(linked, bare)

    assert.ok(lstatSync(join(linked, "node_modules")).isSymbolicLink())
    assert.equal(readlinkSync(join(linked, "node_modules")), join(withDependencies, "node_modules"))
    assert.equal(readdirSync(bare).includes("node_modules"), false)
  })

  it("materializeTree_makesACleanGitCheckoutOfTheSnapshotOnTopOfTheRepoHead", async () => {
    const root = repo({ ".gitignore": "node_modules/\n", "node_modules/pkg/index.js": "export default 1\n", "lib/a.ts": "export const a = 1\n" })
    write(root, { "lib/a.ts": "export const a = 2\n" })

    const directory = materializeTree(root, snapshotTree(root))
    directories.push(directory)
    write(directory, {
      "tests/top.test.ts": passing("top", "import assert from 'node:assert/strict'\nimport { execFileSync } from 'node:child_process'\nassert.equal(execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim(), process.cwd())"),
    })
    const baseline = await runBaseline(directory, ["tests/top.test.ts"], TIMEOUT_SECONDS)

    assert.equal(baseline.outcome, "green")
    assert.equal(git(directory, "rev-parse", "HEAD^"), git(root, "rev-parse", "HEAD"))
    assert.equal(git(directory, "show", "HEAD:lib/a.ts"), "export const a = 2")
    assert.equal(git(directory, "status", "--porcelain", "--", ".", ":!tests/top.test.ts"), "")
  })

  it("materializeTree_keepsEveryRemoteOfTheRepo_soAHookRunInTheCheckoutResolvesThePushTarget", () => {
    const root = repo({ "lib/a.ts": "export const a = 1\n" })
    git(root, "remote", "add", "origin", "https://example.test/owner/repo.git")
    git(root, "remote", "set-url", "--add", "--push", "origin", "https://push.example.test/owner/repo.git")
    git(root, "remote", "add", "upstream", "/srv/mirror.git")

    const directory = materializeTree(root, snapshotTree(root))
    directories.push(directory)

    assert.equal(git(directory, "remote", "get-url", "origin"), "https://example.test/owner/repo.git")
    assert.equal(git(directory, "remote", "get-url", "--push", "origin"), "https://push.example.test/owner/repo.git")
    assert.equal(git(directory, "remote", "get-url", "upstream"), "/srv/mirror.git")
    assert.equal(git(directory, "status", "--porcelain"), "")
  })

  it("materializeTree_copiesAValuelessRemoteKey_asTheTrueItMeansToGit", () => {
    const root = repo({ "lib/a.ts": "export const a = 1\n" })
    git(root, "remote", "add", "origin", "https://example.test/owner/repo.git")
    appendFileSync(join(root, ".git", "config"), '[remote "origin"]\n\tmirror\n')

    const directory = materializeTree(root, snapshotTree(root))
    directories.push(directory)

    assert.equal(git(directory, "config", "--type=bool", "remote.origin.mirror"), "true")
    assert.equal(git(directory, "remote", "get-url", "origin"), "https://example.test/owner/repo.git")
  })

  it("materializeTree_copiesOnlyTheRepoOwnRemoteKeys_soAGlobalPushUrlIsNotDoubled", () => {
    const root = repo({ "lib/a.ts": "export const a = 1\n" })
    git(root, "remote", "add", "origin", "https://example.test/owner/repo.git")
    const home = mkdtempSync(join(tmpdir(), "precheck-home-"))
    directories.push(home)
    writeFileSync(join(home, "gitconfig"), '[remote "origin"]\n\tpushurl = https://global.example.test/owner/repo.git\n')
    process.env.GIT_CONFIG_GLOBAL = join(home, "gitconfig")
    try {
      const directory = materializeTree(root, snapshotTree(root))
      directories.push(directory)

      assert.equal(git(directory, "remote", "get-url", "--push", "--all", "origin"), "https://global.example.test/owner/repo.git")
    } finally {
      delete process.env.GIT_CONFIG_GLOBAL
    }
  })

  it("materializeTree_anchorsARelativePathRemote_atTheRepo_soItNamesTheSameDirectory", () => {
    const root = repo({ "lib/a.ts": "export const a = 1\n" })
    git(root, "remote", "add", "origin", "../mirror.git")
    git(root, "remote", "set-url", "--add", "--push", "origin", "../push.git")
    git(root, "remote", "add", "web", "https://example.test/owner/repo.git")
    git(root, "remote", "add", "ssh", "git@example.test:owner/repo.git")
    git(root, "remote", "add", "home", "~/mirror.git")

    const directory = materializeTree(root, snapshotTree(root))
    directories.push(directory)

    assert.equal(git(directory, "remote", "get-url", "origin"), join(dirname(root), "mirror.git"))
    assert.equal(git(directory, "remote", "get-url", "--push", "origin"), join(dirname(root), "push.git"))
    assert.equal(git(directory, "config", "remote.home.url"), "~/mirror.git")
    assert.equal(git(directory, "remote", "get-url", "web"), "https://example.test/owner/repo.git")
    assert.equal(git(directory, "remote", "get-url", "ssh"), "git@example.test:owner/repo.git")
  })

  it("materializeTree_copiesARemoteThatTheRepoConfigIncludes", () => {
    const root = repo({ "lib/a.ts": "export const a = 1\n" })
    const included = mkdtempSync(join(tmpdir(), "precheck-include-"))
    directories.push(included)
    writeFileSync(join(included, "remotes"), '[remote "origin"]\n\turl = https://example.test/included.git\n')
    git(root, "config", "--local", "include.path", join(included, "remotes"))

    const directory = materializeTree(root, snapshotTree(root))
    directories.push(directory)

    assert.equal(git(directory, "remote", "get-url", "origin"), "https://example.test/included.git")
  })

  it("materializeTree_leavesTheCheckoutWithoutRemotes_whenTheRepoHasNone", () => {
    const directory = materialized({ "lib/a.ts": "export const a = 1\n" })

    assert.equal(git(directory, "remote"), "")
  })

  it("materializeTree_ignoresTheUsersInitTemplate_andStillLeavesACleanCheckout", () => {
    const root = repo({ ".gitignore": "node_modules/\n", "node_modules/pkg/index.js": "export default 1\n" })
    const template = mkdtempSync(join(tmpdir(), "precheck-template-"))
    directories.push(template)
    write(template, { "hooks/post-checkout": "#!/bin/sh\ntouch hook-ran\n" })
    chmodSync(join(template, "hooks", "post-checkout"), 0o755)
    const config = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "init.templateDir", GIT_CONFIG_VALUE_0: template }
    Object.assign(process.env, config)
    try {
      const directory = materializeTree(root, snapshotTree(root))
      directories.push(directory)

      assert.equal(existsSync(join(directory, ".git", "hooks", "post-checkout")), false)
      assert.equal(git(directory, "status", "--porcelain"), "")
    } finally {
      Object.keys(config).forEach((key) => delete process.env[key])
    }
  })

  it("materializeTree_removesItsDirectoryWhenTheCheckoutFails", () => {
    const root = repo({ "lib/a.ts": "export const a = 1\n" })
    const temporary = mkdtempSync(join(tmpdir(), "precheck-tmpdir-"))
    directories.push(temporary)
    const previous = process.env.TMPDIR
    process.env.TMPDIR = temporary
    try {
      assert.throws(() => materializeTree(root, MISSING_TREE), GitError)
    } finally {
      if (previous === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = previous
    }

    assert.deepEqual(readdirSync(temporary), [])
  })

  it("runBaseline_recordsPassesDurationAndTheLinesEachTestFileRan", async () => {
    const directory = materialized({
      "lib/a.ts": "export function pick(flag: boolean): number {\n  if (flag) return 1\n  return 2\n}\n",
      "tests/a.test.ts": passing("picks", "import { pick } from '../lib/a.ts'\npick(true)"),
    })

    const baseline = await runBaseline(directory, ["tests/a.test.ts"], TIMEOUT_SECONDS)

    assert.equal(baseline.outcome, "green")
    const [file] = baseline.files
    assert.equal(file?.test, "tests/a.test.ts")
    assert.equal(file?.passed, 1)
    assert.ok((file?.durationMs ?? 0) > 0)
    assert.ok(file?.coverage.seen.has("lib/a.ts"))
    assert.deepEqual(executedLineNumbers(join(directory, "lib", "a.ts"), file?.coverage.executedSpans.get("lib/a.ts") ?? []), [1, 2, 4])
  })

  it("runBaseline_keepsEachTestFilesCoverageApart", async () => {
    const directory = materialized({
      "lib/a.ts": "export const a = () => 1\n",
      "lib/b.ts": "export const b = () => 2\n",
      "tests/a.test.ts": passing("a", "import { a } from '../lib/a.ts'\na()"),
      "tests/b.test.ts": passing("b", "import { b } from '../lib/b.ts'\nb()"),
    })

    const baseline = await runBaseline(directory, ["tests/a.test.ts", "tests/b.test.ts"], TIMEOUT_SECONDS)

    assert.equal(baseline.outcome, "green")
    assert.deepEqual(baseline.files.map((file) => [file.test, file.coverage.seen.has("lib/a.ts"), file.coverage.seen.has("lib/b.ts")]), [
      ["tests/a.test.ts", true, false],
      ["tests/b.test.ts", false, true],
    ])
  })

  it("runBaseline_recordsTheLoadFactorSampledJustBeforeEachTestFile", async () => {
    const directory = materialized({
      "lib/a.ts": "export const a = () => 1\n",
      "tests/a.test.ts": passing("a", "import { a } from '../lib/a.ts'\na()"),
      "tests/b.test.ts": passing("b", "import { a } from '../lib/a.ts'\na()"),
    })
    const sampled = [2, 5]

    const baseline = await runBaseline(directory, ["tests/a.test.ts", "tests/b.test.ts"], TIMEOUT_SECONDS, () => sampled.shift()!)

    assert.equal(baseline.outcome, "green")
    assert.deepEqual(baseline.files.map((file) => [file.test, file.loadFactor]), [["tests/a.test.ts", 2], ["tests/b.test.ts", 5]])
  })

  it("runBaseline_stopsStartingFilesOnceTheBudgetIsSpent_andListsTheRestAsNotRun", async () => {
    const directory = materialized({
      "tests/a.test.ts": passing("a"),
      "tests/b.test.ts": passing("b", "import { writeFileSync } from 'node:fs'\nwriteFileSync('ran-after-budget', '')"),
      "tests/c.test.ts": passing("c"),
    })

    const baseline = await runBaseline(directory, ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts"], TIMEOUT_SECONDS, () => 1, 0)

    assert.equal(baseline.outcome, "green")
    assert.deepEqual(baseline.files.map((file) => file.test), ["tests/a.test.ts"])
    assert.deepEqual(baseline.notRun, ["tests/b.test.ts", "tests/c.test.ts"])
    assert.equal(existsSync(join(directory, "ran-after-budget")), false)
  })

  it("runBaseline_listsNothingAsNotRun_whenEveryFileFitsTheBudget", async () => {
    const directory = materialized({ "tests/a.test.ts": passing("a") })

    const baseline = await runBaseline(directory, ["tests/a.test.ts"], TIMEOUT_SECONDS)

    assert.equal(baseline.outcome, "green")
    assert.deepEqual(baseline.notRun, [])
  })

  it("runBaseline_widensAFilesLimit_whenTheHostGotBusierSinceTheFirstFile", async () => {
    const slow = "import { it } from 'node:test'\nit('waits', () => new Promise((resolve) => setTimeout(resolve, 6000)))\n"
    const directory = materialized({ "tests/a.test.ts": passing("a"), "tests/slow.test.ts": slow })
    const sampled = [1, 4]

    const baseline = await runBaseline(directory, ["tests/a.test.ts", "tests/slow.test.ts"], 4, () => sampled.shift()!, undefined, 1)

    assert.equal(baseline.outcome, "green")
  })

  it("runBaseline_keepsAFilesLimit_whenTheHostGotQuieterSinceTheFirstFile", async () => {
    const slow = "import { it } from 'node:test'\nit('waits', () => new Promise((resolve) => setTimeout(resolve, 1500)))\n"
    const directory = materialized({ "tests/a.test.ts": passing("a"), "tests/slow.test.ts": slow })
    const sampled = [4, 1]

    const baseline = await runBaseline(directory, ["tests/a.test.ts", "tests/slow.test.ts"], 4, () => sampled.shift()!, undefined, 1)

    assert.equal(baseline.outcome, "green")
  })

  it("runBaseline_reportsTheBudget_andListsTheRest_whenItRunsOutBeforeAnyFilePassed", async () => {
    const directory = materialized({
      "tests/skip.test.ts": "import { it } from 'node:test'\nit('later', { skip: true }, () => {})\n",
      "tests/a.test.ts": passing("a"),
    })

    const baseline = await runBaseline(directory, ["tests/skip.test.ts", "tests/a.test.ts"], TIMEOUT_SECONDS, () => 1, 0)

    assert.deepEqual(baseline, { outcome: "budget", notRun: ["tests/a.test.ts"] })
  })

  it("runBaseline_keepsWhatTheTestFilePrinted_whenItTimesOut", async () => {
    const directory = materialized({
      "tests/slow.test.ts": "import { it } from 'node:test'\nit('prints then waits', () => { console.log('CHILD-OUTPUT-MARKER'); console.error('CHILD-ERROR-MARKER'); return new Promise((resolve) => setTimeout(resolve, 30000)) })\n",
    })

    const baseline = await runBaseline(directory, ["tests/slow.test.ts"], 2, () => 1)

    assert.equal(baseline.outcome, "timeout")
    assert.match(baseline.output, /CHILD-OUTPUT-MARKER/)
    assert.match(baseline.output, /CHILD-ERROR-MARKER/)
    assert.match(baseline.output, /timed out after 2 seconds/)
  })

  it("runTestFile_keepsTheRunnersStderr_whenItTimesOut", async () => {
    const directory = materialized({
      "noisy.cjs": "process.stderr.write('RUNNER-STDERR-MARKER\\n')\n",
      "tests/slow.test.ts": "import { it } from 'node:test'\nit('waits', () => new Promise((resolve) => setTimeout(resolve, 30000)))\n",
    })

    const run = await runTestFile(directory, "tests/slow.test.ts", 2, { NODE_OPTIONS: "--require ./noisy.cjs" })

    assert.equal(run.outcome, "timeout")
    assert.match(run.output, /^RUNNER-STDERR-MARKER$/m)
  })

  it("runBaseline_reportsTheWidenedLimit_whenAFileOutrunsIt", async () => {
    const slow = "import { it } from 'node:test'\nit('waits', () => new Promise((resolve) => setTimeout(resolve, 30000)))\n"
    const directory = materialized({ "tests/a.test.ts": passing("a"), "tests/slow.test.ts": slow })
    const sampled = [1, 2]

    const baseline = await runBaseline(directory, ["tests/a.test.ts", "tests/slow.test.ts"], 4, () => sampled.shift()!, undefined, 1)

    assert.equal(baseline.outcome, "timeout")
    assert.equal(baseline.timeoutSeconds, 8)
  })

  it("loadFactor_isLoadPerCpu_neverBelow1_andCappedAt8", () => {
    assert.equal(loadFactor(0.5, 12), 1)
    assert.equal(loadFactor(12, 12), 1)
    assert.equal(loadFactor(27, 12), 2.25)
    assert.equal(loadFactor(57, 12), 4.75)
    assert.equal(loadFactor(96, 12), 8)
    assert.equal(loadFactor(187, 12), 8)
  })

  it("runBaseline_seesLinesRunInsideAChildProcessTheTestSpawns", async () => {
    const directory = materialized({
      "hooks/guard.ts": "console.log('guarded')\n",
      "tests/guard.test.ts": passing("spawns", "import { execFileSync } from 'node:child_process'\nexecFileSync(process.execPath, ['hooks/guard.ts'])"),
    })

    const baseline = await runBaseline(directory, ["tests/guard.test.ts"], TIMEOUT_SECONDS)

    assert.equal(baseline.outcome, "green")
    assert.ok(baseline.files[0]?.coverage.seen.has("hooks/guard.ts"))
  })

  it("runBaseline_countsPassesButNotSkips", async () => {
    const directory = materialized({
      "tests/a.test.ts": "import { it } from 'node:test'\nit('one', () => {})\nit('two', () => {})\nit('later', { skip: true }, () => {})\nconsole.log('# pass 9')\n",
    })

    const baseline = await runBaseline(directory, ["tests/a.test.ts"], TIMEOUT_SECONDS)

    assert.equal(baseline.outcome, "green")
    assert.equal(baseline.files[0]?.passed, 2)
  })

  it("runBaseline_stopsAtTheFirstRedFile", async () => {
    const directory = materialized({
      "tests/a.test.ts": "import { it } from 'node:test'\nit('breaks', () => { throw new Error('red baseline') })\n",
      "tests/b.test.ts": passing("fine"),
      "tests/c.test.ts": passing("after", "import { writeFileSync } from 'node:fs'\nwriteFileSync('ran-after-red', '')"),
    })

    const baseline = await runBaseline(directory, ["tests/b.test.ts", "tests/a.test.ts", "tests/c.test.ts"], TIMEOUT_SECONDS, undefined, undefined, 1)

    assert.equal(baseline.outcome, "red")
    assert.equal(baseline.test, "tests/a.test.ts")
    assert.match(baseline.output, /red baseline/u)
    assert.equal(existsSync(join(directory, "ran-after-red")), false)
  })

  const waitsFor = (own: string, other: string): string =>
    `import { existsSync, writeFileSync } from 'node:fs'\nimport { it } from 'node:test'\nit('meets ${other}', async () => { writeFileSync('${own}', ''); const end = Date.now() + 20000; while (!existsSync('${other}')) { if (Date.now() > end) throw new Error('never met ${other}'); await new Promise((resolve) => setTimeout(resolve, 20)) } })\n`

  it("runBaseline_runsTestFilesAtTheSameTime_andKeepsTheirOrder", async () => {
    const directory = materialized({ "tests/a.test.ts": waitsFor("a-here", "b-here"), "tests/b.test.ts": waitsFor("b-here", "a-here"), "tests/c.test.ts": passing("c") })

    const baseline = await runBaseline(directory, ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts"], TIMEOUT_SECONDS, undefined, undefined, 2)

    assert.equal(baseline.outcome, "green")
    assert.deepEqual(baseline.files.map((file) => file.test), ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts"])
  })

  it("runBaseline_startsNoFurtherFileAfterARedOne_whenFilesRunAtTheSameTime", async () => {
    const outside = mkdtempSync(join(tmpdir(), "keel-precheck-marker-"))
    directories.push(outside)
    const marker = join(outside, "ran-after-red")
    const directory = materialized({
      "tests/red.test.ts": "import { it } from 'node:test'\nit('breaks', () => { throw new Error('red baseline') })\n",
      "tests/slow.test.ts": "import { it } from 'node:test'\nit('waits', () => new Promise((resolve) => setTimeout(resolve, 4000)))\n",
      "tests/late.test.ts": passing("late", `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, '')`),
    })

    const baseline = await runBaseline(directory, ["tests/slow.test.ts", "tests/red.test.ts", "tests/late.test.ts"], TIMEOUT_SECONDS, undefined, undefined, 2)

    assert.equal(baseline.outcome, "red")
    assert.equal(baseline.test, "tests/red.test.ts")
    assert.equal(existsSync(marker), false)
  })

  it("afterAllEnd_rethrowsAFailure_onlyAfterTheOthersEnded", async () => {
    let otherEnded = false
    const other = new Promise<void>((resolve) => setTimeout(() => { otherEnded = true; resolve() }, 100))

    await assert.rejects(afterAllEnd([Promise.reject(new Error("spawn failed")), other]), /spawn failed/u)

    assert.equal(otherEnded, true)
  })

  it("runBaseline_isGreen_whenFilesFailOnlyBecauseTheyRanAtTheSameTime", async () => {
    const holdsScratch = "import { mkdirSync, rmdirSync } from 'node:fs'\nimport { it } from 'node:test'\nit('holds scratch', async () => { mkdirSync('scratch'); await new Promise((resolve) => setTimeout(resolve, 3000)); rmdirSync('scratch') })\n"
    const tests = ["tests/a.test.ts", "tests/b.test.ts"]
    const directory = materialized({ "tests/a.test.ts": holdsScratch, "tests/b.test.ts": holdsScratch })

    const baseline = await runBaseline(directory, tests, TIMEOUT_SECONDS, undefined, undefined, 2)

    assert.equal(baseline.outcome, "green")
    assert.deepEqual(baseline.files.map((file) => file.test), tests)
  })

  it("runBaseline_isGreen_whenACollisionLeavesFilesAndGitStateBehind", async () => {
    const leavesStateWhenItFails = (own: string): string =>
      `import assert from 'node:assert/strict'\nimport { execFileSync } from 'node:child_process'\nimport { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'\nimport { it } from 'node:test'\nit('owns shared', async () => { assert.equal(existsSync('.git/left-behind'), false); assert.equal(readFileSync('tracked.txt', 'utf8'), 'committed'); assert.ok(existsSync('node_modules/pkg/index.js')); mkdirSync('scratch-${own}'); writeFileSync('shared', '${own}'); await new Promise((resolve) => setTimeout(resolve, 3000)); if (readFileSync('shared', 'utf8') !== '${own}') { writeFileSync('tracked.txt', 'changed'); writeFileSync('.git/left-behind', ''); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'left behind']); throw new Error('collided') } rmdirSync('scratch-${own}') })\n`
    const tests = ["tests/a.test.ts", "tests/b.test.ts"]
    const root = repo({ ".gitignore": "node_modules/\nscratch-*\n", "node_modules/pkg/index.js": "export default 1\n", "tracked.txt": "committed", "tests/a.test.ts": leavesStateWhenItFails("a"), "tests/b.test.ts": leavesStateWhenItFails("b") })
    const directory = materializeTree(root, snapshotTree(root))
    directories.push(directory)
    const head = git(directory, "rev-parse", "HEAD")

    const baseline = await runBaseline(directory, tests, TIMEOUT_SECONDS, undefined, undefined, 2)

    assert.equal(baseline.outcome, "green")
    assert.deepEqual(baseline.files.map((file) => file.test), tests)
    assert.equal(git(directory, "rev-parse", "HEAD"), head)
  })

  it("runBaseline_isGreen_whenAFileTimesOutOnlyBesideAnother", async () => {
    const directory = materialized({
      "tests/a.test.ts": "import { rmSync, writeFileSync } from 'node:fs'\nimport { it } from 'node:test'\nit('holds the lock', async () => { writeFileSync('lock', ''); await new Promise((resolve) => setTimeout(resolve, 4000)); rmSync('lock') })\n",
      "tests/b.test.ts": "import { existsSync } from 'node:fs'\nimport { it } from 'node:test'\nit('hangs once it meets the lock', async () => { const end = Date.now() + 2000; while (Date.now() < end) { if (existsSync('lock')) await new Promise((resolve) => setTimeout(resolve, 60000)); await new Promise((resolve) => setTimeout(resolve, 20)) } })\n",
    })
    const tests = ["tests/a.test.ts", "tests/b.test.ts"]

    const baseline = await runBaseline(directory, tests, 12, () => 1, undefined, 2)

    assert.equal(baseline.outcome, "green")
    assert.deepEqual(baseline.files.map((file) => file.test), tests)
  })

  it("runBaseline_runsASingleRedFileOnce_howeverManyFilesMayRunAtOnce", async () => {
    const outside = mkdtempSync(join(tmpdir(), "keel-precheck-marker-"))
    directories.push(outside)
    const runs = join(outside, "runs")
    const directory = materialized({ "tests/red.test.ts": `import { appendFileSync } from 'node:fs'\nimport { it } from 'node:test'\nit('breaks', () => { appendFileSync(${JSON.stringify(runs)}, 'x'); throw new Error('red baseline') })\n` })

    const baseline = await runBaseline(directory, ["tests/red.test.ts"], TIMEOUT_SECONDS, undefined, undefined, 4)

    assert.equal(baseline.outcome, "red")
    assert.equal(readFileSync(runs, "utf8"), "x")
  })

  it("runBaseline_leavesNoSavedCheckoutBehind_whenSavingFails", async () => {
    const directory = materialized({ "tests/a.test.ts": passing("a"), "tests/b.test.ts": passing("b") })
    const unreadable = join(directory, ".git", "unreadable")
    writeFileSync(unreadable, "")
    chmodSync(unreadable, 0o000)
    const scratch = mkdtempSync(join(tmpdir(), "keel-precheck-tmp-"))
    directories.push(scratch)
    const before = process.env.TMPDIR
    process.env.TMPDIR = scratch
    try {
      await assert.rejects(runBaseline(directory, ["tests/a.test.ts", "tests/b.test.ts"], TIMEOUT_SECONDS, undefined, undefined, 2), /EACCES/u)
    } finally {
      if (before === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = before
    }

    assert.deepEqual(readdirSync(scratch), [])
  })

  it("runBaseline_givesTheOneByOneRunTheWholeBudget_afterACollision", async () => {
    const holdsScratch = "import { mkdirSync, rmdirSync } from 'node:fs'\nimport { it } from 'node:test'\nit('holds scratch', async () => { mkdirSync('scratch'); await new Promise((resolve) => setTimeout(resolve, 3000)); rmdirSync('scratch') })\n"
    const directory = materialized({ "tests/a.test.ts": holdsScratch, "tests/b.test.ts": holdsScratch })
    const budgetMs = 600_000
    const realNow = performance.now.bind(performance)
    let skipped = 0
    let samples = 0
    const clock = mock.method(performance, "now", () => realNow() + skipped)
    const spendsTheBudgetInTheFirstAttempt = (): number => {
      if (++samples === 2) skipped = budgetMs
      return 1
    }

    const baseline = await runBaseline(directory, ["tests/a.test.ts", "tests/b.test.ts"], TIMEOUT_SECONDS, spendsTheBudgetInTheFirstAttempt, budgetMs, 2).finally(() => clock.mock.restore())

    assert.equal(baseline.outcome, "green")
    assert.deepEqual(baseline.notRun, [])
  })

  it("runBaseline_runsAsManyFilesAtOnceAsTheEnvironmentAsks_whenTheCallerNamesNoNumber", async () => {
    const before = process.env.KEEL_PRECHECK_PARALLEL_FILES
    process.env.KEEL_PRECHECK_PARALLEL_FILES = "2"
    try {
      const directory = materialized({ "tests/a.test.ts": waitsFor("a-here", "b-here"), "tests/b.test.ts": waitsFor("b-here", "a-here") })

      const baseline = await runBaseline(directory, ["tests/a.test.ts", "tests/b.test.ts"], TIMEOUT_SECONDS)

      assert.equal(baseline.outcome, "green")
    } finally {
      if (before === undefined) delete process.env.KEEL_PRECHECK_PARALLEL_FILES
      else process.env.KEEL_PRECHECK_PARALLEL_FILES = before
    }
  })

  it("runBaseline_rejects_onlyAfterTheOtherRunningFileEnded_andStartsNoFurtherFile", async () => {
    const directory = materialized({
      "tests/slow.test.ts": "import { writeFileSync } from 'node:fs'\nimport { it } from 'node:test'\nit('waits', async () => { await new Promise((resolve) => setTimeout(resolve, 1500)); writeFileSync('slow-ended', '') })\n",
      "tests/b.test.ts": passing("b"),
      "tests/late.test.ts": passing("late", "import { writeFileSync } from 'node:fs'\nwriteFileSync('late-ran', '')"),
    })
    let samples = 0
    const failsOnTheSecond = (): number => {
      if (++samples === 2) throw new Error("no load figure")
      return 1
    }

    await assert.rejects(runBaseline(directory, ["tests/slow.test.ts", "tests/b.test.ts", "tests/late.test.ts"], TIMEOUT_SECONDS, failsOnTheSecond, undefined, 2), /no load figure/u)

    assert.equal(existsSync(join(directory, "slow-ended")), true)
    assert.equal(existsSync(join(directory, "late-ran")), false)
  })

  it("parallelTestFiles_isAThirdOfTheCpus_orOneOnABusyMachine_unlessAPositiveWholeNumberIsConfigured", () => {
    assert.equal(parallelTestFiles(12, 3, ""), 4)
    assert.equal(parallelTestFiles(2, 0, ""), 1)
    assert.equal(parallelTestFiles(12, 12, ""), 1)
    assert.equal(parallelTestFiles(12, 80, "2"), 2)
    assert.equal(parallelTestFiles(12, 3, "1"), 1)
    assert.equal(parallelTestFiles(12, 3, "0"), 4)
    assert.equal(parallelTestFiles(12, 3, "two"), 4)
  })

  it("runBaseline_setsAsideAFileWithNoPasses_andIsEmptyWhenNoFilePasses", async () => {
    const skipping = "import { describe, it } from 'node:test'\ndescribe('needs typescript', { skip: 'absent' }, () => { it('x', () => {}) })\n"
    const directory = materialized({ "tests/skip.test.ts": skipping, "tests/a.test.ts": passing("fine") })

    const mixed = await runBaseline(directory, ["tests/skip.test.ts", "tests/a.test.ts"], TIMEOUT_SECONDS)
    const onlySkipping = await runBaseline(directory, ["tests/skip.test.ts"], TIMEOUT_SECONDS)

    assert.equal(mixed.outcome, "green")
    assert.deepEqual(mixed.files.map((file) => file.test), ["tests/a.test.ts"])
    assert.deepEqual(mixed.withoutPasses, ["tests/skip.test.ts"])
    assert.equal(mixed.timeoutSeconds, TIMEOUT_SECONDS)
    assert.deepEqual(onlySkipping, { outcome: "empty" })
  })

  it("runBaseline_reportsATimeoutForAFileThatOutrunsTheLimit", async () => {
    const directory = materialized({
      "tests/slow.test.ts": "import { writeFileSync } from 'node:fs'\nimport { it } from 'node:test'\nit('waits', () => new Promise((resolve) => setTimeout(() => { writeFileSync('marker', ''); resolve() }, 2500)))\n",
    })

    const baseline = await runBaseline(directory, ["tests/slow.test.ts"], 1, () => 1)
    await new Promise((resolve) => setTimeout(resolve, 3500))

    assert.equal(baseline.outcome, "timeout")
    assert.equal(baseline.test, "tests/slow.test.ts")
    assert.equal(baseline.timeoutSeconds, 1)
    assert.equal(existsSync(join(directory, "marker")), false)
  })

  it("baselineTimeoutSeconds_keeps900sOnAnIdleHost_scalesWithLoadPerCpu_andCapsAt7200s", () => {
    assert.equal(baselineTimeoutSeconds(0.5, 12), 900)
    assert.equal(baselineTimeoutSeconds(12, 12), 900)
    assert.equal(baselineTimeoutSeconds(13, 12), 975)
    assert.equal(baselineTimeoutSeconds(24, 12), 1800)
    assert.equal(baselineTimeoutSeconds(96, 12), 7200)
    assert.equal(baselineTimeoutSeconds(147, 12), 7200)
  })

  it("baselineTimeoutSeconds_onAnIdleHost_outlastsHookParityUnderCoverage", () => {
    const hookParityUnderCoverageSeconds = 338
    assert.ok(baselineTimeoutSeconds(0, 12) >= 2 * hookParityUnderCoverageSeconds)
  })
})
