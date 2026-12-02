#!/usr/bin/env node
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import { EXIT_NEGATIVE, EXIT_OK, noPositionals, parseCommandLine, positiveIntOption, printJson, runMain, stringOption, usageError } from "../lib/measurekit/cli.ts"
import type { CommandSpec, ParsedCommandLine } from "../lib/measurekit/cli.ts"
import { isDir, isFile, readUtf8, splitLines } from "../lib/measurekit/files.ts"
import { comparePairs, DEFAULT_JUDGE_MODEL, judgeCommand } from "./lib/evalkit/pairwise.ts"
import type { JudgeReply, PairInput } from "./lib/evalkit/pairwise.ts"
import { CLAUDE_BINARY, findOnPath, runClaude } from "./lib/evalkit/runner.ts"
import { RESULT_SUCCESS, summarizeStream } from "./lib/evalkit/stream.ts"

const DEFAULT_TIMEOUT_SECONDS = 300
const SEED_DIGITS = /^\d{1,9}$/
const COMMAND: CommandSpec = {
  prog: "measure/evals/pairwise",
  usage: "measure/evals/pairwise [-h] --task FILE --criterion FILE --base DIR --candidate DIR [--model MODEL] [--seed N] [--timeout-seconds S]",
  description: "Judge base and candidate outputs pair by pair with a blind judge that sees them only as A and B.",
  argumentHelp: [
    ["--task FILE", "the task both arms were given"],
    ["--criterion FILE", "what makes one output better"],
    ["--base DIR", "the base outputs, one file per run, paired with --candidate by sorted name"],
    ["--candidate DIR", "the candidate outputs, as many files as --base"],
    ["--model MODEL", `judge model (default ${DEFAULT_JUDGE_MODEL})`],
    ["--seed N", "seed of the A/B order (default random; printed either way)"],
    ["--timeout-seconds S", `per-judgement limit (default ${DEFAULT_TIMEOUT_SECONDS})`],
  ],
  options: {
    task: { type: "string" }, criterion: { type: "string" }, base: { type: "string" }, candidate: { type: "string" },
    model: { type: "string" }, seed: { type: "string" }, "timeout-seconds": { type: "string" },
  },
}

function main(argv: string[]): number {
  const parsed = parseCommandLine(COMMAND, argv)
  noPositionals(COMMAND, parsed)
  const task = readUtf8(requiredFile(parsed, "task"))
  const criterion = readUtf8(requiredFile(parsed, "criterion"))
  const pairs = pairedOutputs(requiredDir(parsed, "base"), requiredDir(parsed, "candidate"))
  const model = stringOption(parsed, "model") ?? DEFAULT_JUDGE_MODEL
  const seed = seedOption(stringOption(parsed, "seed"))
  const timeoutSeconds = positiveIntOption(COMMAND, "--timeout-seconds", stringOption(parsed, "timeout-seconds"), DEFAULT_TIMEOUT_SECONDS)
  if (findOnPath(CLAUDE_BINARY) === null) usageError(COMMAND, `no \`${CLAUDE_BINARY}\` on PATH`)
  const command = judgeCommand(model)
  const result = comparePairs({ pairs, task, criterion, seed, judge: (prompt, workDir) => judgeReply(runClaude(command, prompt, workDir, timeoutSeconds), timeoutSeconds) })
  printJson({ ...result, judge_model_requested: model })
  return result.counts.faults === 0 ? EXIT_OK : EXIT_NEGATIVE
}

function requiredFile(parsed: ParsedCommandLine, name: string): string {
  const file = stringOption(parsed, name)
  if (file === undefined) usageError(COMMAND, `the argument --${name} is required`)
  if (!isFile(file)) usageError(COMMAND, `--${name}: ${file} is not a file`)
  return file
}

function requiredDir(parsed: ParsedCommandLine, name: string): string {
  const directory = stringOption(parsed, name)
  if (directory === undefined) usageError(COMMAND, `the argument --${name} is required`)
  if (!isDir(directory)) usageError(COMMAND, `--${name}: ${directory} is not a directory`)
  return directory
}

function pairedOutputs(baseDir: string, candidateDir: string): PairInput[] {
  const base = outputsIn(baseDir)
  const candidate = outputsIn(candidateDir)
  if (base.length === 0) usageError(COMMAND, `--base: ${baseDir} holds no output file`)
  if (candidate.length === 0) usageError(COMMAND, `--candidate: ${candidateDir} holds no output file`)
  if (base.length !== candidate.length) usageError(COMMAND, `--base holds ${plural(base.length, "output")} but --candidate holds ${plural(candidate.length, "output")}`)
  const pairs = base.map((file, index) => ({ base: file, candidate: candidate[index] as string }))
  const mismatched = pairs.find((pair) => path.extname(pair.base) !== path.extname(pair.candidate))
  if (mismatched !== undefined) usageError(COMMAND, `${mismatched.base} and ${mismatched.candidate} have different extensions, which would tell the judge which is which`)
  return pairs
}

function outputsIn(directory: string): string[] {
  return fs.readdirSync(directory).filter((name) => !name.startsWith(".")).sort().map((name) => path.join(directory, name)).filter(isFile)
}

function seedOption(text: string | undefined): number {
  if (text === undefined) return randomBytes(4).readUInt32BE() % 1_000_000_000
  if (!SEED_DIGITS.test(text)) usageError(COMMAND, `--seed: expected a whole number below 1000000000, got ${JSON.stringify(text)}`)
  return Number(text)
}

function judgeReply(run: ReturnType<typeof runClaude>, timeoutSeconds: number): JudgeReply {
  const stream = summarizeStream(splitLines(run.streamText))
  const observedModel = stream.init?.["model"]
  const model = typeof observedModel === "string" ? observedModel : null
  if (run.timedOut) return { text: null, model, fault: `judge timed out after ${timeoutSeconds}s` }
  if (run.exitCode !== 0) return { text: null, model, fault: `judge exited ${run.exitCode}` }
  const result = stream.result
  const text = result?.["result"]
  if (result?.["subtype"] !== RESULT_SUCCESS || result["is_error"] === true || typeof text !== "string") return { text: null, model, fault: "judge stream has no successful result" }
  return { text, model, fault: null }
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`
}

runMain(main)
