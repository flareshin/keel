import { isUtf8 } from 'node:buffer';
import { posix } from 'node:path';
import ts from 'typescript';
import { commentLines } from '../../hooks/git-guard/comments.ts';
import { splitlines } from '../../hooks/lib/hookkit/text.ts';
import * as gitcmd from '../evidence/gitcmd.ts';
import { changedSince } from './affected.ts';

const SLASH_MARKER = /\/(?=[/*])/gu;
const SCRIPT_MARKER = /\/(?=[/*])|<!--|^\s*-->/gu;
const SQL_MARKER = /--|#|\/\*/gu;
const JAVA_ESCAPED_SYNTAX = /\\u+00(?:2[27aAfF]|0[aAdD]|5[cC])/u;

const QUOTES = '"\'`';
type LiteralSyntax = { pattern: RegExp; leavesTheLiteral: RegExp; quotesThatSpanLines?: string };
type Language = { markers: RegExp; literals?: LiteralSyntax; escapedSyntax?: RegExp; isScript?: boolean };
const ESCAPABLE_LITERAL = /(["'`])(?:\\.|(?!\1)[^\\])*\1/gu;
const UNESCAPED_LITERAL = /(["'`])(?:(?!\1)[^\\])*\1/gu;
const UNSPACED_LITERAL = /(["'])(?:(?!\1)[^\s\\])*\1/gu;
const SCRIPT: Language = { markers: SCRIPT_MARKER, isScript: true, literals: { pattern: ESCAPABLE_LITERAL, leavesTheLiteral: /`|\$\{/u, quotesThatSpanLines: '`' } };
const JSX_SCRIPT: Language = { markers: SCRIPT_MARKER, isScript: true, literals: { pattern: UNESCAPED_LITERAL, leavesTheLiteral: /[`<>{]/u, quotesThatSpanLines: QUOTES } };
const STYLE: Language = { markers: SLASH_MARKER, literals: { pattern: UNSPACED_LITERAL, leavesTheLiteral: /\{/u } };
const DECIDABLE_LANGUAGES: Readonly<Record<string, Language>> = {
  '.ts': SCRIPT, '.mts': SCRIPT, '.cts': SCRIPT, '.mjs': SCRIPT, '.cjs': SCRIPT, '.tsx': JSX_SCRIPT, '.jsx': JSX_SCRIPT, '.js': JSX_SCRIPT,
  '.java': { markers: SLASH_MARKER, escapedSyntax: JAVA_ESCAPED_SYNTAX, literals: { pattern: ESCAPABLE_LITERAL, leavesTheLiteral: /"""/u } },
  '.css': STYLE, '.scss': STYLE, '.less': STYLE,
  '.sql': { markers: SQL_MARKER },
};

const NO_CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.md', '.json', '.jsonl', '.tsv', '.csv', '.pdf', '.gz', '.zip', '.xlsx',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.icns', '.tiff', '.woff', '.woff2',
]);
const TABLE_COMMENT = /(?:^|[\s,;"])(?:#|\/\/|\/\*)|^\s*--/u;
const MARKDOWN_COMMENT_OUTSIDE_CODE = /<!--(?=(?:[^`]*`[^`]*`)*[^`]*$)|^\s*\[[^\]]*\]:\s*(?:#|<>)\s*["'(]/u;
const COMMENT_LINE: Readonly<Record<string, RegExp>> = { '.tsv': TABLE_COMMENT, '.csv': TABLE_COMMENT, '.md': MARKDOWN_COMMENT_OUTSIDE_CODE };
const JSON_STRING = /"(?:[^"\\]|\\.)*"(?=(\s*:)?)/gu;
const COMMENT_KEY = /^(?:\/\/|\/\*|#|[$_]*comment|[$_]+(?:note|doc|readme|todo))/iu;

const DIRECTIVE_PROLOGUE = /^(["'])use (?:strict|client|server|cache|asm|memo|no memo)\1;?$/u;
const STARTS_WITH_A_STRING = /^(?:[\s([!+~-]|void\b|typeof\b)*["'`]/u;

const SHEBANG = /^#!\s*\/[^\n]*/u;
const LEGAL_NOTICE = /^(?:\/\/|--|\/\*)\s*SPDX-License-Identifier: [\w.+-]+(?: (?:AND|OR|WITH) [\w.+-]+)*(?:\s*\*\/)?$/u;
const SCRIPT_DIRECTIVE = new RegExp('^(?:' + [
  String.raw`/\*\s*[#@]__PURE__\s*\*/`,
  String.raw`/// <reference (?:path|types|lib)="[^"]+"\s*/>`,
  String.raw`(?://|/\*\*?)\s*@(?:vitest|jest)-environment [\w./@-]+(?:\s*\*/)?`,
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
  if (NO_CODE_EXTENSIONS.has(extension)) return scanData(extension, bytes);
  const language = Object.hasOwn(DECIDABLE_LANGUAGES, extension) ? DECIDABLE_LANGUAGES[extension]! : null;
  if (language === null) return undecidedFile(`the scan cannot decide a ${extension || 'file without an extension'}`);
  const text = textOrNull(bytes);
  return text === null ? undecidedFile('not UTF-8 text') : scanCode(path, text, language);
}

function scanData(extension: string, bytes: Buffer): FileScan {
  const isJson = extension === '.json' || extension === '.jsonl';
  const comment = COMMENT_LINE[extension];
  if (!isJson && comment === undefined) return { kept: 0, findings: [] };
  const text = textOrNull(bytes);
  if (text === null) return undecidedFile('not UTF-8 text');
  if (extension === '.json' && text.trim() !== '' && !isStrictJson(text)) return undecidedFile('not strict JSON, so it may hold a comment');
  const lines = isJson ? jsonCommentLines(text) : linesMatching(text, comment!);
  return { kept: 0, findings: lines.map((line) => ({ line, reason: 'comment in a data file, or text that may be one' })) };
}

function linesMatching(text: string, comment: RegExp): number[] {
  return splitlines(text).flatMap((line, index) => (comment.test(line) ? [index + 1] : []));
}

function jsonCommentLines(text: string): number[] {
  if (!isStrictJson(text)) {
    const unparsed = text.split('\n').flatMap((line, index) => (line.trim() === '' || isStrictJson(line) ? [] : [index + 1]));
    if (unparsed.length > 0) return unparsed;
  }
  const keys = [...text.matchAll(JSON_STRING)].filter((string) => string[1] !== undefined);
  return keys.filter(([key]) => COMMENT_KEY.test(String(JSON.parse(key)))).map((key) => text.slice(0, key.index).split('\n').length);
}

function isStrictJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function scanCode(path: string, text: string, language: Language): FileScan {
  const shebang = (language.isScript && SHEBANG.exec(text)?.[0]) || '';
  const code = text.slice(shebang.length);
  const lines = splitlines(code);
  const findings = new Map<number, string>();
  let kept = shebang === '' ? 0 : 1;
  if (code.startsWith('#!')) findings.set(1, 'comment');
  for (const comment of commentLines(path, code) ?? []) {
    if (LEGAL_NOTICE.test(comment.text) || (language.isScript && SCRIPT_DIRECTIVE.test(comment.text))) {
      kept += 1;
      lines[comment.line - 1] = lines[comment.line - 1]!.replace(comment.text, '');
    } else {
      findings.set(comment.line, 'comment');
    }
  }
  if (language.isScript) for (const line of stringStatementLines(path, code)) findings.set(line, 'undecided: a string statement may be prose');
  const openQuotes = quotesLeftOpen(lines, language.literals);
  for (const [index, line] of lines.entries()) {
    if (findings.has(index + 1)) continue;
    if (language.escapedSyntax?.test(line)) findings.set(index + 1, 'undecided: a unicode escape may hide a comment');
    else if (holdsUnexplainedMarker(line, language, openQuotes[index]!)) findings.set(index + 1, 'undecided: holds a comment marker that may sit inside a literal');
  }
  return { kept, findings: [...findings].sort(([left], [right]) => left - right).map(([line, reason]) => ({ line, reason })) };
}

function stringStatementLines(path: string, code: string): number[] {
  const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    const text = ts.isExpressionStatement(node) ? node.getText(source) : '';
    if (STARTS_WITH_A_STRING.test(text) && !DIRECTIVE_PROLOGUE.test(text)) lines.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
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
  return quote !== '' && opensAfter(before, quote);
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
