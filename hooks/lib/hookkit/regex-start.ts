const REGEX_PRECEDERS: ReadonlySet<string> = new Set([..."(,=:[!&|?{};+-*%<>~^"]);
const REGEX_KEYWORDS: ReadonlySet<string> = new Set(["return", "typeof", "case", "yield", "await", "in", "of", "else", "void", "delete", "throw", "new", "instanceof", "do"]);
const TRAILING_WORD = /[A-Za-z_$][\w$]*$/u;

export function opensRegex(before: string): boolean {
  const previous = before.charAt(before.length - 1);
  return previous === "" || REGEX_PRECEDERS.has(previous) || REGEX_KEYWORDS.has(TRAILING_WORD.exec(before)?.[0] ?? "");
}
