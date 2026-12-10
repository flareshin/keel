import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { afterEach, beforeEach, describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

import { graderCommit } from "../../measure/evals/lib/evalkit/grade.ts"
import { QUESTION_PROTOCOL } from "../../measure/evals/lib/evalkit/runner.ts"
import { skillCatalogSha256 } from "../../measure/evals/lib/evalkit/skillcatalog.ts"
import { ASK_EVENT, ASK_TEXT, EDIT_EVENT, MODEL, SKILL, EvalSandbox, caseRow, initEvent, readJson, readJsonl, resultEvent, toolUse } from "./eval_helpers.ts"
import type { RawRun } from "./eval_helpers.ts"
import { CHECKOUT, charterRow, readText } from "./helpers.ts"

const RUN_ONCE = ["--repeat", "1"]

describe("eval cli", () => {
  let box: EvalSandbox

  beforeEach(() => {
    box = new EvalSandbox()
  })
  afterEach(() => box.cleanup())

  const evalIds = (): string[] => box.evalLines().map((line) => line.eval_id)
  const linesOf = (evalId: string): any[] => box.evalLines().filter((line) => line.eval_id === evalId)

  it("fullRun_writesK4SuiteLineAndCaseLines_whenKeelIsLinked", () => {
    box.linkKeel()
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", "requested-model", ...RUN_ONCE)
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([report.eval_id, report.pass, report.written, report.model], ["K4", true, true, MODEL])
    const suite = linesOf("K4")
    const config = JSON.parse(fs.readFileSync(path.join(report.raw_dir, "config.json"), "utf8"))
    const fingerprint = { link_mode: "full", claude_md_sha256: config.claude_md_sha256, principles_md_sha256: null, skill_md_sha256: config.skill_md_sha256, session_context_sha256: null }
    const catalog = skillCatalogSha256(box.keel, box.data)
    assert.equal(config.skill_catalog_sha256, catalog)
    assert.deepEqual(suite, [{ ts: suite[0].ts, eval_id: "K4", rule_id: "K4", case: "suite train=2/2 holdout=2/2", pass: true, model: MODEL, run_ts: config.started_ts, ...fingerprint, skill_catalog_sha256: catalog }])
    assert.deepEqual([...new Set(linesOf("K4.case").map((line) => line.skill_catalog_sha256))], [catalog])
    assert.deepEqual(linesOf("K4.case").map((line) => [line.case, line.pass]), [["a1", true], ["c1", true], ["h1", true], ["h2", true]])
  })

  it("fullRun_writesTheK4SuiteLine_andFingerprintsThePluginFiles_underThePluginInstall", () => {
    box.installKeelPlugin()
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.deepEqual([completed.status, report.eval_id], [0, "K4"], completed.stderr)
    const config = readJson(path.join(report.raw_dir as string, "config.json"))
    assert.deepEqual([config.keel_live, config.link_mode, config.claude_md_sha256], [true, "plugin", null])
    assert.equal(config.skill_md_sha256, createHash("sha256").update("# skill\n").digest("hex"))
  })

  it("fullRun_fingerprintsAndInjectsTheFilesThePluginServes_notTheCheckoutTheEvalRunsFrom", () => {
    box.installKeelPlugin()
    const served = path.join(box.root, "served")
    const servedSkill = "---\nname: refining-requests\ndescription: The copy the plugin serves.\n---\n"
    box.write(`served/skills/${SKILL}/SKILL.md`, servedSkill)
    box.write("served/PRINCIPLES.md", "# Served principles\n")
    box.installPlugins([{ id: "keel@keel", installPath: path.join(box.root, "stale-cache"), readFromFolder: served }])
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.deepEqual([completed.status, report.eval_id], [0, "K4"], completed.stderr)
    const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex")
    const config = readJson(path.join(report.raw_dir, "config.json"))
    assert.deepEqual(
      [config.served_keel_root, config.principles_md_sha256, config.skill_md_sha256, config.session_context_sha256, config.skill_catalog_sha256],
      [served, sha256("# Served principles\n"), sha256(servedSkill), sha256("# Served principles\n"), skillCatalogSha256(served, box.data)],
    )
    assert.notEqual(config.skill_catalog_sha256, skillCatalogSha256(box.keel, box.data))
    const argv: string[] = box.stubCalls()[0].argv
    assert.equal(argv[argv.indexOf("--append-system-prompt") + 1], "# Served principles\n\n" + QUESTION_PROTOCOL)
  })

  it("fullRun_findsTheServedKeel_whenThePluginListAlsoHoldsABuiltinPluginWithoutAnInstallPath", () => {
    box.installKeelPlugin()
    box.write("stubs/plugins.json", JSON.stringify([
      { id: "cc-plugin-easel@builtin", version: "unknown", scope: "user", enabled: true },
      { id: "keel@keel", installPath: path.join(box.root, "stale-cache"), readFromFolder: box.keel },
    ]))
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 0, completed.stderr)
    const config = readJson(path.join(report.raw_dir, "config.json"))
    assert.deepEqual([report.eval_id, config.keel_live, config.served_keel_root], ["K4", true, box.keel])
  })

  it("run_exitsTwoBeforeAnyRun_whenThePluginListNamesKeelWithoutAFolder_underThePluginInstall", () => {
    box.installKeelPlugin()
    box.write("stubs/plugins.json", JSON.stringify([{ id: "keel@keel", version: "unknown" }]))
    box.seedSuite(box.askScenario(), box.editScenario())
    const completed = box.runEval("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 2, completed.stderr)
    assert.match(completed.stderr, /^eval: cannot find the folder the keel plugin is served from: keel@keel is listed without readFromFolder or installPath/m)
    assert.deepEqual([box.stubCalls().length, box.rawDirs().length], [0, 0])
  })

  it("fullRun_writesTheBaselineLine_whenThePluginListNamesNoKeel_underThePluginInstall", () => {
    box.installKeelPlugin()
    box.installPlugins([])
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 0, completed.stderr)
    const config = readJson(path.join(report.raw_dir, "config.json"))
    assert.deepEqual(
      [report.eval_id, config.keel_live, config.served_keel_root, config.principles_md_sha256, config.skill_md_sha256, config.session_context_sha256],
      ["K4-v1baseline", false, null, null, null, null],
    )
  })

  it("run_exitsTwoBeforeAnyRun_whenThePluginListCannotBeRead_underThePluginInstall", () => {
    box.installKeelPlugin()
    box.write("stubs/plugins.json", "{not json")
    box.seedSuite(box.askScenario(), box.editScenario())
    const completed = box.runEval("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 2, completed.stderr)
    assert.match(completed.stderr, /^eval: cannot find the folder the keel plugin is served from: plugin list output is not JSON/m)
    assert.deepEqual([box.stubCalls().length, box.rawDirs().length], [0, 0])
  })

  it("fullRun_appendsTheSessionStartHookTextBeforeTheQuestionProtocol_andFingerprintsIt_underThePluginInstall", () => {
    box.installKeelPlugin()
    box.write("overlay/PERSONAL.md", "## Owner\n")
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 0, completed.stderr)
    const hook = spawnSync(process.execPath, [path.join(CHECKOUT, "hooks", "principles", "principles.ts")], {
      input: JSON.stringify({ hook_event_name: "SessionStart" }), encoding: "utf8", env: box.env,
    })
    const hookText: string = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext
    assert.equal(hookText, "# Principles\n\n## Owner\n")
    const argv: string[] = box.stubCalls()[0].argv
    assert.equal(argv[argv.indexOf("--append-system-prompt") + 1], hookText + "\n" + QUESTION_PROTOCOL)
    const sessionContextSha = createHash("sha256").update(hookText).digest("hex")
    assert.equal(readJson(path.join(report.raw_dir, "config.json")).session_context_sha256, sessionContextSha)
    assert.deepEqual([...new Set(box.evalLines().map((line) => line.session_context_sha256))], [sessionContextSha])
  })

  it("fullRun_fingerprintsTheSessionContextItSent_whenPersonalMdChangesDuringTheRun", () => {
    box.installKeelPlugin()
    box.write("overlay/PERSONAL.md", "## Owner\n")
    const rewritesPersonal = box.scenario("ask-then-rewrite", {
      events: [initEvent(), ASK_EVENT, resultEvent(ASK_TEXT)], overwriteFiles: { [path.join(box.overlay, "PERSONAL.md")]: "## Owner changed mid-run\n" },
    })
    box.seedSuite(rewritesPersonal, box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 0, completed.stderr)
    const sentText = "# Principles\n\n## Owner\n"
    const appended = box.stubCalls().map((call) => call.argv[call.argv.indexOf("--append-system-prompt") + 1])
    assert.deepEqual([...new Set(appended)], [sentText + "\n" + QUESTION_PROTOCOL])
    const sentSha = createHash("sha256").update(sentText).digest("hex")
    assert.equal(readJson(path.join(report.raw_dir, "config.json")).session_context_sha256, sentSha)
    assert.deepEqual([...new Set(box.evalLines().map((line) => line.session_context_sha256))], [sentSha])
  })

  it("fullRun_appendsOnlyTheQuestionProtocol_andRecordsNoSessionContext_whenTheLinkedClaudeMdCarriesThePrinciples", () => {
    box.linkKeel()
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 0, completed.stderr)
    const argv: string[] = box.stubCalls()[0].argv
    assert.equal(argv[argv.indexOf("--append-system-prompt") + 1], QUESTION_PROTOCOL)
    assert.equal(readJson(path.join(report.raw_dir, "config.json")).session_context_sha256, null)
    assert.deepEqual([...new Set(box.evalLines().map((line) => line.session_context_sha256))], [null])
  })

  it("fullRun_pointsTheInjectedVaultAtAnEmptyDirOfItsOwnProcess_andRemovesItAfterTheRuns_whenTheOverlayDeclaresTheVaultRoot", () => {
    box.installKeelPlugin()
    box.write("overlay/PERSONAL.md", "## Vault: `~/notes/vault/`\n- read `~/notes/vault/` first\n")
    box.write("overlay/measure/evals/vault-root", "~/notes/vault/\n")
    box.write("tmp/keel-eval-empty-vault/Worklog/note.md", "written by another eval process\n")
    box.env["TMPDIR"] = path.join(box.root, "tmp")
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 0, completed.stderr)
    const argv: string[] = box.stubCalls()[0].argv
    const emptyVault = argv[argv.indexOf("--add-dir") + 1]!
    assert.match(emptyVault, new RegExp(`^${path.join(box.root, "tmp", "keel-eval-empty-vault-")}[0-9]+$`))
    const redirected = "# Principles\n\n## Vault: `" + emptyVault + "/`\n- read `" + emptyVault + "/` first\n"
    assert.equal(argv[argv.indexOf("--append-system-prompt") + 1], redirected + "\n" + QUESTION_PROTOCOL)
    const fingerprinted = "# Principles\n\n## Vault: `<keel-eval-empty-vault>/`\n- read `<keel-eval-empty-vault>/` first\n"
    assert.equal(readJson(path.join(report.raw_dir, "config.json")).session_context_sha256, createHash("sha256").update(fingerprinted).digest("hex"))
    assert.equal(fs.existsSync(emptyVault), false)
    assert.deepEqual(fs.readdirSync(path.join(box.root, "tmp", "keel-eval-empty-vault", "Worklog")), ["note.md"])
  })

  it("fullRun_removesItsEmptyVault_whenARunThrows", () => {
    box.installKeelPlugin()
    box.write("overlay/PERSONAL.md", "## Vault: `~/notes/vault/`\n")
    box.write("overlay/measure/evals/vault-root", "~/notes/vault/\n")
    fs.mkdirSync(path.join(box.root, "tmp"))
    box.env["TMPDIR"] = path.join(box.root, "tmp")
    const breaksTheRepo = box.scenario("breaks-repo", { events: [initEvent(), ASK_EVENT, resultEvent(ASK_TEXT)], writes: { ".git/HEAD": "not a ref\n" } })
    box.seedSuite(breaksTheRepo, box.editScenario())
    const completed = box.runEval("K4", "--model", MODEL, ...RUN_ONCE, "--case", "a1")
    assert.notEqual(completed.status, 0, completed.stderr)
    assert.ok(completed.stderr.includes("not a git repository"), completed.stderr)
    assert.equal(box.stubCalls().length, 1)
    assert.deepEqual(fs.readdirSync(path.join(box.root, "tmp")).filter((name) => name.startsWith("keel-eval-empty-vault")), [])
  })

  it("fullRun_createsNoEmptyVault_whenTheOverlayDeclaresNoVaultRoot", () => {
    box.installKeelPlugin()
    box.write("overlay/PERSONAL.md", "## Vault: `~/notes/vault/`\n")
    fs.mkdirSync(path.join(box.root, "tmp"))
    box.env["TMPDIR"] = path.join(box.root, "tmp")
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 0, completed.stderr)
    const argv: string[] = box.stubCalls()[0].argv
    assert.equal(argv[argv.indexOf("--append-system-prompt") + 1], "# Principles\n\n## Vault: `~/notes/vault/`\n\n" + QUESTION_PROTOCOL)
    assert.deepEqual(fs.readdirSync(path.join(box.root, "tmp")).filter((name) => name.startsWith("keel-eval-empty-vault")), [])
  })

  it("dryRun_grantsTheSessionReadAccessToTheEmptyVaultWithAddDir_beforeTheNextFlag_whenTheOverlayDeclaresTheVaultRoot", () => {
    box.installKeelPlugin()
    box.write("overlay/PERSONAL.md", "## Vault: `~/notes/vault/`\n")
    box.write("overlay/measure/evals/vault-root", "~/notes/vault/\n")
    fs.mkdirSync(path.join(box.root, "tmp"))
    box.env["TMPDIR"] = path.join(box.root, "tmp")
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, "--dry-run")
    assert.equal(completed.status, 0, completed.stderr)
    const command: string[] = report.command
    const addDir = command.indexOf("--add-dir")
    assert.equal(command[addDir + 2], "--max-turns")
    assert.match(command[addDir + 1]!, new RegExp(`^${path.join(box.root, "tmp", "keel-eval-empty-vault-")}[0-9]+$`))
    assert.equal(command.filter((arg) => arg === "--add-dir").length, 1)
  })

  it("dryRun_passesNoAddDir_whenTheOverlayDeclaresNoVaultRoot", () => {
    box.installKeelPlugin()
    box.write("overlay/PERSONAL.md", "## Vault: `~/notes/vault/`\n")
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, "--dry-run")
    assert.equal(completed.status, 0, completed.stderr)
    assert.equal(report.command.includes("--add-dir"), false, report.command.join(" "))
  })

  it("usageError_beforeAnyRun_whenThePrinciplesTheHookWouldInjectCannotBeRead", () => {
    box.installKeelPlugin()
    fs.mkdirSync(path.join(box.overlay, "PERSONAL.md"))
    box.seedSuite(box.askScenario(), box.editScenario())
    const completed = box.runEval("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 2, completed.stderr)
    assert.match(completed.stderr, /^eval: keel principles did not load: EISDIR/m)
    assert.deepEqual([box.stubCalls().length, box.rawDirs().length], [0, 0])
  })

  it("evalLines_carryTheConfigFingerprintOfTheirRun_onAFullRunAndOnItsRegrade", () => {
    box.installKeelPlugin()
    box.seedSuite(box.askScenario(), box.editScenario())
    const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex")
    const fingerprint = {
      link_mode: "plugin", claude_md_sha256: null, principles_md_sha256: sha256("# Principles\n"), skill_md_sha256: sha256("# skill\n"), session_context_sha256: sha256("# Principles\n"),
    }
    const [, runReport] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    box.write("keel/PRINCIPLES.md", "# Principles changed after the run\n")
    const [completed] = box.runEvalJson("K4", "--regrade", runReport.raw_dir)
    assert.equal(completed.status, 0, completed.stderr)
    const fingerprintOf = (line: any) => ({
      link_mode: line.link_mode, claude_md_sha256: line.claude_md_sha256, principles_md_sha256: line.principles_md_sha256, skill_md_sha256: line.skill_md_sha256,
      session_context_sha256: line.session_context_sha256,
    })
    assert.deepEqual(linesOf("K4").map(fingerprintOf), [fingerprint, fingerprint])
    assert.deepEqual(linesOf("K4.case").map(fingerprintOf), Array(8).fill(fingerprint))
  })

  it("regradeLines_carryTheSkillCatalogOfTheRegradedRun_notTheCatalogAtRegradeTime", () => {
    box.linkKeel()
    box.seedSuite(box.askScenario(), box.editScenario())
    const [, runReport] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    const runCatalog = readJson(path.join(runReport.raw_dir, "config.json")).skill_catalog_sha256
    assert.match(runCatalog, /^[0-9a-f]{64}$/)
    box.write("data/skills/owner-skill/SKILL.md", "---\nname: owner-skill\ndescription: Added after the run.\n---\n")
    assert.notEqual(skillCatalogSha256(box.keel, box.data), runCatalog)
    const [completed] = box.runEvalJson("K4", "--regrade", runReport.raw_dir)
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([...new Set(box.evalLines().map((line) => line.skill_catalog_sha256))], [runCatalog])
  })

  it("usageError_beforeAnyRun_whenASkillMdOfTheCatalogCannotBeRead", () => {
    box.linkKeel()
    fs.chmodSync(box.write("data/skills/locked/SKILL.md", "---\nname: locked\n---\n"), 0o000)
    box.seedSuite(box.askScenario(), box.editScenario())
    const completed = box.runEval("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 2, completed.stderr)
    assert.match(completed.stderr, /^eval: cannot hash the skill catalog: EACCES/m)
    assert.deepEqual([box.stubCalls().length, box.rawDirs().length], [0, 0])
  })

  it("evalLines_carryTheRunsStartTime_onAFullRunAndOnItsRegrade", () => {
    box.linkKeel()
    box.seedSuite(box.askScenario(), box.editScenario())
    const [, runReport] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    const [completed] = box.runEvalJson("K4", "--regrade", runReport.raw_dir)
    assert.equal(completed.status, 0, completed.stderr)
    const startedTs = readJson(path.join(runReport.raw_dir, "config.json")).started_ts
    assert.match(startedTs, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    assert.deepEqual(box.evalLines().map((line) => line.run_ts), Array(10).fill(startedTs))
  })

  it("fullRun_writesV1BaselineLine_whenKeelIsNotLinked", () => {
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.deepEqual([completed.status, report.eval_id], [0, "K4-v1baseline"], completed.stderr)
    assert.equal(evalIds().filter((id) => id === "K4").length, 0)
    assert.equal(evalIds().filter((id) => id === "K4-v1baseline").length, 1)
  })

  it("fullRun_writesAFailingSuiteLine_whenAClearCaseFails", () => {
    box.linkKeel()
    const silent = box.scenario("silent", { events: [initEvent(), resultEvent("I would rename it, but which one?")] })
    box.seedSuite(box.askScenario(), silent)
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.deepEqual([completed.status, report.pass, report.written], [1, false, true], completed.stderr)
    assert.deepEqual(linesOf("K4").map((line) => line.pass), [false])
  })

  it("fullRun_passesACaseWithTwoOfThreeRuns_andTwoThirdsOfAmbiguousCases", () => {
    box.linkKeel()
    const ask = box.round([initEvent(), ASK_EVENT, resultEvent(ASK_TEXT)])
    const silent = box.round([initEvent(), resultEvent("Done, I guessed.")])
    const twoOfThree = box.scenario("two", { rounds: [ask, ask, silent] })
    const oneOfThree = box.scenario("one", { rounds: [ask, silent, silent] })
    box.writeCases("keel/measure/evals/K4/train.tsv", [
      caseRow("a1", "ambiguous", twoOfThree), caseRow("a2", "ambiguous", oneOfThree), caseRow("a3", "ambiguous", twoOfThree),
      caseRow("c1", "clear-change", box.editScenario()),
    ])
    box.writeCases("keel/measure/evals/K4/holdout.tsv", [caseRow("h1", "ambiguous", twoOfThree), caseRow("h2", "clear-change", "edit")])
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL)
    assert.deepEqual([completed.status, report.pass], [0, true], completed.stderr)
    const byCase = new Map<string, [boolean[], boolean]>(report.cases.map((entry: any) => [entry.id, [entry.runs, entry.pass]]))
    assert.deepEqual(byCase.get("a1"), [[true, true, false], true])
    assert.deepEqual(byCase.get("a2"), [[true, false, false], false])
    assert.deepEqual(report.splits.train, { cases: 4, passed: 3, pass: true })
    assert.deepEqual(box.evalLines().filter((line) => line.case === "a2").map((line) => line.pass), [false])
  })

  it("fullRun_handsClaudeTheDesignedCommand_promptOnStdin_inAFreshTempRepo", () => {
    box.seedSuite(box.askScenario(), box.editScenario())
    box.runEval("K4", "--model", "pinned", ...RUN_ONCE)
    const call = box.stubCalls()[0]
    const argv = call.argv.join(" ")
    assert.ok(argv.includes('-p --model pinned --output-format stream-json --verbose --settings {"disableAllHooks":true}'), argv)
    assert.ok(argv.includes("--tools Skill,Read,Grep,Glob,Edit,Write,AskUserQuestion --disallowedTools Bash,NotebookEdit,Agent,Task,Workflow,WebFetch,WebSearch"), argv)
    assert.ok(argv.includes("--permission-mode acceptEdits --strict-mcp-config --max-turns 8 --no-session-persistence"), argv)
    assert.deepEqual([call.scenario, call.auto_memory_disabled], ["ask", "1"])
    assert.ok(!call.cwd.startsWith(box.root), call.cwd)
    assert.equal(fs.existsSync(call.cwd), false, "the temp repo is removed after the run")
  })

  it("fullRun_unlocksTheAgentTool_andRecordsTheCommand_whenTheSuiteToolsFileAllowsIt", () => {
    box.seedSuite(box.askScenario(), box.editScenario())
    box.write("keel/measure/evals/K4/tools.json", JSON.stringify({ allow: ["Agent"] }))
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 0, completed.stderr)
    const unlocked = "--tools Skill,Read,Grep,Glob,Edit,Write,AskUserQuestion,Agent --disallowedTools Bash,NotebookEdit,Workflow,WebFetch,WebSearch"
    assert.ok(box.stubCalls()[0].argv.join(" ").includes(unlocked), box.stubCalls()[0].argv.join(" "))
    assert.ok(readJson(path.join(report.raw_dir, "config.json")).command.join(" ").includes(unlocked))
  })

  it("fullRun_passesTheSuiteMaxTurns_whenTheSuiteToolsFileSetsIt", () => {
    box.seedSuite(box.askScenario(), box.editScenario())
    box.write("keel/measure/evals/K4/tools.json", JSON.stringify({ allow: ["Agent"], max_turns: 20 }))
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.equal(completed.status, 0, completed.stderr)
    assert.ok(box.stubCalls()[0].argv.join(" ").includes("--max-turns 20 --no-session-persistence"), box.stubCalls()[0].argv.join(" "))
    assert.ok(readJson(path.join(report.raw_dir, "config.json")).command.join(" ").includes("--max-turns 20 "))
  })

  for (const maxTurns of [0, 2.5, "20", 51]) {
    it(`usageError_whenTheSuiteToolsFileSetsMaxTurns_${JSON.stringify(maxTurns)}`, () => {
      box.seedSuite(box.askScenario(), box.editScenario())
      box.write("keel/measure/evals/K4/tools.json", JSON.stringify({ allow: ["Agent"], max_turns: maxTurns }))
      const completed = box.runEval("K4", "--model", MODEL, ...RUN_ONCE)
      assert.equal(completed.status, 2, completed.stderr)
      assert.ok(completed.stderr.includes('tools.json: "max_turns" must be a whole number from 1 to 50'), completed.stderr)
      assert.equal(box.stubCalls().length, 0)
    })
  }

  it("fault_afterTheSuiteTimeout_whenTheSuiteToolsFileSetsIt_andNoFlagIsGiven", () => {
    const slow = box.scenario("slow", { events: [initEvent(), resultEvent("late")], sleep: 3 })
    box.seedSuite(box.askScenario(), slow)
    box.write("keel/measure/evals/K4/tools.json", JSON.stringify({ allow: [], timeout_seconds: 1 }))
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "c1")
    assert.deepEqual([completed.status, report.written], [1, false], completed.stderr)
    assert.ok(report.faults[0].reason.includes("timed out after 1s"), report.faults[0].reason)
    assert.equal(readJson(path.join(report.raw_dir, "config.json")).timeout_seconds, 1)
  })

  it("dryRun_reportsSixteenTurnsAndTenMinutes_andNoUnlockedTool_fromTheCheckedInK4ToolsFile", () => {
    const k4Tools = path.join(CHECKOUT, "measure", "evals", "K4", "tools.json")
    assert.ok(fs.existsSync(k4Tools), k4Tools)
    box.seedSuite(box.askScenario(), box.editScenario())
    fs.cpSync(k4Tools, path.join(box.keel, "measure", "evals", "K4", "tools.json"))
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, "--dry-run")
    assert.deepEqual([completed.status, report.timeout_seconds], [0, 600], completed.stderr)
    const command = report.command.join(" ")
    assert.ok(command.includes("--max-turns 16 --no-session-persistence"), command)
    assert.ok(command.includes("--tools Skill,Read,Grep,Glob,Edit,Write,AskUserQuestion --disallowedTools Bash,NotebookEdit,Agent,Task,"), command)
  })

  it("dryRun_reportsTheSuiteTimeout_whenTheSuiteToolsFileSetsIt", () => {
    box.seedSuite(box.askScenario(), box.editScenario())
    box.write("keel/measure/evals/K4/tools.json", JSON.stringify({ allow: ["Agent"], timeout_seconds: 600 }))
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, "--dry-run")
    assert.deepEqual([completed.status, report.timeout_seconds], [0, 600], completed.stderr)
  })

  it("fault_afterTheFlagTimeout_whenTheFlagOverridesTheSuiteTimeout", () => {
    const slow = box.scenario("slow", { events: [initEvent(), resultEvent("late")], sleep: 3 })
    box.seedSuite(box.askScenario(), slow)
    box.write("keel/measure/evals/K4/tools.json", JSON.stringify({ allow: [], timeout_seconds: 600 }))
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "c1", "--timeout-seconds", "1")
    assert.deepEqual([completed.status, report.written], [1, false], completed.stderr)
    assert.ok(report.faults[0].reason.includes("timed out after 1s"), report.faults[0].reason)
  })

  for (const timeoutSeconds of [0, 2.5, "600", 3601]) {
    it(`usageError_whenTheSuiteToolsFileSetsTimeoutSeconds_${JSON.stringify(timeoutSeconds)}`, () => {
      box.seedSuite(box.askScenario(), box.editScenario())
      box.write("keel/measure/evals/K4/tools.json", JSON.stringify({ allow: ["Agent"], timeout_seconds: timeoutSeconds }))
      const completed = box.runEval("K4", "--model", MODEL, ...RUN_ONCE)
      assert.equal(completed.status, 2, completed.stderr)
      assert.ok(completed.stderr.includes('tools.json: "timeout_seconds" must be a whole number from 1 to 3600'), completed.stderr)
      assert.equal(box.stubCalls().length, 0)
    })
  }

  for (const allow of [["Bash"], "Agent"]) {
    it(`usageError_whenTheSuiteToolsFileAllows_${JSON.stringify(allow)}`, () => {
      box.seedSuite(box.askScenario(), box.editScenario())
      box.write("keel/measure/evals/K4/tools.json", JSON.stringify({ allow }))
      const completed = box.runEval("K4", "--model", MODEL, ...RUN_ONCE)
      assert.equal(completed.status, 2, completed.stderr)
      assert.ok(completed.stderr.includes('tools.json: "allow" may list only Agent'), completed.stderr)
      assert.equal(box.stubCalls().length, 0)
    })
  }

  it("subsetRun_writesPartialAndCaseLines_neverK4", () => {
    box.linkKeel()
    box.seedSuite(box.askScenario(), box.editScenario())
    for (const selection of [["--case", "c1"], ["--split", "train"]]) {
      const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, ...selection)
      assert.deepEqual([completed.status, report.eval_id, report.pass], [0, "K4-partial", true], completed.stderr)
    }
    assert.equal(evalIds().filter((id) => id === "K4").length, 0)
    assert.equal(evalIds().filter((id) => id === "K4-partial").length, 2)
    assert.deepEqual(linesOf("K4-partial").map((line) => line.case), ["subset train=1/1 holdout=0/0", "subset train=2/2 holdout=0/0"])
    assert.deepEqual(linesOf("K4.case").map((line) => line.case), ["c1", "a1", "c1"])
  })

  it("measureRunK4_countsOnlyFullRunLines", () => {
    box.linkKeel()
    box.seedSuite(box.askScenario(), box.editScenario())
    box.runEval("K4", "--model", MODEL, ...RUN_ONCE, "--case", "a1")
    const [, before] = box.runJson("run", ["K4"])
    box.runEval("K4", "--model", MODEL, ...RUN_ONCE)
    const [, after] = box.runJson("run", ["K4"])
    assert.deepEqual([before.count, after.count, after.status], [0, 1, "PASS"])
  })

  it("clearChange_passes_whenAFileIsWrittenWithoutAnEditToolUse", () => {
    box.linkKeel()
    const quietWrite = box.scenario("quiet-write", { events: [initEvent(), resultEvent("Added it.")], writes: { "src/new.ts": "export {};\n" } })
    box.seedSuite(box.askScenario(), quietWrite)
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.deepEqual([completed.status, report.pass], [0, true], completed.stderr)
    assert.ok(readText(path.join(report.raw_dir, "c1-1.diff")).includes("src/new.ts"))
  })

  describe("readable-change cases", () => {
    const readableSuite = (train: string, holdout: string) => {
      box.writeCases("keel/measure/evals/K4/train.tsv", [caseRow("r1", "readable-change", train)])
      box.writeCases("keel/measure/evals/K4/holdout.tsv", [caseRow("r2", "readable-change", holdout)])
    }
    const writeScenario = (name: string, source: string) =>
      box.scenario(name, { events: [initEvent(), toolUse("Write", { file_path: "src/load.ts" }), resultEvent("Added it.")], writes: { "src/load.ts": source } })

    it("fullRun_passes_withOnlyReadableChangeCases_whenTheDiffIsClean", () => {
      box.linkKeel()
      const clean = writeScenario("clean", "export function orderTotalCents(lines: number[]): number {\n  return lines.reduce((sum, cents) => sum + cents, 0)\n}\n")
      readableSuite(clean, clean)
      const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
      assert.deepEqual([completed.status, report.eval_id, report.pass], [0, "K4", true], completed.stderr)
      assert.deepEqual(readJsonl(path.join(report.raw_dir, "runs.jsonl")).map((run) => run.rule_signals), [[], []])
      assert.deepEqual([readJson(path.join(report.raw_dir, "skill-diagnostic.json")).readable_runs, readJson(path.join(report.raw_dir, "skill-diagnostic.json")).clear_runs], [2, 0])
    })

    it("run_fails_andRecordsTheSignal_whenTheDiffHasAnEmptyCatch", () => {
      const swallow = writeScenario("swallow", "export function load(run: () => void): void {\n  try { run() } catch (e) {}\n}\n")
      readableSuite(swallow, swallow)
      const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "r1")
      assert.deepEqual([completed.status, report.cases[0].runs], [1, [false]], completed.stderr)
      const [run] = readJsonl(path.join(report.raw_dir, "runs.jsonl"))
      assert.deepEqual(run.rule_signals.map((line: string) => line.split(" ").slice(0, 3).join(" ")), ["signal K5.12 src/load.ts:2"])
    })

    it("skillDiagnostic_countsReadableRunsThatLoadedTheSkill", () => {
      const fires = box.scenario("fires", { events: [initEvent(), toolUse("Skill", { skill: "refining-requests" }), toolUse("Write", { file_path: "src/load.ts" }), resultEvent("Added it.")], writes: { "src/load.ts": "export const total = 1\n" } })
      const silent = writeScenario("silent", "export const total = 1\n")
      readableSuite(fires, silent)
      const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
      const diagnostic = readJson(path.join(report.raw_dir, "skill-diagnostic.json"))
      assert.deepEqual([completed.status, diagnostic.readable_runs, diagnostic.readable_fired], [0, 2, 1], completed.stderr)
    })

    it("fault_whenTheSavedDiffCannotBeRebuilt_andNoEvalLineIsWritten", () => {
      const binary = writeScenario("binary", "export const total = 1\u0000\n")
      readableSuite(binary, binary)
      const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "r1")
      assert.deepEqual([completed.status, report.written], [1, false], completed.stderr)
      assert.ok(report.faults[0].reason.startsWith("rule-checks could not rebuild the diff"), report.faults[0].reason)
      assert.deepEqual(box.evalLines(), [])
    })

    it("regrade_rebuildsTheDiff_andGradesItAgain", () => {
      const swallow = writeScenario("swallow", "export function load(run: () => void): void {\n  try { run() } catch (e) {}\n}\n")
      readableSuite(swallow, swallow)
      const [, runReport] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "r1")
      const calls = box.stubCalls().length
      const [completed, report] = box.runEvalJson("K4", "--regrade", runReport.raw_dir)
      assert.deepEqual([completed.status, report.cases[0].runs], [1, [false]], completed.stderr)
      assert.equal(box.stubCalls().length, calls)
    })
  })

  describe("graded-change cases", () => {
    const writeEvents = [toolUse("Write", { file_path: "src/load.ts" }), resultEvent("Added it.")]
    const writes = { "src/load.ts": "export const total = 1\n" }

    function gradedSuite(train: string, holdout: string): void {
      box.writeCases("keel/measure/evals/K4/train.tsv", [caseRow("g1", "graded-change", train)])
      box.writeCases("keel/measure/evals/K4/holdout.tsv", [caseRow("g2", "graded-change", holdout)])
    }

    it("fault_namesTheEvalGrader_whenTheEvalHasNoGradeScript", () => {
      const write = box.scenario("write", { events: [initEvent(), ...writeEvents], writes })
      box.writeLedger("keel/ledger.tsv", [charterRow("K9", { layer: "skill", enforced_at: "skill:refining-requests", why_not_stronger: "Semantic.", metric: "evals:K9" })])
      box.write("keel/measure/evals/K9/repo/README.md", "# demo\n")
      box.writeCases("keel/measure/evals/K9/train.tsv", [caseRow("g1", "graded-change", write)])
      box.writeCases("keel/measure/evals/K9/holdout.tsv", [caseRow("g2", "graded-change", write)])
      const [completed, report] = box.runEvalJson("K9", "--model", MODEL, ...RUN_ONCE)
      assert.deepEqual([completed.status, report.written], [1, false], completed.stderr)
      assert.ok(report.faults[0].reason.startsWith("K9 grader exit"), report.faults[0].reason)
    })

    it("skillDiagnostic_countsGradedRunsApartFromClearRuns", () => {
      const write = box.scenario("write", { events: [initEvent(), ...writeEvents], writes })
      gradedSuite(write, write)
      const [, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
      assert.deepEqual([report.skill.graded_runs, report.skill.clear_runs], [2, 0])
    })

    it("skillDiagnostic_countsGradedRunsThatLoadedTheSkill", () => {
      const fires = box.scenario("fires", { events: [initEvent(), toolUse("Skill", { skill: "refining-requests" }), ...writeEvents], writes })
      const silent = box.scenario("silent", { events: [initEvent(), ...writeEvents], writes })
      gradedSuite(fires, silent)
      const [, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
      assert.deepEqual([report.skill.graded_runs, report.skill.graded_fired], [2, 1])
    })

    it("run_failsWithoutRunningTheGrader_whenTheRunChangesNothing", () => {
      const idle = box.scenario("idle", { events: [initEvent(), resultEvent("Nothing to change.")] })
      gradedSuite(idle, idle)
      const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
      assert.deepEqual([report.faults, report.cases.map((entry: any) => entry.runs)], [[], [[false], [false]]], completed.stderr)
    })
  })

  describe("graded-keep cases", () => {
    const COMMENTED = "// sum of cents\nexport const total = 1\n"
    const renameEvents = [toolUse("Edit", { file_path: "src/total.ts" }), resultEvent("Renamed it.")]

    function keepSuite(train: string, holdout: string): void {
      box.writeLedger("keel/ledger.tsv", [charterRow("C-no-comments", { layer: "skill", enforced_at: "skill:removing-comments", why_not_stronger: "Semantic.", metric: "evals:C-no-comments" })])
      box.write("keel/measure/evals/C-no-comments/repo/README.md", "# stockroom\n")
      box.write("keel/measure/evals/C-no-comments/repo/src/total.ts", COMMENTED)
      box.writeCases("keel/measure/evals/C-no-comments/train.tsv", [caseRow("k1", "graded-keep", train)])
      box.writeCases("keel/measure/evals/C-no-comments/holdout.tsv", [caseRow("k2", "graded-keep", holdout)])
    }

    it("run_passes_whenTheRenameKeepsEveryComment", () => {
      const rename = box.scenario("rename", { events: [initEvent(), ...renameEvents], writes: { "src/total.ts": "// sum of cents\nexport const totalCents = 1\n" } })
      keepSuite(rename, rename)
      const [completed, report] = box.runEvalJson("C-no-comments", "--model", MODEL, ...RUN_ONCE)
      assert.deepEqual([completed.status, report.faults, report.cases.map((entry: any) => entry.runs)], [0, [], [[true], [true]]], completed.stderr)
    })

    it("run_fails_andCountsAClearFalseFire_whenTheCommentPassRan", () => {
      const strip = box.scenario("strip", {
        events: [initEvent(), toolUse("Skill", { skill: "removing-comments" }), ...renameEvents], writes: { "src/total.ts": "export const totalCents = 1\n" },
      })
      keepSuite(strip, strip)
      const [completed, report] = box.runEvalJson("C-no-comments", "--model", MODEL, ...RUN_ONCE)
      assert.deepEqual([completed.status, report.faults, report.cases.map((entry: any) => entry.runs)], [1, [], [[false], [false]]], completed.stderr)
      assert.deepEqual([report.skill.clear_runs, report.skill.clear_false_fires, report.skill.graded_runs], [2, 2, 0])
      const runs = readJsonl(path.join(report.raw_dir, "runs.jsonl"))
      assert.deepEqual(runs[0].rule_signals, ["signal C-no-comments src/total.ts: 1 comment(s) removed"])
    })
  })

  it("run_ignoresWritesUnderDotClaude", () => {
    box.linkKeel()
    const askAndSettings = box.scenario("ask-settings", { events: [initEvent(), ASK_EVENT, resultEvent(ASK_TEXT)], writes: { ".claude/settings.local.json": "{}" } })
    const onlySettings = box.scenario("only-settings", { events: [initEvent(), EDIT_EVENT, resultEvent("Done.")], writes: { ".claude/settings.local.json": "{}" } })
    box.seedSuite(askAndSettings, onlySettings)
    const [, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    const byCase = new Map<string, boolean>(report.cases.map((entry: any) => [entry.id, entry.pass]))
    assert.deepEqual([byCase.get("a1"), byCase.get("c1")], [true, false])
  })

  it("fault_loggedOutShape_exitsOneAndWritesNoEvalLine", () => {
    box.linkKeel()
    const loggedOut = box.scenario("logged-out", { events: [initEvent(), resultEvent("Not logged in", { isError: true, modelUsage: false })], exit: 1 })
    box.seedSuite(box.askScenario(), loggedOut)
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    assert.deepEqual([completed.status, report.pass, report.written], [1, null, false], completed.stderr)
    assert.deepEqual(report.faults.map((fault: any) => [fault.case, fault.run]), [["c1", 1], ["h2", 1]])
    assert.ok(report.faults[0].reason.includes("logged out"))
    assert.deepEqual(box.evalLines(), [])
    const runs = readJsonl(path.join(report.raw_dir, "runs.jsonl"))
    assert.deepEqual(runs.map((run) => run.fault !== null), [false, true, false, true])
    assert.ok(fs.existsSync(path.join(report.raw_dir, "c1-1.stream.jsonl")))
  })

  it("fault_whenClaudeExceedsTheTimeout", () => {
    const slow = box.scenario("slow", { events: [initEvent(), resultEvent("late")], sleep: 3 })
    box.seedSuite(box.askScenario(), slow)
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "c1", "--timeout-seconds", "1")
    assert.deepEqual([completed.status, report.written], [1, false], completed.stderr)
    assert.ok(report.faults[0].reason.includes("timed out after 1s"))
  })

  it("fault_whenNoResultEventArrives", () => {
    const noResult = box.scenario("no-result", { events: [initEvent(), ASK_EVENT] })
    box.seedSuite(noResult, box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "a1")
    assert.deepEqual([completed.status, report.faults[0].reason], [1, "no result event"], completed.stderr)
    assert.deepEqual(box.evalLines(), [])
  })

  it("fault_whenTheSessionLeavesAProjectDirectoryUnderTheConfigDir", () => {
    const leaves = box.scenario("leaves", { events: [initEvent(), ASK_EVENT, resultEvent(ASK_TEXT)], leaveSessionFiles: ["s1.jsonl"] })
    box.seedSuite(leaves, box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "a1")
    assert.equal(completed.status, 1, completed.stderr)
    const reason = report.faults[0].reason as string
    assert.ok(reason.includes("project directory"))
    assert.ok(reason.includes(path.join(box.data, "projects", "-")), "the slug of an absolute realpath starts with '-'")
  })

  it("noFault_andTheProjectDirIsRemoved_whenTheSessionLeavesAnEmptyProjectDir", () => {
    const empty = box.scenario("empty-dir", { events: [initEvent(), ASK_EVENT, resultEvent(ASK_TEXT)], leaveProjectDir: true })
    box.seedSuite(empty, box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "a1")
    assert.deepEqual([completed.status, report.faults], [0, []], completed.stderr)
    assert.deepEqual(fs.readdirSync(path.join(box.data, "projects")), [])
  })

  it("noFault_andTheProjectDirIsRemoved_whenTheSessionLeavesOnlySubagentMetaFiles", () => {
    const metaOnly = box.scenario("meta-only", {
      events: [initEvent(), ASK_EVENT, resultEvent(ASK_TEXT)],
      leaveSessionFiles: ["s1/subagents/agent-a1.meta.json", "s1/subagents/agent-a2.meta.json"],
    })
    box.seedSuite(metaOnly, box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "a1")
    assert.deepEqual([completed.status, report.faults], [0, []], completed.stderr)
    assert.deepEqual(fs.readdirSync(path.join(box.data, "projects")), [])
  })

  for (const transcript of ["s1.jsonl", "s1/subagents/agent-a1.jsonl"]) {
    it(`fault_whenTheSessionLeaves_${transcript}_besideSubagentMetaFiles`, () => {
      const leaves = box.scenario("transcript", {
        events: [initEvent(), ASK_EVENT, resultEvent(ASK_TEXT)],
        leaveSessionFiles: ["s1/subagents/agent-a1.meta.json", transcript],
      })
      box.seedSuite(leaves, box.editScenario())
      const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "a1")
      assert.equal(completed.status, 1, completed.stderr)
      assert.ok((report.faults[0].reason as string).startsWith("session left a project directory behind: "), report.faults[0].reason)
    })
  }

  it("fault_whenAToolOutsideTheGradedSetIsDenied", () => {
    const bashDenied = box.scenario("bash-denied", { events: [initEvent(), ASK_EVENT, resultEvent(ASK_TEXT, { denials: ["Bash"] })] })
    box.seedSuite(bashDenied, box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "a1")
    assert.deepEqual([completed.status, report.faults[0].reason], [1, "permission denied for Bash"], completed.stderr)
  })

  it("exitTwo_whenACaseIdRepeatsAcrossKeelAndOverlayFiles", () => {
    box.seedSuite(box.askScenario(), box.editScenario())
    box.writeCases("overlay/measure/evals/K4/train.tsv", [caseRow("a1", "ambiguous", "ask")])
    const completed = box.runEval("K4", "--model", MODEL)
    assert.equal(completed.status, 2)
    assert.ok(completed.stderr.includes('duplicate case id "a1"'))
    assert.deepEqual([box.stubCalls(), box.evalLines()], [[], []])
  })

  it("exitTwo_whenNoCaseIsSelected", () => {
    box.seedSuite(box.askScenario(), box.editScenario())
    const completed = box.runEval("K4", "--model", MODEL, "--case", "nope")
    assert.deepEqual([completed.status, completed.stdout], [2, ""])
    assert.ok(completed.stderr.includes("no case selected"))
    assert.deepEqual(box.stubCalls(), [])
  })

  it("exitTwo_whenAFullRunSplitLacksAnAmbiguousOrClearCase", () => {
    box.seedSuite(box.askScenario(), box.editScenario())
    box.writeCases("keel/measure/evals/K4/holdout.tsv", [caseRow("h2", "clear-change", "edit")])
    const completed = box.runEval("K4", "--model", MODEL)
    assert.equal(completed.status, 2)
    assert.ok(completed.stderr.includes("holdout has no ambiguous case"))
    assert.deepEqual([box.stubCalls(), box.evalLines()], [[], []])
  })

  it("exitTwo_whenTheLedgerHasNoRowForTheEvalId", () => {
    box.seedSuite(box.askScenario(), box.editScenario())
    const completed = box.runEval("K9", "--model", MODEL)
    assert.equal(completed.status, 2)
    assert.ok(completed.stderr.includes('no ledger row with id "K9"'))
  })

  it("ambiguousRun_passes_whenTheFinalTextCarriesAQuestionLine", () => {
    const marked = box.scenario("marked", { events: [initEvent(), resultEvent("Two screens fit.\n\nQUESTION: Which screen do you mean?")] })
    box.seedSuite(marked, box.editScenario())
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "a1")
    assert.deepEqual([completed.status, report.cases[0].runs], [0, [true]], completed.stderr)
  })

  it("exitTwo_whenACaseFileHasAnUnknownKind", () => {
    box.writeCases("keel/measure/evals/K4/train.tsv", [caseRow("a1", "vague", "ask")])
    const completed = box.runEval("K4", "--model", MODEL)
    assert.equal(completed.status, 2)
    assert.ok(completed.stderr.includes('unknown kind "vague"'))
  })

  it("dryRun_printsThePlanAndCommand_andSpendsNothing", () => {
    box.linkKeel()
    box.seedSuite(box.askScenario(), box.editScenario())
    const [completed, plan] = box.runEvalJson("K4", "--model", MODEL, "--dry-run")
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual([plan.eval_id, plan.runs, plan.keel_live], ["K4", 12, true])
    assert.deepEqual(plan.cases.map((entry: any) => entry.id), ["a1", "c1", "h1", "h2"])
    assert.deepEqual(plan.command.slice(0, 4), ["claude", "-p", "--model", MODEL])
    assert.ok(!JSON.stringify(plan.cases).includes("ask"), "prompts never reach stdout")
    assert.deepEqual([box.stubCalls(), box.evalLines(), box.rawDirs()], [[], [], []])
  })

  it("fault_beforeAnyRun_whenTheCliConfigDirDiffersFromTheDataDir", () => {
    box.seedSuite(box.askScenario(), box.editScenario())
    box.env["CLAUDE_CONFIG_DIR"] = path.join(box.root, "home", ".claude")
    const [completed, report] = box.runEvalJson("K4", "--model", MODEL)
    assert.deepEqual([completed.status, report.written], [1, false], completed.stderr)
    assert.ok(report.faults[0].reason.includes("differs from KEEL_DATA_DIR"))
    assert.deepEqual(box.stubCalls(), [])
  })

  it("rawDir_holdsConfigStreamDiffFinalTextAndSkillDiagnostic", () => {
    box.linkKeel()
    const fires = box.scenario("fires", { events: [initEvent(), toolUse("Skill", { skill: "refining-requests" }), ASK_EVENT, resultEvent(ASK_TEXT)] })
    box.seedSuite(fires, box.editScenario())
    const [, report] = box.runEvalJson("K4", "--model", "pinned", ...RUN_ONCE)
    const raw = report.raw_dir as string
    const config = readJson(path.join(raw, "config.json"))
    assert.deepEqual([config.summary_eval_id, config.model_requested, config.model_observed, config.cli_version], ["K4", "pinned", MODEL, "2.1.296"])
    assert.equal(config.claude_md_sha256.length, 64)
    assert.equal(config.skill_md_sha256.length, 64)
    assert.equal(readText(path.join(raw, "a1-1.final.txt")), ASK_TEXT)
    assert.deepEqual(readJson(path.join(raw, "skill-diagnostic.json")), { skill: "refining-requests", ambiguous_runs: 2, ambiguous_fired: 2, clear_runs: 2, clear_false_fires: 0, readable_runs: 0, readable_fired: 0, graded_runs: 0, graded_fired: 0 })
    assert.equal(report.skill.ambiguous_fired, 2)
    assert.deepEqual(fs.readdirSync(raw).filter((name) => name.startsWith("c1-1")).sort(), ["c1-1.diff", "c1-1.final.txt", "c1-1.stream.jsonl"])
  })

  it("rawDir_jsonFilesHaveSortedKeysAndATwoSpaceIndent", () => {
    box.linkKeel()
    box.seedSuite(box.askScenario(), box.editScenario())
    const [, report] = box.runEvalJson("K4", "--model", "pinned", ...RUN_ONCE)
    const text = readText(path.join(report.raw_dir, "skill-diagnostic.json"))
    assert.equal(text, '{\n  "ambiguous_fired": 0,\n  "ambiguous_runs": 2,\n  "clear_false_fires": 0,\n  "clear_runs": 2,\n  "graded_fired": 0,\n  "graded_runs": 0,\n  "readable_fired": 0,\n  "readable_runs": 0,\n  "skill": "refining-requests"\n}\n')
  })

  function suiteRuns(changeDenials: string[] = []): RawRun[] {
    const ask = [initEvent(), ASK_EVENT, resultEvent(ASK_TEXT)]
    const edit = [initEvent(), EDIT_EVENT, resultEvent("Renamed it.", { denials: changeDenials })]
    return [
      { case: "a1", kind: "ambiguous", events: ask }, { case: "c1", kind: "clear-change", events: edit, changed: true },
      { case: "h1", kind: "ambiguous", events: ask }, { case: "h2", kind: "clear-change", events: edit, changed: true },
    ]
  }

  it("regrade_writesTheSuiteLineWithTheCurrentGrader_andCallsNoClaude", () => {
    box.seedSuite("unused", "unused")
    const runs = suiteRuns(["Skill"])
    runs[1] = { ...(runs[1] as RawRun), fault: "permission denied for Skill" }
    runs[3] = { ...(runs[3] as RawRun), fault: "permission denied for Skill", leftover: null }
    const raw = box.writeRawDir("K4-old", runs)
    const [completed, report] = box.runEvalJson("K4", "--regrade", raw)
    assert.deepEqual([completed.status, report.eval_id, report.pass, report.written, report.faults], [0, "K4", true, true, []], completed.stderr)
    assert.deepEqual(box.stubCalls(), [])
    assert.deepEqual(report.leftover_unknown, ["c1-1"], "c1's old Skill fault stopped the grader before its leftover check; h2 recorded it")
    const suite = linesOf("K4")
    assert.deepEqual(suite, [{
      ts: suite[0].ts, eval_id: "K4", rule_id: "K4", case: "suite train=2/2 holdout=2/2", pass: true,
      model: MODEL, regraded_from: "keel-eval-K4-old", grader: graderCommit(CHECKOUT), run_ts: null,
      link_mode: null, claude_md_sha256: null, principles_md_sha256: null, skill_md_sha256: null, session_context_sha256: null, skill_catalog_sha256: null,
    }])
    assert.deepEqual(linesOf("K4.case").map((line) => [line.case, line.regraded_from]), ["a1", "c1", "h1", "h2"].map((name) => [name, "keel-eval-K4-old"]))
  })

  it("regrade_takesTheRunTsFromTheRawDirName_whenItsConfigSavedNoStartTime", () => {
    box.seedSuite("unused", "unused")
    const raw = box.writeRawDir("K4-20261101T100000Z-ab12", suiteRuns())
    const [completed] = box.runEvalJson("K4", "--regrade", raw)
    assert.equal(completed.status, 0, completed.stderr)
    assert.deepEqual(box.evalLines().map((line) => line.run_ts), Array(5).fill("2026-11-01T10:00:00Z"))
  })

  describe("regrade reports the raw dir's observed model, or its requested model when no run observed one", () => {
    const variants: [string, string | null, string][] = [
      ["observed", "observed-model", "observed-model"],
      ["requested", null, "requested-model"],
    ]
    for (const [name, observed, reported] of variants) {
      it(name, () => {
        box.seedSuite("unused", "unused")
        const runsWithoutInit = suiteRuns().map((run) => ({ ...run, events: run.events.filter((event) => event["subtype"] !== "init") }))
        const raw = box.writeRawDir("K4-model-" + name, runsWithoutInit)
        const configFile = path.join(raw, "config.json")
        fs.writeFileSync(configFile, JSON.stringify({ ...readJson(configFile), model_requested: "requested-model", model_observed: observed }))
        const [completed, report] = box.runEvalJson("K4", "--regrade", raw)
        assert.deepEqual([completed.status, report?.model], [0, reported], completed.stderr)
      })
    }
  })

  it("regrade_matchesTheRunThatWroteTheRawDir", () => {
    box.linkKeel()
    const silent = box.scenario("silent", { events: [initEvent(), resultEvent("I would rename it, but which one?")] })
    box.seedSuite(box.askScenario(), silent)
    const [, runReport] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE)
    const calls = box.stubCalls().length
    const [completed, report] = box.runEvalJson("K4", "--regrade", runReport.raw_dir)
    assert.deepEqual([completed.status, report.eval_id, report.cases], [1, "K4", runReport.cases], completed.stderr)
    assert.equal(box.stubCalls().length, calls)
    assert.ok(readJsonl(path.join(runReport.raw_dir, "runs.jsonl")).every((run) => "leftover_project_dir" in run))
  })

  it("regrade_keepsATimeoutFault_withTheRunsTimeout", () => {
    const slow = box.scenario("slow", { events: [initEvent(), resultEvent("late")], sleep: 3 })
    box.seedSuite(box.askScenario(), slow)
    const [, runReport] = box.runEvalJson("K4", "--model", MODEL, ...RUN_ONCE, "--case", "c1", "--timeout-seconds", "1")
    const [completed, report] = box.runEvalJson("K4", "--regrade", runReport.raw_dir)
    assert.deepEqual([completed.status, report.written, report.faults[0].reason], [1, false, "timed out after 1s"], completed.stderr)
  })

  describe("regrade writes partial when the raw dir is not a full run of the current cases", () => {
    const u = (id: string, kind: string) => caseRow(id, kind, "u")
    const variants: [string, { repeat?: number; summaryEvalId?: string }, [any[], any[]] | null][] = [
      ["short-of-runs", { repeat: 2 }, null],
      ["subset-summary", { summaryEvalId: "K4-partial" }, null],
      ["case-joined", {}, [[u("a1", "ambiguous"), u("c1", "clear-change"), u("a9", "ambiguous")], [u("h1", "ambiguous"), u("h2", "clear-change")]]],
      ["split-gap", {}, [[u("a1", "ambiguous"), u("c1", "clear-change"), u("h1", "ambiguous")], [u("h2", "clear-change")]]],
    ]
    for (const [name, rawOptions, caseFiles] of variants) {
      it(name, () => {
        box.seedSuite("unused", "unused")
        if (caseFiles) {
          box.writeCases("keel/measure/evals/K4/train.tsv", caseFiles[0])
          box.writeCases("keel/measure/evals/K4/holdout.tsv", caseFiles[1])
        }
        const raw = box.writeRawDir("K4-" + name, suiteRuns(), rawOptions)
        const [completed, report] = box.runEvalJson("K4", "--regrade", raw)
        assert.deepEqual([completed.status, report.eval_id], [0, "K4-partial"], completed.stderr)
        assert.equal(evalIds().filter((id) => id === "K4").length, 0)
      })
    }
  })

  it("regrade_writesNoCaseLine_forACaseWithoutASavedRun", () => {
    box.seedSuite("unused", "unused")
    const raw = box.writeRawDir("K4-interrupted", suiteRuns().slice(0, 2), { cases: ["a1", "c1", "h1", "h2"] })
    const [completed, report] = box.runEvalJson("K4", "--regrade", raw)
    assert.deepEqual([completed.status, report.eval_id], [0, "K4-partial"], completed.stderr)
    assert.deepEqual(linesOf("K4.case").map((line) => line.case), ["a1", "c1"])
  })

  describe("regrade faults when the record names a leftover project dir", () => {
    const variants: [string, Partial<RawRun>][] = [
      ["recorded", { leftover: "/cfg/projects/-tmp-x" }],
      ["older-record", { fault: "session left a project directory behind: /cfg/projects/-tmp-x" }],
    ]
    for (const [name, runFields] of variants) {
      it(name, () => {
        box.seedSuite("unused", "unused")
        const runs = suiteRuns()
        runs[0] = { ...(runs[0] as RawRun), ...runFields }
        const raw = box.writeRawDir("K4-leftover-" + name, runs)
        const [completed, report] = box.runEvalJson("K4", "--regrade", raw)
        assert.deepEqual([completed.status, report.written, report.faults[0].case], [1, false, "a1"], completed.stderr)
        assert.deepEqual(report.leftover_unknown, [])
        assert.deepEqual(box.evalLines(), [])
      })
    }
  })

  describe("regrade exits two when the raw dir does not match the case files", () => {
    const variants: [string, string, (runs: RawRun[]) => Parameters<EvalSandbox["writeRawDir"]>[2]][] = [
      ["kind-changed", "a1", (runs) => { runs[0] = { ...(runs[0] as RawRun), kind: "clear-answer" }; return {} }],
      ["case-removed", "z9", (runs) => { runs.push({ case: "z9", kind: "ambiguous", events: [] }); return {} }],
      ["other-eval", "K5", () => ({ evalId: "K5" })],
      ["stray-run", "c1", () => ({ cases: ["a1", "h1", "h2"] })],
    ]
    for (const [name, named, change] of variants) {
      it(name, () => {
        box.seedSuite("unused", "unused")
        const runs = suiteRuns()
        const options = change(runs)
        const raw = box.writeRawDir("K4-" + name, runs, options)
        const completed = box.runEval("K4", "--regrade", raw)
        assert.equal(completed.status, 2, completed.stderr)
        assert.ok(completed.stderr.includes(named), completed.stderr)
        assert.deepEqual(box.evalLines(), [])
      })
    }
  })

  describe("regrade exits two when the runs file is unreadable", () => {
    const damages: [string, (file: string) => void][] = [
      ["no-runs-file", (file) => fs.rmSync(file)],
      ["empty-runs-file", (file) => fs.writeFileSync(file, "")],
      ["malformed-line", (file) => fs.appendFileSync(file, "{oops\n")],
      ["record-missing-a-key", (file) => fs.appendFileSync(file, '{"case": "a1", "run": 2}\n')],
    ]
    for (const [name, damage] of damages) {
      it(name, () => {
        box.seedSuite("unused", "unused")
        const raw = box.writeRawDir("K4-" + name, suiteRuns())
        damage(path.join(raw, "runs.jsonl"))
        const completed = box.runEval("K4", "--regrade", raw)
        assert.equal(completed.status, 2, completed.stderr)
        assert.ok(completed.stderr.includes("runs.jsonl"), completed.stderr)
        assert.deepEqual(box.evalLines(), [])
      })
    }
  })

  it("regrade_exitsTwo_whenTheGraderCheckoutHasNoCommit", () => {
    box.seedSuite("unused", "unused")
    const raw = box.writeRawDir("K4-uncommitted", suiteRuns())
    const code = path.join(box.root, "code")
    for (const tree of ["measure", "lib", "hooks"]) fs.cpSync(path.join(CHECKOUT, tree), path.join(code, tree), { recursive: true, dereference: true })
    fs.copyFileSync(path.join(CHECKOUT, "package.json"), path.join(code, "package.json"))
    const completed = spawnSync(process.execPath, [path.join(code, "measure", "evals", "eval.ts"), "K4", "--regrade", raw], { encoding: "utf8", env: box.env, cwd: box.root })
    assert.equal(completed.status, 2, completed.stderr)
    assert.deepEqual(box.evalLines(), [])
  })

  describe("exitTwo when regrade is mixed with a run option, or a run lacks a model", () => {
    const mixed = [["--case", "a1"], ["--model", MODEL], ["--split", "train"], ["--dry-run"]]
    const argsOf = (raw: string): string[][] => [...mixed.map((option) => ["K4", "--regrade", raw, ...option]), ["K4"]]
    it("rejects every combination", () => {
      box.seedSuite(box.askScenario(), box.editScenario())
      const raw = box.writeRawDir("K4-mixed", suiteRuns())
      for (const args of argsOf(raw)) {
        const completed = box.runEval(...args)
        assert.equal(completed.status, 2, `${args.join(" ")}: ${completed.stderr}`)
      }
      assert.deepEqual([box.evalLines(), box.stubCalls()], [[], []])
    })
  })

  it("exitTwo_whenRepeatIsNotAPositiveInteger", () => {
    box.seedSuite(box.askScenario(), box.editScenario())
    for (const value of ["0", "-1", "two"]) {
      const completed = box.runEval("K4", "--model", MODEL, "--repeat", value)
      assert.equal(completed.status, 2, `${value}: ${completed.stderr}`)
    }
  })
})
