import { isUtf8 } from 'node:buffer';
import { posix } from 'node:path';
import { commentLines } from '../../hooks/git-guard/comments.ts';
import { splitlines } from '../../hooks/lib/hookkit/text.ts';
import * as gitcmd from '../evidence/gitcmd.ts';
import { changedSince } from './affected.ts';

const SLASH_MARKER = /\/(?=[/*])/gu;
const SCRIPT_MARKER = /\/(?=[/*])|<!--|^\s*-->/gu;
const HASH_MARKER = /#/gu;
const SHELL_MARKER = /(?<![^\s;|&()<>`'"])#|\/\/|(?<![^\s;(){,])\/\*/gu;
const SQL_MARKER = /--|#|\/\*/gu;
const JAVA_ESCAPED_SYNTAX = /\\u+00(?:2[27aAfF]|0[aAdD]|5[cC])/u;
const PYTHON_STRING_STATEMENT = new RegExp([
  String.raw`^\s*\(*\s*[A-Za-z]{0,2}(?:"""|''')`,
  String.raw`^\s*\(*\s*[A-Za-z]{0,2}["'].*["'\\]\)*;?\s*$`,
  String.raw`^\s*(?:async\s+)?(?:def|class|if|elif|else|for|while|try|except|finally|with)\b.*:\s*\(*[A-Za-z]{0,2}["']`,
  String.raw`;\s*\(*[A-Za-z]{0,2}["']`,
].join('|'), 'u');
const SHELL_NO_OP = /(?:^|[;&|({])\s*:\s+(?!"?\$)/u;

const QUOTES = '"\'`';
type LiteralSyntax = { pattern: RegExp; leavesTheLiteral: RegExp; quotesThatSpanLines?: string };
type Language = { markers: RegExp; proseWithoutMarker?: RegExp; literals?: LiteralSyntax };
const ESCAPABLE_LITERAL = /(["'`])(?:\\.|(?!\1)[^\\])*\1/gu;
const UNESCAPED_LITERAL = /(["'`])(?:(?!\1)[^\\])*\1/gu;
const UNSPACED_LITERAL = /(["'])(?:(?!\1)[^\s\\])*\1/gu;
const SCRIPT: Language = { markers: SCRIPT_MARKER, literals: { pattern: ESCAPABLE_LITERAL, leavesTheLiteral: /`|\$\{/u, quotesThatSpanLines: '`' } };
const JSX_SCRIPT: Language = { markers: SCRIPT_MARKER, literals: { pattern: UNESCAPED_LITERAL, leavesTheLiteral: /[`<>{]/u, quotesThatSpanLines: QUOTES } };
const STYLE: Language = { markers: SLASH_MARKER, literals: { pattern: UNSPACED_LITERAL, leavesTheLiteral: /\{/u } };
const SHELL: Language = { markers: SHELL_MARKER, proseWithoutMarker: SHELL_NO_OP };
const PYTHON: Language = { markers: HASH_MARKER, proseWithoutMarker: PYTHON_STRING_STATEMENT, literals: { pattern: UNSPACED_LITERAL, leavesTheLiteral: /"""|'''|\{/u } };
const DECIDABLE_LANGUAGES: Readonly<Record<string, Language>> = {
  '.ts': SCRIPT, '.mts': SCRIPT, '.cts': SCRIPT, '.mjs': SCRIPT, '.cjs': SCRIPT, '.tsx': JSX_SCRIPT, '.jsx': JSX_SCRIPT, '.js': JSX_SCRIPT,
  '.java': { markers: SLASH_MARKER, proseWithoutMarker: JAVA_ESCAPED_SYNTAX, literals: { pattern: ESCAPABLE_LITERAL, leavesTheLiteral: /"""/u } },
  '.css': STYLE, '.scss': STYLE, '.less': STYLE,
  '.sh': SHELL, '.bash': SHELL, '.zsh': SHELL,
  '.py': PYTHON, '.pyi': PYTHON,
  '.sql': { markers: SQL_MARKER },
};

const NO_CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.md', '.txt', '.json', '.jsonl', '.tsv', '.csv', '.log', '.pdf', '.gz', '.zip', '.xlsx',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.icns', '.tiff', '.woff', '.woff2',
]);
const DATA_COMMENT: Readonly<Record<string, RegExp>> = {
  '.tsv': /^\s*#/u,
  '.csv': /^\s*#/u,
  '.json': /^\s*\/[/*]|"[$_]?comment"\s*:/u,
};

const SHEBANG = /^#![^\n]*/u;
const KEPT_COMMENT = new RegExp('^(?:' + [
  String.raw`/\*\s*[#@]__PURE__\s*\*/`,
  String.raw`/// <reference (?:path|types|lib)="[^"]+"\s*/>`,
  String.raw`(?://|/\*\*?)\s*@(?:vitest|jest)-environment [\w./@-]+(?:\s*\*/)?`,
  String.raw`(?://|#|--|/\*)\s*SPDX-License-Identifier: [\w.+-]+(?: (?:AND|OR|WITH) [\w.+-]+)*(?:\s*\*/)?`,
].join('|') + ')$', 'u');

const URL_SCHEME_BEFORE = /(?<quote>["'`]?)\b(?:https?|wss?|file|s?ftp|ssh|git|s3|redis|mysql|postgres(?:ql)?):$/u;
const STYLE_URL_BEFORE = /\burl\(https?:$/u;
const CLOSED_INTERPOLATION = /\$\{[^{}/"'`]*\}/gu;
const HIDES_THE_LINE_STATE = /["'`\\/]/u;
const OPENS_A_LITERAL = /["'`\\]/u;
const LITERAL_MAY_FOLLOW = /(?:^|[\s(\[{,=:+!?<>|&])$/u;

export type Finding = { path: string; line: number | null; reason: string };
export type CommentScan = { changedFiles: number; codeFiles: number; kept: number; findings: Finding[] };
export type ScannedRevision = { tree: string; head: string; reviewBase: string };
type FileScan = { kept: number; findings: Array<Omit<Finding, 'path'>> };

export function scanWorkingTree(repo: string, reviewBase: string, tree: string): CommentScan {
  const entries = gitcmd.diffEntries(repo, gitcmd.treeOfCommit(repo, reviewBase), tree);
  const scan = scanEntries(repo, entries);
  const snapshotted = new Set(entries.map((entry) => entry.path));
  const missed = changedSince(repo, reviewBase).filter((path) => !snapshotted.has(path));
  const findings = missed.map((path) => ({ path, line: null, reason: 'undecided: git lists it as changed but the snapshot tree does not hold the change' }));
  return { ...scan, changedFiles: scan.changedFiles + missed.length, findings: [...scan.findings, ...findings] };
}

export function scanEntries(repo: string, entries: gitcmd.PathEntry[]): CommentScan {
  const scan: CommentScan = { changedFiles: entries.length, codeFiles: 0, kept: 0, findings: [] };
  for (const entry of entries.filter((changed) => !gitcmd.isDeleted(changed))) {
    const { path } = entry;
    if (!NO_CODE_EXTENSIONS.has(extensionOf(path))) scan.codeFiles += 1;
    const file = gitcmd.REGULAR_FILE_MODES.includes(entry.mode)
      ? scanFile(path, gitcmd.runOrThrow(repo, ['cat-file', 'blob', entry.blob!]).stdout)
      : undecidedFile('a symlink or a submodule');
    scan.kept += file.kept;
    scan.findings.push(...file.findings.map((finding) => ({ path, ...finding })));
  }
  return scan;
}

export function renderCommentScan(scan: CommentScan, revision: ScannedRevision): string {
  const { codeFiles, kept, findings } = scan;
  const scanned = `keel comments scan · tree ${revision.tree} · HEAD ${revision.head} · base ${revision.reviewBase}`;
  if (findings.length > 0) {
    const located = findings.map(({ path, line, reason }) => `${line === null ? path : `${path}:${line}`} ${reason}`);
    return ['REVIEW', ...located, `${findings.length} to judge in ${codeFiles} code files · ${scanned}`].join('\n');
  }
  const nothingScanned = codeFiles === 0 ? [`no code file in scope: none of the ${scan.changedFiles} changed files holds code, so no comment was looked for`] : [];
  return ['CLEAN', ...nothingScanned, `files=${codeFiles} comments=${kept} delete=0 must_kill=0 encode=0 keep=${kept} · ${scanned}`].join('\n');
}

export function scanFile(path: string, bytes: Buffer): FileScan {
  const extension = extensionOf(path);
  if (NO_CODE_EXTENSIONS.has(extension)) return scanData(bytes, DATA_COMMENT[extension]);
  const language = Object.hasOwn(DECIDABLE_LANGUAGES, extension) ? DECIDABLE_LANGUAGES[extension]! : null;
  if (language === null) return undecidedFile(`the scan cannot decide a ${extension || 'file without an extension'}`);
  const text = textOrNull(bytes);
  return text === null ? undecidedFile('not UTF-8 text') : scanCode(path, text, language);
}

function scanData(bytes: Buffer, comment: RegExp | undefined): FileScan {
  if (comment === undefined) return { kept: 0, findings: [] };
  const text = textOrNull(bytes);
  if (text === null) return undecidedFile('not UTF-8 text');
  const findings = splitlines(text).flatMap((line, index) => (comment.test(line) ? [{ line: index + 1, reason: 'comment in a data file' }] : []));
  return { kept: 0, findings };
}

function scanCode(path: string, text: string, language: Language): FileScan {
  const code = text.replace(SHEBANG, '');
  const lines = splitlines(code);
  const findings = new Map<number, string>();
  let kept = code === text ? 0 : 1;
  for (const comment of commentLines(path, code) ?? []) {
    if (KEPT_COMMENT.test(comment.text)) {
      kept += 1;
      lines[comment.line - 1] = lines[comment.line - 1]!.replace(comment.text, '');
    } else {
      findings.set(comment.line, 'comment');
    }
  }
  const openQuotes = quotesLeftOpen(lines, language.literals);
  for (const [index, line] of lines.entries()) {
    if (findings.has(index + 1)) continue;
    if (language.proseWithoutMarker?.test(line)) findings.set(index + 1, 'undecided: may hold prose without a comment marker');
    else if (holdsUnexplainedMarker(line, language, openQuotes[index]!)) findings.set(index + 1, 'undecided: holds a comment marker that may sit inside a literal');
  }
  return { kept, findings: [...findings].sort(([left], [right]) => left - right).map(([line, reason]) => ({ line, reason })) };
}

function quotesLeftOpen(lines: string[], literals: LiteralSyntax | undefined): string[] {
  const spanning = literals?.quotesThatSpanLines ?? '';
  let left = '';
  return lines.map((line, index) => {
    const open = lines[index - 1]?.endsWith('\\') ? QUOTES : left;
    if (literals && [...spanning].some((quote) => line.includes(quote)) && !trustedLiterals(line, literals).isWholeLine) left = spanning;
    return open;
  });
}

function holdsUnexplainedMarker(line: string, language: Language, openQuotes: string): boolean {
  const literals = language.literals ? trustedLiterals(line, language.literals).trusted.filter((literal) => !openQuotes.includes(literal.quote)) : [];
  return [...line.matchAll(language.markers)].some((marker) => {
    const isInLiteral = literals.some(({ start, end }) => start < marker.index && marker.index < end);
    return !isInLiteral && !isPartOfUrl(line, marker, language) && !isEscapedSlash(line, marker);
  });
}

function trustedLiterals(line: string, { pattern, leavesTheLiteral }: LiteralSyntax): { trusted: Array<{ quote: string; start: number; end: number }>; isWholeLine: boolean } {
  const trusted = [];
  let end = 0;
  for (const literal of line.matchAll(pattern)) {
    const gap = line.slice(end, literal.index);
    const start = literal.index;
    end = start + literal[0].length;
    const content = literal[0].slice(1, -1).replace(CLOSED_INTERPOLATION, '');
    const isOpener = LITERAL_MAY_FOLLOW.test(line.slice(0, start));
    if (HIDES_THE_LINE_STATE.test(gap) || leavesTheLiteral.test(content) || !isOpener) return { trusted, isWholeLine: false };
    trusted.push({ quote: literal[1]!, start, end });
  }
  return { trusted, isWholeLine: !OPENS_A_LITERAL.test(line.slice(end)) };
}

function isPartOfUrl(line: string, marker: RegExpExecArray, language: Language): boolean {
  if (!line.startsWith('//', marker.index)) return false;
  const before = line.slice(0, marker.index);
  if (language === STYLE && STYLE_URL_BEFORE.test(before)) return true;
  const scheme = URL_SCHEME_BEFORE.exec(before);
  if (scheme === null) return false;
  const quote = scheme.groups!['quote']!;
  if (language.literals) return quote !== '' && opensAfter(before, quote);
  return [...QUOTES].some((candidate) => opensAfter(before, candidate));
}

function opensAfter(before: string, quote: string): boolean {
  return before.split(quote).length % 2 === 0;
}

function isEscapedSlash(line: string, marker: RegExpExecArray): boolean {
  return marker[0] === '/' && line.charAt(marker.index - 1) === '\\';
}

function undecidedFile(why: string): FileScan {
  return { kept: 0, findings: [{ line: null, reason: `undecided: ${why}` }] };
}

function extensionOf(path: string): string {
  return posix.extname(path).toLowerCase();
}

function textOrNull(bytes: Buffer): string | null {
  return isUtf8(bytes) ? bytes.toString() : null;
}
