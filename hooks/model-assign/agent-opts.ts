import { opensRegex } from "../lib/hookkit/regex-start.ts";
import { WORD_CHARS } from "../lib/hookkit/text.ts";

export type AgentOptsCensus = { readonly calls: number; readonly lacking: number; readonly unreadable: number; readonly missing: readonly string[] };

type Range = readonly [start: number, end: number];

const AGENT_CALL_RE = new RegExp(`(?<![${WORD_CHARS}$.])agent\\s*\\(`, "gu");
const OPENERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set(Object.values(OPENERS));
const OPTS_KEY_RE = /^\s*(?:(["'])\s*\1|(\w+))\s*(?::|$)/u;
const REGEX_LITERAL_RE = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/uy;
const SPREAD = "...";
const LOOKBEHIND_CHARS = 200;

export function censusAgentOpts(script: string, required: readonly string[]): AgentOptsCensus | null {
  const code = maskLiterals(script);
  if (code === null) return null;
  const optsPerCall: Array<ReadonlySet<string> | "unknown"> = [];
  for (const match of code.matchAll(AGENT_CALL_RE)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    const close = matchingClose(code, open);
    if (close === -1) return null;
    optsPerCall.push(namedOpts(script, code, splitTopLevel(code, [open + 1, close])));
  }
  const lacks = (opts: ReadonlySet<string> | "unknown", key: string): boolean => opts !== "unknown" && !opts.has(key);
  return {
    calls: optsPerCall.length,
    unreadable: optsPerCall.filter((opts) => opts === "unknown").length,
    lacking: optsPerCall.filter((opts) => required.some((key) => lacks(opts, key))).length,
    missing: required.filter((key) => optsPerCall.some((opts) => lacks(opts, key))),
  };
}

function namedOpts(script: string, code: string, callArguments: readonly Range[]): ReadonlySet<string> | "unknown" {
  if (callArguments.slice(0, 2).some((range) => startsWithSpread(code, range))) return "unknown";
  const argument = callArguments[1];
  if (argument === undefined) return new Set();
  const text = code.slice(...argument).trim();
  if (!text.startsWith("{") || !text.endsWith("}")) return "unknown";
  const open = code.indexOf("{", argument[0]);
  const close = code.lastIndexOf("}", argument[1]);
  const entries = splitTopLevel(code, [open + 1, close]);
  if (entries.some((entry) => startsWithSpread(code, entry))) return "unknown";
  const keys = entries.map((entry) => {
    const key = OPTS_KEY_RE.exec(code.slice(...entry));
    if (key === null) return "";
    if (key[2] !== undefined) return key[2];
    const quote = code.indexOf(key[1] ?? "", entry[0]);
    return script.slice(quote + 1, code.indexOf(key[1] ?? "", quote + 1));
  });
  return new Set(keys);
}

function startsWithSpread(code: string, range: Range): boolean {
  return code.slice(...range).trimStart().startsWith(SPREAD);
}

function splitTopLevel(code: string, [start, end]: Range): Range[] {
  if (code.slice(start, end).trim() === "") return [];
  const ranges: Range[] = [];
  let depth = 0;
  let from = start;
  for (let index = start; index < end; index += 1) {
    const char = code[index] ?? "";
    if (char in OPENERS) depth += 1;
    else if (CLOSERS.has(char)) depth -= 1;
    else if (char === "," && depth === 0) {
      ranges.push([from, index]);
      from = index + 1;
    }
  }
  ranges.push([from, end]);
  return ranges;
}

function matchingClose(code: string, open: number): number {
  let depth = 0;
  for (let index = open; index < code.length; index += 1) {
    const char = code[index] ?? "";
    if (char in OPENERS) depth += 1;
    else if (CLOSERS.has(char)) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function maskLiterals(source: string): string | null {
  let code = "";
  let braceDepth = 0;
  const templateBraceDepths: number[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index] ?? "";
    const next = source[index + 1] ?? "";
    let end: number;
    if (char === "/" && next === "/") {
      end = source.indexOf("\n", index);
      if (end === -1) end = source.length;
      code += blank(source.slice(index, end));
    } else if (char === "/" && next === "*") {
      end = source.indexOf("*/", index + 2);
      if (end === -1) return null;
      end += 2;
      code += blank(source.slice(index, end));
    } else if (char === "/" && opensRegex(code.slice(-LOOKBEHIND_CHARS).trimEnd())) {
      REGEX_LITERAL_RE.lastIndex = index;
      const literal = REGEX_LITERAL_RE.exec(source)?.[0];
      if (literal === undefined) return null;
      end = index + literal.length;
      code += "/" + blank(literal.slice(1, -1)) + "/";
    } else if (char === "'" || char === '"') {
      end = quoteEnd(source, index + 1, char);
      if (end === -1) return null;
      code += char + blank(source.slice(index + 1, end - 1)) + char;
    } else if (char === "`" || (char === "}" && templateBraceDepths.at(-1) === braceDepth)) {
      if (char === "}") templateBraceDepths.pop();
      const chunk = templateChunkEnd(source, index + 1);
      if (chunk === null) return null;
      end = chunk.end;
      code += char + blank(source.slice(index + 1, end - chunk.closer.length)) + chunk.closer;
      if (chunk.closer === "${") templateBraceDepths.push(braceDepth);
    } else {
      if (char === "{") braceDepth += 1;
      if (char === "}") braceDepth -= 1;
      end = index + 1;
      code += char;
    }
    index = end;
  }
  return code;
}

function quoteEnd(source: string, from: number, quote: string): number {
  for (let index = from; index < source.length; index += 1) {
    const char = source[index];
    if (char === "\\") index += 1;
    else if (char === quote) return index + 1;
    else if (char === "\n") return -1;
  }
  return -1;
}

function templateChunkEnd(source: string, from: number): { end: number; closer: string } | null {
  for (let index = from; index < source.length; index += 1) {
    const char = source[index];
    if (char === "\\") index += 1;
    else if (char === "`") return { end: index + 1, closer: "`" };
    else if (char === "$" && source[index + 1] === "{") return { end: index + 2, closer: "${" };
  }
  return null;
}

function blank(text: string): string {
  return text.replace(/[^\n]/g, " ");
}
