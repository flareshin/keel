import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, describe, it } from "node:test"

import { comparePairs, DEFAULT_JUDGE_MODEL, judgeCommand, parsePick } from "../../measure/evals/lib/evalkit/pairwise.ts"
import type { JudgeReply } from "../../measure/evals/lib/evalkit/pairwise.ts"
import { CHECKOUT } from "./helpers.ts"

const PAIRWISE = path.join(CHECKOUT, "measure", "evals", "pairwise.ts")
const TASK = "Write a greeting for the home screen."
const CRITERION = "The greeting that reads warmer wins."
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pairwise-test-")))

after(() => fs.rmSync(scratch, { recursive: true, force: true }))

interface JudgeCall {
  prompt: string
  files: Record<string, string>
}

function writeArm(name: string, texts: string[], extension = ".txt"): string[] {
  const directory = path.join(scratch, name)
  fs.mkdirSync(directory, { recursive: true })
  return texts.map((text, index) => {
    const file = path.join(directory, `run-${index + 1}${extension}`)
    fs.writeFileSync(file, text)
    return file
  })
}

function filesIn(directory: string): Record<string, string> {
  return Object.fromEntries(fs.readdirSync(directory).sort().map((name) => [name, fs.readFileSync(path.join(directory, name), "utf8")]))
}

function recordingJudge(answer: (files: Record<string, string>) => string, model = "claude-fable-5-2"): { calls: JudgeCall[]; judge: (prompt: string, workDir: string) => JudgeReply } {
  const calls: JudgeCall[] = []
  const judge = (prompt: string, workDir: string): JudgeReply => {
    const files = filesIn(workDir)
    calls.push({ prompt, files })
    return { text: answer(files), model, fault: null }
  }
  return { calls, judge }
}

function pickFileHolding(word: string): (files: Record<string, string>) => string {
  return (files) => {
    const name = Object.keys(files).find((file) => files[file]?.includes(word))
    return `Reasoning here.\nPICK: ${name?.charAt(0) ?? "TIE"}`
  }
}

function pairsOf(base: string[], candidate: string[]): { base: string; candidate: string }[] {
  return base.map((file, index) => ({ base: file, candidate: candidate[index] ?? "" }))
}

describe("pairwise blinds the judge to which output is which", () => {
  it("shows the judge each pair as A and B files and keeps arm names and source paths out of the prompt", () => {
    const base = writeArm("blind-base", ["Hello."])
    const candidate = writeArm("blind-candidate", ["Welcome back, friend!"])
    const { calls, judge } = recordingJudge(pickFileHolding("friend"))
    comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 7, judge })
    assert.equal(calls.length, 2)
    for (const call of calls) {
      assert.deepEqual(Object.keys(call.files), ["A.txt", "B.txt"])
      assert.deepEqual(Object.values(call.files).sort(), ["Hello.", "Welcome back, friend!"])
      for (const leak of ["base", "candidate", "baseline", scratch, "blind-", "run-1"]) assert.ok(!call.prompt.toLowerCase().includes(leak.toLowerCase()), `prompt leaks ${leak}`)
      assert.ok(call.prompt.includes(TASK) && call.prompt.includes(CRITERION))
      assert.match(call.prompt, /A\.txt/)
      assert.match(call.prompt, /B\.txt/)
    }
  })

  it("judges every pair twice with the outputs swapped between A and B", () => {
    const base = writeArm("swap-base", ["one", "two", "three"])
    const candidate = writeArm("swap-candidate", ["uno", "dos", "tres"])
    const { calls, judge } = recordingJudge(() => "PICK: TIE")
    const result = comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 3, judge })
    assert.equal(calls.length, 6)
    for (let pair = 0; pair < 3; pair++) {
      const [first, second] = [calls[2 * pair], calls[2 * pair + 1]]
      assert.equal(first?.files["A.txt"], second?.files["B.txt"])
      assert.equal(first?.files["B.txt"], second?.files["A.txt"])
      const shown = result.pairs[pair]?.judgements.map((judgement) => judgement.candidate_as)
      assert.deepEqual([...(shown ?? [])].sort(), ["A", "B"])
    }
  })

  it("orders the arms the same way for the same seed and records the seed", () => {
    const base = writeArm("seed-base", ["a", "b", "c", "d", "e", "f"])
    const candidate = writeArm("seed-candidate", ["1", "2", "3", "4", "5", "6"])
    const orders = (seed: number): string[] => {
      const result = comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed, judge: recordingJudge(() => "PICK: TIE").judge })
      assert.equal(result.seed, seed)
      return result.pairs.map((pair) => pair.judgements[0]?.candidate_as ?? "")
    }
    assert.deepEqual(orders(11), orders(11))
    const firstShown = new Set([0, 1, 2, 3, 4, 5, 6, 7].flatMap((seed) => orders(seed)))
    assert.deepEqual([...firstShown].sort(), ["A", "B"])
  })
})

describe("pairwise counts a pair for an arm only when both orders agree", () => {
  it("prefers the candidate when it wins two of three pairs in both orders", () => {
    const base = writeArm("win-base", ["Hello.", "Hi.", "Welcome, warm friend!"])
    const candidate = writeArm("win-candidate", ["Welcome back, warm friend!", "So glad you are here, warm friend!", "Hey."])
    const { judge } = recordingJudge(pickFileHolding("warm"))
    const result = comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 5, judge })
    assert.deepEqual(result.pairs.map((pair) => pair.winner), ["candidate", "candidate", "base"])
    assert.deepEqual(result.counts, { candidate: 2, base: 1, tie: 0, faults: 0 })
    assert.equal(result.preferred, "candidate")
  })

  it("counts a pair as a tie when the judge picks the same letter in both orders", () => {
    const base = writeArm("letter-base", ["Hello."])
    const candidate = writeArm("letter-candidate", ["Hi."])
    const result = comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 1, judge: recordingJudge(() => "PICK: A").judge })
    assert.equal(result.pairs[0]?.winner, "tie")
    assert.deepEqual(result.counts, { candidate: 0, base: 0, tie: 1, faults: 0 })
    assert.equal(result.preferred, null)
  })

  it("counts a pair as a tie when one order picks an arm and the other picks TIE", () => {
    const base = writeArm("half-base", ["Hello."])
    const candidate = writeArm("half-candidate", ["warm hello"])
    let call = 0
    const judge = (_prompt: string, workDir: string): JudgeReply => {
      call++
      return { text: call === 1 ? pickFileHolding("warm")(filesIn(workDir)) : "PICK: TIE", model: null, fault: null }
    }
    const result = comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 1, judge })
    assert.deepEqual(result.pairs[0]?.judgements.map((judgement) => judgement.winner), ["candidate", "tie"])
    assert.equal(result.pairs[0]?.winner, "tie")
  })

  it("copies a binary output byte for byte under its own extension", () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x80])
    const directory = path.join(scratch, "binary")
    fs.mkdirSync(directory, { recursive: true })
    const base = path.join(directory, "base.png")
    const candidate = path.join(directory, "candidate.png")
    fs.writeFileSync(base, bytes)
    fs.writeFileSync(candidate, Buffer.from([1, 2, 3]))
    const copies: Record<string, Buffer> = {}
    comparePairs({ pairs: [{ base, candidate }], task: TASK, criterion: CRITERION, seed: 1, judge: (prompt, workDir) => {
      for (const name of fs.readdirSync(workDir)) copies[name] = fs.readFileSync(path.join(workDir, name))
      assert.match(prompt, /A\.png/)
      return { text: "PICK: TIE", model: null, fault: null }
    } })
    assert.deepEqual(Object.keys(copies).sort(), ["A.png", "B.png"])
    assert.ok(Object.values(copies).some((copy) => copy.equals(bytes)))
  })

  it("counts a judge tie as a tie", () => {
    const base = writeArm("tie-base", ["Hello."])
    const candidate = writeArm("tie-candidate", ["Hi."])
    const result = comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 1, judge: recordingJudge(() => "PICK: TIE").judge })
    assert.equal(result.pairs[0]?.winner, "tie")
  })

  it("prefers no arm when neither wins two of three", () => {
    const base = writeArm("split-base", ["warm one", "Hi.", "same"])
    const candidate = writeArm("split-candidate", ["Hey.", "warm two", "same"])
    const { judge } = recordingJudge(pickFileHolding("warm"))
    const result = comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 9, judge })
    assert.deepEqual(result.counts, { candidate: 1, base: 1, tie: 1, faults: 0 })
    assert.equal(result.preferred, null)
  })

  it("prefers the base when the base wins two of three", () => {
    const base = writeArm("lose-base", ["warm one", "warm two", "Hi."])
    const candidate = writeArm("lose-candidate", ["Hey.", "Yo.", "Hello."])
    const result = comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 2, judge: recordingJudge(pickFileHolding("warm")).judge })
    assert.equal(result.preferred, "base")
  })

  it("needs two thirds of the pairs, rounded up, for a preference", () => {
    const winsOf = (wins: number, pairs: number): string | null => {
      const base = writeArm(`share-${wins}-${pairs}-base`, Array.from({ length: pairs }, () => "plain"))
      const candidate = writeArm(`share-${wins}-${pairs}-candidate`, Array.from({ length: pairs }, (_, index) => (index < wins ? "warm" : "plain")))
      return comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 6, judge: recordingJudge(pickFileHolding("warm")).judge }).preferred
    }
    assert.equal(winsOf(2, 4), null)
    assert.equal(winsOf(3, 4), "candidate")
    assert.equal(winsOf(3, 5), null)
    assert.equal(winsOf(4, 5), "candidate")
    assert.equal(winsOf(1, 1), "candidate")
  })

  it("counts a reply with no pick as a fault, never a tie, and then prefers no arm", () => {
    const base = writeArm("fault-base", ["warm", "warm", "warm"])
    const candidate = writeArm("fault-candidate", ["cold", "cold", "cold"])
    let call = 0
    const judge = (_prompt: string, workDir: string): JudgeReply => {
      call++
      if (call === 1) return { text: "I cannot decide.", model: "claude-fable-5-2", fault: null }
      return { text: pickFileHolding("warm")(filesIn(workDir)), model: "claude-fable-5-2", fault: null }
    }
    const result = comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 4, judge })
    assert.equal(result.pairs[0]?.winner, null)
    assert.equal(result.pairs[0]?.judgements[0]?.fault, "no PICK line in the reply")
    assert.deepEqual(result.counts, { candidate: 0, base: 2, tie: 0, faults: 1 })
    assert.equal(result.preferred, null)
  })

  it("counts a failed judge run as a fault with its reason", () => {
    const base = writeArm("failed-base", ["a"])
    const candidate = writeArm("failed-candidate", ["b"])
    const judge = (): JudgeReply => ({ text: null, model: null, fault: "judge timed out" })
    const result = comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 4, judge })
    assert.equal(result.pairs[0]?.judgements[0]?.fault, "judge timed out")
    assert.equal(result.counts.faults, 1)
  })

  it("reports the models the judge stream named, not the model it was asked for", () => {
    const base = writeArm("model-base", ["a"])
    const candidate = writeArm("model-candidate", ["b"])
    const result = comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 4, judge: recordingJudge(() => "PICK: TIE", "claude-opus-5-5").judge })
    assert.deepEqual(result.judge_models, ["claude-opus-5-5"])
  })

  it("removes the judge's work directories", () => {
    const base = writeArm("cleanup-base", ["a"])
    const candidate = writeArm("cleanup-candidate", ["b"])
    const seen: string[] = []
    comparePairs({ pairs: pairsOf(base, candidate), task: TASK, criterion: CRITERION, seed: 4, judge: (_prompt, workDir) => {
      seen.push(workDir)
      return { text: "PICK: TIE", model: null, fault: null }
    } })
    assert.equal(seen.length, 2)
    for (const directory of seen) assert.equal(fs.existsSync(directory), false)
  })
})

describe("pairwise reads the judge's pick from its last PICK line", () => {
  it("reads A, B and TIE in any case, with markdown emphasis or code marks", () => {
    assert.equal(parsePick("text\nPICK: A"), "A")
    assert.equal(parsePick("text\n**PICK: B**\n"), "B")
    assert.equal(parsePick("text\n`pick: tie`"), "tie")
  })

  it("takes the last PICK line when the reply holds several", () => {
    assert.equal(parsePick("PICK: A\nOn reflection:\nPICK: B"), "B")
  })

  it("reads no pick from a reply without one or with another letter", () => {
    assert.equal(parsePick("A is better."), null)
    assert.equal(parsePick("PICK: C"), null)
    assert.equal(parsePick("PICK: A or B"), null)
  })
})

describe("pairwise runs the judge with only the Read tool", () => {
  it("asks for the given model, reads files only and runs without hooks or session persistence", () => {
    const command = judgeCommand("claude-fable-5-2")
    assert.equal(command[command.indexOf("--model") + 1], "claude-fable-5-2")
    assert.equal(command[command.indexOf("--tools") + 1], "Read")
    for (const flag of ["-p", "--no-session-persistence", "--strict-mcp-config"]) assert.ok(command.includes(flag), flag)
    assert.equal(command[command.indexOf("--settings") + 1], '{"disableAllHooks":true}')
  })

  it("disallows Bash, Edit and Write, so a hooks-off judge can never change a file", () => {
    const command = judgeCommand("claude-fable-5-2")
    const disallowed = command[command.indexOf("--disallowedTools") + 1]?.split(",") ?? []
    for (const tool of ["Bash", "Edit", "Write"]) assert.ok(disallowed.includes(tool), `${tool} in ${JSON.stringify(command)}`)
  })

  it("defaults the judge to Fable", () => {
    assert.equal(DEFAULT_JUDGE_MODEL, "claude-fable-5-2")
  })
})

function writeStub(directory: string): void {
  fs.mkdirSync(directory, { recursive: true })
  const stub = [
    "#!/usr/bin/env node",
    "const fs = require('node:fs')",
    "const prompt = fs.readFileSync(0, 'utf8')",
    "fs.appendFileSync(process.env.PAIRWISE_STUB_LOG, JSON.stringify({ argv: process.argv.slice(2), files: fs.readdirSync('.').sort(), prompt }) + '\\n')",
    "const name = fs.readdirSync('.').find((file) => fs.readFileSync(file, 'utf8').includes('warm'))",
    "const pick = name === undefined ? 'TIE' : name.charAt(0)",
    "process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-fable-5-2' }) + '\\n')",
    "process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Because.\\nPICK: ' + pick }) + '\\n')",
  ].join("\n")
  fs.writeFileSync(path.join(directory, "claude"), stub, { mode: 0o755 })
}

function runCli(args: string[], stubDir: string, log: string): { status: number | null; stdout: string; stderr: string } {
  const env = { ...process.env, PATH: stubDir + path.delimiter + (process.env["PATH"] ?? ""), PAIRWISE_STUB_LOG: log }
  const result = spawnSync("node", [PAIRWISE, ...args], { encoding: "utf8", env })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

describe("measure/evals/pairwise command", () => {
  const stubDir = path.join(scratch, "stub-bin")
  writeStub(stubDir)
  const taskFile = path.join(scratch, "task.md")
  const criterionFile = path.join(scratch, "criterion.md")
  fs.writeFileSync(taskFile, TASK)
  fs.writeFileSync(criterionFile, CRITERION)

  it("judges the paired files of two directories and prints the preference", () => {
    writeArm("cli-base", ["Hello.", "Hi.", "warm hello"])
    writeArm("cli-candidate", ["warm welcome", "warm hi", "Hey."])
    const log = path.join(scratch, "cli-calls.jsonl")
    const run = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "cli-base"), "--candidate", path.join(scratch, "cli-candidate"), "--seed", "13"], stubDir, log)
    assert.equal(run.status, 0, run.stderr)
    const output = JSON.parse(run.stdout) as { preferred: string; counts: object; seed: number; judge_model_requested: string; judge_models: string[]; pairs: { base: string; candidate: string }[] }
    assert.equal(output.preferred, "candidate")
    assert.deepEqual(output.counts, { candidate: 2, base: 1, tie: 0, faults: 0 })
    assert.equal(output.seed, 13)
    assert.equal(output.judge_model_requested, "claude-fable-5-2")
    assert.deepEqual(output.judge_models, ["claude-fable-5-2"])
    assert.equal(output.pairs[0]?.base, path.join(scratch, "cli-base", "run-1.txt"))
    const calls = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { argv: string[]; files: string[]; prompt: string })
    assert.equal(calls.length, 6)
    for (const call of calls) {
      assert.deepEqual(call.files, ["A.txt", "B.txt"])
      assert.equal(call.argv[call.argv.indexOf("--model") + 1], "claude-fable-5-2")
      assert.ok(!call.prompt.includes("cli-base") && !call.prompt.includes("cli-candidate"))
    }
  })

  it("exits 1 when a judgement faulted", () => {
    writeArm("cli-fault-base", ["a"])
    writeArm("cli-fault-candidate", ["b"])
    const brokenStub = path.join(scratch, "broken-bin")
    fs.mkdirSync(brokenStub, { recursive: true })
    fs.writeFileSync(path.join(brokenStub, "claude"), "#!/bin/sh\ncat >/dev/null\nexit 3\n", { mode: 0o755 })
    const run = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "cli-fault-base"), "--candidate", path.join(scratch, "cli-fault-candidate"), "--seed", "1"], brokenStub, path.join(scratch, "unused.jsonl"))
    assert.equal(run.status, 1, run.stderr)
    const output = JSON.parse(run.stdout) as { counts: { faults: number }; preferred: string | null; pairs: { judgements: { fault: string }[] }[] }
    assert.equal(output.counts.faults, 1)
    assert.equal(output.preferred, null)
    assert.equal(output.pairs[0]?.judgements[0]?.fault, "judge exited 3")
  })

  it("skips dotfiles and subdirectories when pairing outputs", () => {
    writeArm("skip-base", ["Hello."])
    writeArm("skip-candidate", ["warm hello"])
    fs.writeFileSync(path.join(scratch, "skip-base", ".DS_Store"), "x")
    fs.mkdirSync(path.join(scratch, "skip-candidate", "nested"), { recursive: true })
    const run = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "skip-base"), "--candidate", path.join(scratch, "skip-candidate"), "--seed", "1"], stubDir, path.join(scratch, "skip-calls.jsonl"))
    assert.equal(run.status, 0, run.stderr)
    assert.equal((JSON.parse(run.stdout) as { pairs: unknown[] }).pairs.length, 1)
  })

  for (const [label, result] of [
    ["an error subtype", { type: "result", subtype: "error_max_turns", is_error: false, result: "PICK: A" }],
    ["a success flagged as an error", { type: "result", subtype: "success", is_error: true, result: "PICK: A" }],
  ] as const) {
    it(`counts a judge whose result has ${label} as a fault`, () => {
      const name = label.replace(/\W+/g, "-")
      writeArm(`${name}-base`, ["a"])
      writeArm(`${name}-candidate`, ["b"])
      const unfinishedStub = path.join(scratch, `${name}-bin`)
      fs.mkdirSync(unfinishedStub, { recursive: true })
      const init = { type: "system", subtype: "init", model: "claude-fable-5-2" }
      fs.writeFileSync(path.join(unfinishedStub, "claude"), `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${JSON.stringify(init)}' '${JSON.stringify(result)}'\n`, { mode: 0o755 })
      const run = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, `${name}-base`), "--candidate", path.join(scratch, `${name}-candidate`), "--seed", "1"], unfinishedStub, path.join(scratch, "unused.jsonl"))
      assert.equal(run.status, 1, run.stderr)
      const output = JSON.parse(run.stdout) as { judge_models: string[]; pairs: { judgements: { fault: string }[] }[] }
      assert.equal(output.pairs[0]?.judgements[0]?.fault, "judge stream has no successful result")
      assert.deepEqual(output.judge_models, ["claude-fable-5-2"])
    })
  }

  it("asks the judge for the model --model names", () => {
    writeArm("model-flag-base", ["Hello."])
    writeArm("model-flag-candidate", ["warm hello"])
    const log = path.join(scratch, "model-flag-calls.jsonl")
    const run = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "model-flag-base"), "--candidate", path.join(scratch, "model-flag-candidate"), "--seed", "1", "--model", "claude-opus-5-5"], stubDir, log)
    assert.equal(run.status, 0, run.stderr)
    assert.equal((JSON.parse(run.stdout) as { judge_model_requested: string }).judge_model_requested, "claude-opus-5-5")
    const calls = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { argv: string[] })
    assert.equal(calls.length, 2)
    for (const call of calls) assert.equal(call.argv[call.argv.indexOf("--model") + 1], "claude-opus-5-5")
  })

  it("refuses a pair whose two outputs have different extensions, since the extension would name the arm", () => {
    writeArm("ext-base", ["a"], ".md")
    writeArm("ext-candidate", ["b"], ".txt")
    const run = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "ext-base"), "--candidate", path.join(scratch, "ext-candidate")], stubDir, path.join(scratch, "unused.jsonl"))
    assert.equal(run.status, 2)
    assert.match(run.stderr, /run-1\.md and .*run-1\.txt have different extensions/)
  })

  it("counts a judge that runs past the time limit as a fault", () => {
    writeArm("slow-base", ["a"])
    writeArm("slow-candidate", ["b"])
    const slowStub = path.join(scratch, "slow-bin")
    fs.mkdirSync(slowStub, { recursive: true })
    fs.writeFileSync(path.join(slowStub, "claude"), "#!/bin/sh\ncat >/dev/null\nsleep 5\n", { mode: 0o755 })
    const run = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "slow-base"), "--candidate", path.join(scratch, "slow-candidate"), "--seed", "1", "--timeout-seconds", "1"], slowStub, path.join(scratch, "unused.jsonl"))
    assert.equal(run.status, 1, run.stderr)
    assert.equal((JSON.parse(run.stdout) as { pairs: { judgements: { fault: string }[] }[] }).pairs[0]?.judgements[0]?.fault, "judge timed out after 1s")
  })

  it("refuses a seed that is not a whole number", () => {
    writeArm("seed-arm", ["a"])
    const run = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "seed-arm"), "--candidate", path.join(scratch, "seed-arm"), "--seed", "x1"], stubDir, path.join(scratch, "unused.jsonl"))
    assert.equal(run.status, 2)
    assert.match(run.stderr, /--seed/)
    const tooLarge = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "seed-arm"), "--candidate", path.join(scratch, "seed-arm"), "--seed", "1000000000"], stubDir, path.join(scratch, "unused.jsonl"))
    assert.equal(tooLarge.status, 2)
    assert.match(tooLarge.stderr, /below 1000000000/)
    const largest = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "seed-arm"), "--candidate", path.join(scratch, "seed-arm"), "--seed", "999999999"], stubDir, path.join(scratch, "largest-seed.jsonl"))
    assert.equal(largest.status, 0, largest.stderr)
  })

  it("refuses to run with no claude on PATH", () => {
    writeArm("path-arm", ["a"])
    const result = spawnSync(process.execPath, [PAIRWISE, "--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "path-arm"), "--candidate", path.join(scratch, "path-arm")], { encoding: "utf8", env: { ...process.env, PATH: path.join(scratch, "empty-path") } })
    assert.equal(result.status, 2)
    assert.match(result.stderr, /no `claude` on PATH/)
  })

  it("refuses directories whose output counts differ", () => {
    writeArm("count-base", ["a", "b"])
    writeArm("count-candidate", ["a"])
    const run = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "count-base"), "--candidate", path.join(scratch, "count-candidate")], stubDir, path.join(scratch, "unused.jsonl"))
    assert.equal(run.status, 2)
    assert.match(run.stderr, /2 outputs .* 1 output/)
  })

  it("refuses an empty directory and a missing flag", () => {
    fs.mkdirSync(path.join(scratch, "empty-arm"), { recursive: true })
    writeArm("one-arm", ["a"])
    const empty = runCli(["--task", taskFile, "--criterion", criterionFile, "--base", path.join(scratch, "empty-arm"), "--candidate", path.join(scratch, "one-arm")], stubDir, path.join(scratch, "unused.jsonl"))
    assert.equal(empty.status, 2)
    assert.match(empty.stderr, /no output/)
    const missing = runCli(["--task", taskFile, "--base", path.join(scratch, "one-arm"), "--candidate", path.join(scratch, "one-arm")], stubDir, path.join(scratch, "unused.jsonl"))
    assert.equal(missing.status, 2)
    assert.match(missing.stderr, /--criterion/)
  })
})
