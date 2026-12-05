import fs from "node:fs"
import path from "node:path"

import { dataLines, readTsvRecords, TsvError } from "./datafiles.ts"
import { CHECKOUT_ROOT } from "./env.ts"
import { InvalidUtf8Error, isDir, isFile, isSymlink, isSystemError, splitLines, walkEntries, words } from "./files.ts"
import { GitError, runGitOrThrow } from "./gitutil.ts"

const GENERIC_RULES_PATH = path.join(CHECKOUT_ROOT, "measure", "boundary-generic.tsv")
const GENERIC_OFF_FILE = ["boundary", "generic-off.txt"]
const SWITCHABLE_GENERIC_RULES: readonly string[] = ["private-ipv4-10", "private-ipv4-172", "private-ipv4-192"]
const ZERO_SHA_PATTERN = /^0+$/
const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
const FILE_HEADER = "diff --git "
export const ADDED_TEXT_FLAGS: readonly string[] = [
  "--text", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--diff-filter=d",
  "--submodule=short", "--src-prefix=a/", "--dst-prefix=b/",
]
export const ADDED_TEXT_DIFF_ARGS: readonly string[] = ["-c", "core.quotePath=false", "diff", ...ADDED_TEXT_FLAGS]
const CHANGED_NAMES_ARGS = ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=d"]
const PATH_NAME_LINE = 0
const IGNORE_CASE_PREFIX = "(?i)"
const VERBATIM_LICENSE_PATH = "LICENSE"
const APACHE_2_0_BLOB = "d645695673349e3947e8e5ae42332d0ac3164cd7"

export type ScanLine = [string, number, string]

export class BoundaryUsageError extends Error {}

export interface Rule {
  name: string
  matches: (text: string) => boolean
}

export interface Hit {
  file: string
  line: number
  rule: string
}

export function loadRules(overlayDir: string, genericOnly: boolean, honourGenericOff: boolean): Rule[] {
  const rules = genericRules(genericOnly && honourGenericOff ? overlayDir : null)
  if (genericOnly) return rules
  const lexiconPath = path.join(overlayDir, "boundary", "lexicon.txt")
  if (!isFile(lexiconPath)) {
    throw new BoundaryUsageError(`overlay lexicon missing: ${lexiconPath} (set KEEL_OVERLAY_DIR or pass --generic-only)`)
  }
  const lexiconRules = dataLines(lexiconPath).map(([number, term]) => lexiconRule(`lexicon:${number}`, term))
  if (lexiconRules.length === 0) {
    throw new BoundaryUsageError(`overlay lexicon has no terms: ${lexiconPath}; an empty lexicon would pass every private term`)
  }
  rules.push(...lexiconRules)
  const regexPath = path.join(overlayDir, "boundary", "regex.txt")
  if (isFile(regexPath)) rules.push(...dataLines(regexPath).map(([number, pattern]) => regexRule(`regex:${number}`, pattern)))
  return rules
}

function genericRules(switchingOverlayDir: string | null): Rule[] {
  let records: Record<string, string>[]
  try {
    records = readTsvRecords(GENERIC_RULES_PATH, ["name", "regex"])
  } catch (error) {
    if (error instanceof TsvError || error instanceof InvalidUtf8Error || isSystemError(error)) throw new BoundaryUsageError(`generic rules unreadable: ${(error as Error).message}`)
    throw error
  }
  const off = genericRulesOff(switchingOverlayDir)
  return records.filter((record) => !off.has(record["name"] as string)).map((record) => regexRule("generic:" + record["name"], record["regex"] as string))
}

function genericRulesOff(overlayDir: string | null): Set<string> {
  if (overlayDir === null) return new Set()
  const file = path.join(overlayDir, ...GENERIC_OFF_FILE)
  if (!isFile(file)) return new Set()
  const off = new Set<string>()
  for (const [number, name] of dataLines(file)) {
    if (!SWITCHABLE_GENERIC_RULES.includes(name)) {
      throw new BoundaryUsageError(`${file}:${number} names no switchable generic rule: ${name} (only ${SWITCHABLE_GENERIC_RULES.join(", ")})`)
    }
    off.add(name)
  }
  return off
}

function lexiconRule(name: string, term: string): Rule {
  const lowered = term.toLowerCase()
  return { name, matches: (text) => text.toLowerCase().includes(lowered) }
}

function regexRule(name: string, pattern: string): Rule {
  const ignoreCase = pattern.startsWith(IGNORE_CASE_PREFIX)
  let compiled: RegExp
  try {
    compiled = new RegExp(ignoreCase ? pattern.slice(IGNORE_CASE_PREFIX.length) : pattern, ignoreCase ? "i" : "")
  } catch (error) {
    if (error instanceof SyntaxError) throw new BoundaryUsageError(`rule ${name} has an invalid regex: ${error.message}`)
    throw error
  }
  return { name, matches: (text) => compiled.test(text) }
}

export function scan(lines: Iterable<ScanLine>, rules: Rule[]): { scanned: number; hits: Hit[] } {
  let scanned = 0
  const hits: Hit[] = []
  for (const [file, line, text] of lines) {
    scanned++
    for (const rule of rules) if (rule.matches(text)) hits.push({ file, line, rule: rule.name })
  }
  return { scanned, hits }
}

export function* fileLines(root: string, relativePaths: Iterable<string>, licenseBlob: string = APACHE_2_0_BLOB): Generator<ScanLine> {
  for (const relativePath of relativePaths) {
    const fullPath = path.resolve(root, relativePath)
    if (isDir(fullPath) && !isSymlink(fullPath)) {
      yield* fileLines(root, directoryFiles(root, fullPath), licenseBlob)
      continue
    }
    yield [relativePath, PATH_NAME_LINE, relativePath]
    if (isRegularFile(fullPath) && isVerbatimLicense(relativePath, licenseBlob, () => runGitOrThrow(root, ["hash-object", "--", fullPath]))) continue
    yield* splitlinesOfFile(relativePath, fullPath)
  }
}

function directoryFiles(root: string, directory: string): string[] {
  let tracked: string[]
  try {
    tracked = runGitOrThrow(directory, ["ls-files", "-z"]).split("\0")
  } catch (error) {
    if (error instanceof GitError) return walkWithoutGit(root, directory)
    throw error
  }
  const members = tracked.filter((name) => name !== "").map((name) => path.resolve(directory, name))
  const found = members.filter((member) => member !== path.resolve(directory)).map((member) => path.relative(root, member))
  if (found.length === 0 && walkWithoutGit(root, directory).length > 0) {
    throw new BoundaryUsageError(`${directory} holds no tracked file; stage its files or name them`)
  }
  return found
}

function walkWithoutGit(root: string, directory: string): string[] {
  const files = walkEntries(directory, new Set([".git"])).filter((entry) => !isDir(entry))
  return files.map((file) => path.relative(root, file)).sort()
}

function* splitlinesOfFile(label: string, fullPath: string): Generator<ScanLine> {
  if (!isRegularFile(fullPath)) return
  const content = fs.readFileSync(fullPath)
  if (content.includes(0)) return
  let number = 1
  for (const line of splitLines(content.toString("utf8"))) yield [label, number++, line]
}

export function* stagedLines(repo: string, licenseBlob: string = APACHE_2_0_BLOB): Generator<ScanLine> {
  yield* diffLines(repo, ["--cached"], "", ":", licenseBlob)
}

export function* rangeLines(repo: string, commitRange: string, licenseBlob: string = APACHE_2_0_BLOB): Generator<ScanLine> {
  for (const commit of commitsInRange(repo, commitRange)) {
    const short = commit.slice(0, 12)
    const message = runGitOrThrow(repo, ["log", "-1", "--format=%B", commit])
    let number = 1
    for (const line of splitLines(message)) yield [`${short}:message`, number++, line]
    yield* diffLines(repo, [firstParent(repo, commit), commit], short + ":", `${commit}:`, licenseBlob)
  }
}

export function* diffTextLines(diffText: string): Generator<ScanLine> {
  for (const line of diffText.split("\n")) {
    if (!line.startsWith(FILE_HEADER)) continue
    const names = unescapedPath(line)
    yield [names, PATH_NAME_LINE, names]
  }
  yield* addedLines(diffText, "")
}

function* diffLines(repo: string, diffTarget: string[], labelPrefix: string, blobPrefix: string, licenseBlob: string): Generator<ScanLine> {
  const names = runGitOrThrow(repo, [...CHANGED_NAMES_ARGS, ...diffTarget]).split("\0").filter((name) => name !== "")
  for (const name of names) yield [labelPrefix + name, PATH_NAME_LINE, name]
  const verbatim = names.find((name) => isVerbatimLicense(name, licenseBlob, () => runGitOrThrow(repo, ["rev-parse", "--verify", `${blobPrefix}${name}`])))
  for (const scanLine of addedLines(runGitOrThrow(repo, [...ADDED_TEXT_DIFF_ARGS, ...diffTarget]), labelPrefix)) {
    if (verbatim === undefined || scanLine[0] !== labelPrefix + verbatim) yield scanLine
  }
}

function isRegularFile(fullPath: string): boolean {
  return isFile(fullPath) && !isSymlink(fullPath)
}

function isVerbatimLicense(name: string, licenseBlob: string, blobId: () => string): boolean {
  return name === VERBATIM_LICENSE_PATH && blobId().trim() === licenseBlob
}

function commitsInRange(repo: string, commitRange: string): string[] {
  const separatorAt = commitRange.indexOf("..")
  const old = separatorAt < 0 ? commitRange : commitRange.slice(0, separatorAt)
  const next = separatorAt < 0 ? "" : commitRange.slice(separatorAt + 2)
  if (separatorAt < 0 || old === "" || next === "" || next.startsWith(".")) {
    throw new BoundaryUsageError(`--range takes <old>..<new>, got ${JSON.stringify(commitRange)}`)
  }
  if (ZERO_SHA_PATTERN.test(old)) return words(runGitOrThrow(repo, ["rev-list", "--reverse", next, "--not", "--remotes"]))
  return words(runGitOrThrow(repo, ["rev-list", "--reverse", `${old}..${next}`]))
}

function firstParent(repo: string, commit: string): string {
  const parents = words(runGitOrThrow(repo, ["rev-list", "--parents", "-n", "1", commit])).slice(1)
  return parents[0] ?? runGitOrThrow(repo, ["hash-object", "-t", "tree", "--stdin"], {}, "").trim()
}

export function* addedLines(diffText: string, labelPrefix: string): Generator<ScanLine> {
  let path: string | null = null
  let nextNewLine = 0
  let oldLeft = 0
  let newLeft = 0
  for (const line of diffText.split("\n")) {
    const inHunk = oldLeft > 0 || newLeft > 0
    const header = inHunk ? null : HUNK_HEADER.exec(line)
    if (inHunk && line.startsWith("-")) {
      oldLeft--
    } else if (inHunk && line.startsWith("+")) {
      const texts = path === null ? [] : line.slice(1).replace(/\r$/, "").split("\r").flatMap(withAndWithoutNuls)
      for (const text of texts) yield [labelPrefix + path, nextNewLine, text]
      nextNewLine++
      newLeft--
    } else if (inHunk && (line === "" || line.startsWith(" "))) {
      nextNewLine++
      oldLeft--
      newLeft--
    } else if (header) {
      oldLeft = Number(header[1] ?? 1)
      nextNewLine = Number(header[2])
      newLeft = Number(header[3] ?? 1)
    } else if (!inHunk && line.startsWith("+++ ")) {
      const target = unquotedPath(line.slice(4).replace(/\t$/, ""))
      path = target === "/dev/null" ? null : target.startsWith("b/") ? target.slice(2) : target
    }
  }
}

function withAndWithoutNuls(text: string): string[] {
  return text.includes("\0") ? [text, text.replaceAll("\0", "")] : [text]
}

function unquotedPath(target: string): string {
  return target.startsWith('"') ? unescapedPath(target.slice(1, -1)) : target
}

function unescapedPath(text: string): string {
  return text.replace(/\\(["\\])/g, "$1")
}
