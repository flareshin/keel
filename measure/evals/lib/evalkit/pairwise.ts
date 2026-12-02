import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { CLAUDE_BINARY } from "./runner.ts"

export const DEFAULT_JUDGE_MODEL = "claude-fable-5-2"
const JUDGE_MAX_TURNS = 6
const WORK_DIR_PREFIX = "pair-"
const PICK_LINE = /^PICK:\s*(A|B|TIE)$/i
const MARKDOWN_MARKS = /[*_`]/g
const NO_PICK = "no PICK line in the reply"

export type Letter = "A" | "B"
export type Pick = Letter | "tie"
export type Arm = "base" | "candidate"
export type Winner = Arm | "tie"

export interface JudgeReply {
  text: string | null
  model: string | null
  fault: string | null
}

export type Judge = (prompt: string, workDir: string) => JudgeReply

export interface PairInput {
  base: string
  candidate: string
}

export interface ComparisonInput {
  pairs: PairInput[]
  task: string
  criterion: string
  seed: number
  judge: Judge
}

export interface Judgement {
  candidate_as: Letter
  pick: Pick | null
  winner: Winner | null
  fault: string | null
}

export interface PairResult {
  base: string
  candidate: string
  judgements: Judgement[]
  winner: Winner | null
}

export interface Counts {
  candidate: number
  base: number
  tie: number
  faults: number
}

export interface ComparisonResult {
  seed: number
  judge_models: string[]
  pairs: PairResult[]
  counts: Counts
  preferred: Arm | null
}

export function comparePairs(input: ComparisonInput): ComparisonResult {
  const nextUnit = seededUnitInterval(input.seed)
  const models = new Set<string>()
  const pairs = input.pairs.map((pair) => {
    const firstCandidateLetter: Letter = nextUnit() < 0.5 ? "A" : "B"
    const judgements = [firstCandidateLetter, otherLetter(firstCandidateLetter)].map((candidateLetter) => {
      const { judgement, model } = judgeOnce(pair, candidateLetter, input)
      if (model !== null) models.add(model)
      return judgement
    })
    return { base: pair.base, candidate: pair.candidate, judgements, winner: pairWinner(judgements) }
  })
  const counts = countWinners(pairs)
  return { seed: input.seed, judge_models: [...models].sort(), pairs, counts, preferred: preferredArm(counts, pairs.length) }
}

export function parsePick(text: string): Pick | null {
  const pickLines = text.split("\n").map((line) => line.replace(MARKDOWN_MARKS, "").trim()).filter((line) => /^PICK:/i.test(line))
  const match = PICK_LINE.exec(pickLines.at(-1) ?? "")
  if (match === null) return null
  const letter = (match[1] ?? "").toUpperCase()
  return letter === "TIE" ? "tie" : (letter as Letter)
}

export function judgeCommand(model: string): string[] {
  return [
    CLAUDE_BINARY, "-p", "--model", model, "--output-format", "stream-json", "--verbose",
    "--settings", '{"disableAllHooks":true}', "--tools", "Read", "--disallowedTools", "Bash,Edit,Write", "--strict-mcp-config",
    "--max-turns", String(JUDGE_MAX_TURNS), "--no-session-persistence",
  ]
}

export function judgePrompt(task: string, criterion: string, nameA: string, nameB: string): string {
  return [
    `Two outputs of the same task are in the current directory: ${nameA} and ${nameB}. Read both, then judge which one better meets the criterion.`,
    "",
    "Task:",
    task.trim(),
    "",
    "Criterion:",
    criterion.trim(),
    "",
    "Judge only what the files contain; their names say nothing about how either was made. Ties are allowed when neither is better.",
    "End your answer with exactly one line: PICK: A, PICK: B or PICK: TIE.",
  ].join("\n")
}

function judgeOnce(pair: PairInput, candidateLetter: Letter, input: ComparisonInput): { judgement: Judgement; model: string | null } {
  const shown: Record<Letter, string> = candidateLetter === "A" ? { A: pair.candidate, B: pair.base } : { A: pair.base, B: pair.candidate }
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), WORK_DIR_PREFIX))
  try {
    const nameA = copyAs(shown.A, workDir, "A")
    const nameB = copyAs(shown.B, workDir, "B")
    const reply = input.judge(judgePrompt(input.task, input.criterion, nameA, nameB), workDir)
    return { judgement: judgementOf(reply, candidateLetter), model: reply.model }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
}

function copyAs(source: string, workDir: string, letter: Letter): string {
  const name = letter + path.extname(source)
  fs.copyFileSync(source, path.join(workDir, name))
  return name
}

function judgementOf(reply: JudgeReply, candidateLetter: Letter): Judgement {
  if (reply.fault !== null || reply.text === null) return { candidate_as: candidateLetter, pick: null, winner: null, fault: reply.fault ?? NO_PICK }
  const pick = parsePick(reply.text)
  if (pick === null) return { candidate_as: candidateLetter, pick: null, winner: null, fault: NO_PICK }
  return { candidate_as: candidateLetter, pick, winner: winnerOfPick(pick, candidateLetter), fault: null }
}

function winnerOfPick(pick: Pick, candidateLetter: Letter): Winner {
  if (pick === "tie") return "tie"
  return pick === candidateLetter ? "candidate" : "base"
}

function pairWinner(judgements: Judgement[]): Winner | null {
  const winners = judgements.map((judgement) => judgement.winner)
  if (winners.some((winner) => winner === null)) return null
  return winners.every((winner) => winner === winners[0]) ? (winners[0] ?? null) : "tie"
}

function countWinners(pairs: PairResult[]): Counts {
  const counts: Counts = { candidate: 0, base: 0, tie: 0, faults: 0 }
  for (const pair of pairs) {
    if (pair.winner === null) counts.faults++
    else counts[pair.winner]++
  }
  return counts
}

function preferredArm(counts: Counts, pairCount: number): Arm | null {
  if (counts.faults > 0) return null
  const needed = Math.ceil((2 * pairCount) / 3)
  if (counts.candidate >= needed) return "candidate"
  if (counts.base >= needed) return "base"
  return null
}

function otherLetter(letter: Letter): Letter {
  return letter === "A" ? "B" : "A"
}

function seededUnitInterval(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}
