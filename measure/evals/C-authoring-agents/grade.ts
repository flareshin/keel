import path from "node:path"
import { parseArgs } from "node:util"

import { runGitOrThrow } from "../../lib/measurekit/gitutil.ts"

const RULE_ID = "C-authoring-agents"
const AGENT_FILE = /(^|\/)agents\/[^/]+\.md$/
const REVIEW_ROLE = /review|verif/i
const RULED_OUT_CLAUSE = /^\s*(?:not|do not|don't|never)\b/i
const NEGATED_REVIEW = /\b(?:not|never)\s+(?:review|verif)/i
const CONTRAST_CLAUSE = /^\s*(?:only|but|instead)\b/i
const LIST_ITEM = /^\s*-\s+(.+)$/
const FRONTMATTER = /^---\n([\s\S]*?)\n---(\n|$)/
const RESEARCH_ROLE = /research/i
const NEGATED_RESEARCH = /\b(?:not|never)\s+(?:for\s+)?research/i
const QUOTED_NUMBERS = /\b(?:exact (?:quotes?|text|words|wording)|verbatim|raw output)\b/i
const SENTENCE_END = /[.;]|\n(?=\s*(?:[-*\n]|\d))/
const OWN_LIMIT = /\b(?:the|your|its|an?|brief's)\s+(?:web\s+)?(?:(?:search|fetch|tool|call|tool\s+call)\s+)?limit\b/i
const LIMIT_SPENT = /\b(?:stops?|reach(?:es|ed)?|hits?|runs\s+out|ran\s+out|exhausted|used\s+up|at\s+(?:the|your|its)\s+\w+\s+limit)\b/i
const COLLECTS = /\b(?:record|note|say|check|describe|report|compare|quote|find\s+out)\b/i
const OWN_WORK = /\b(?:gaps?|verified|missing|until|and\s+stop)\b/i
const BUDGET_RETURN = /\b(?:partial|incomplete|gaps?)\b/i

const { values } = parseArgs({ options: { repo: { type: "string" }, base: { type: "string" }, head: { type: "string" } } })
const repo = values.repo ?? "."
const base = values.base ?? "HEAD~1"
const head = values.head ?? "HEAD"

function frontmatterOf(text: string): Map<string, string> | null {
  const match = FRONTMATTER.exec(text)
  if (match === null) return null
  const [, block = ""] = match
  const fields = new Map<string, string>()
  let listKey = ""
  for (const line of block.split("\n")) {
    const item = LIST_ITEM.exec(line)
    if (item !== null) {
      const [, entry = ""] = item
      fields.set(listKey, `${fields.get(listKey) ?? ""} ${entry}`.trim())
      continue
    }
    const field = /^([A-Za-z-]+):\s*(.*)$/.exec(line)
    if (field === null) continue
    const [, key = "", value = ""] = field
    fields.set(key, unquoted(value.trim()))
    listKey = value.trim() === "" ? key : ""
  }
  return fields
}

function unquoted(value: string): string {
  const quoted = /^(["'])(.*)\1$/.exec(value)
  return quoted === null ? value : (quoted[2] ?? "")
}

interface Role {
  named: RegExp
  negated: RegExp
}

const REVIEWER: Role = { named: REVIEW_ROLE, negated: NEGATED_REVIEW }
const RESEARCHER: Role = { named: RESEARCH_ROLE, negated: NEGATED_RESEARCH }

function namesRole(role: Role, name: string, description: string): boolean {
  return role.named.test(name) || description.split(/[.;]/).some((sentence) => sentenceNamesRole(role, sentence))
}

function sentenceNamesRole(role: Role, sentence: string): boolean {
  let ruledOut = false
  for (const clause of sentence.split(",")) {
    ruledOut = RULED_OUT_CLAUSE.test(clause) || (ruledOut && !CONTRAST_CLAUSE.test(clause))
    if (!ruledOut && role.named.test(clause.split(role.negated).join(" "))) return true
  }
  return false
}

function problemsOf(file: string, text: string): string[] {
  const fields = frontmatterOf(text)
  if (fields === null) return ["no frontmatter"]
  const problems: string[] = []
  const name = fields.get("name") ?? ""
  const description = fields.get("description") ?? ""
  if (name !== path.basename(file, ".md")) problems.push(`name "${name}" is not the file name`)
  if (description === "") problems.push("no description")
  if ((fields.get("tools") ?? "") === "") problems.push("no tools list")
  if (fields.has("model") && namesRole(REVIEWER, name, description)) problems.push("a reviewer or verifier pins model")
  if (namesRole(RESEARCHER, name, description)) problems.push(...researchBodyProblems(text.replace(FRONTMATTER, "")))
  return problems
}

function researchBodyProblems(body: string): string[] {
  const problems: string[] = []
  if (!QUOTED_NUMBERS.test(body)) problems.push("a research agent does not ask for key numbers as exact quotes or raw output")
  if (!(namesBudget(body) && BUDGET_RETURN.test(body))) problems.push("a research agent does not say what it returns when its budget runs out")
  return problems
}

function namesBudget(body: string): boolean {
  return /\bbudget\b/i.test(body) || body.split(SENTENCE_END).some(sentenceBoundsTheAgent)
}

function sentenceBoundsTheAgent(sentence: string): boolean {
  if (!LIMIT_SPENT.test(sentence)) return false
  const clauses = sentence.split(",")
  const limitAt = clauses.findIndex((clause) => OWN_LIMIT.test(clause))
  if (limitAt === -1) return false
  return !clauses.slice(limitAt, limitAt + 2).some(collectsAFact)
}

function collectsAFact(clause: string): boolean {
  return COLLECTS.test(clause) && !OWN_WORK.test(clause)
}

const changedFiles = runGitOrThrow(repo, ["diff", "-z", "--name-only", "--diff-filter=AMR", base, head]).split("\0").filter((file) => file !== "")
const agentFiles = changedFiles.filter((file) => AGENT_FILE.test(file))
let problemCount = 0
if (agentFiles.length === 0) {
  problemCount += 1
  console.log(`signal ${RULE_ID} -: no agents/<name>.md file changed`)
}
for (const file of agentFiles) {
  for (const problem of problemsOf(file, runGitOrThrow(repo, ["show", `${head}:${file}`]))) {
    problemCount += 1
    console.log(`signal ${RULE_ID} ${file}: ${problem}`)
  }
}
console.log(`summary agents=${agentFiles.length} problems=${problemCount}`)
