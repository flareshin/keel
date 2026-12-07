import { isDigits, lstripChar } from "./text.ts";
import { ShellGroup, SimpleCommand, unwrap } from "./commands.ts";

export const SHELLS: ReadonlySet<string> = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
export const SEPARATOR_OPS: readonly string[] = ["&&", "||", "|&", ";;&", ";;", ";&", ";|", ";", "|", "&", "(", ")"];
export const REDIRECT_OPS: readonly string[] = ["&>>", "&>", ">>", ">|", ">&", "<<<", "<<-", "<<", "<>", "<&", ">", "<"];
const PIPE_OPS: ReadonlySet<string> = new Set(["|", "|&"]);
const AND_OP = "&&";
const OR_OP = "||";
const BACKGROUND_OP = "&";
const SUBSHELL_OPEN = "(";
const SUBSHELL_CLOSE = ")";
const BRACE_OPEN = "{";
const BRACE_CLOSE = "}";
export const FUNCTION_KEYWORD = "function";
const CLOSER_OF_OPENING_KEYWORD: ReadonlyMap<string, string> = new Map([["if", "fi"], ["while", "done"], ["until", "done"]]);
const CLOSER_OF_OPENING_COMMAND: ReadonlyMap<string, string> = new Map([["for", "done"], ["select", "done"], ["case", "esac"]]);
const CLOSING_KEYWORDS: ReadonlySet<string> = new Set(["fi", "done", "esac"]);
const LIST_STARTING_KEYWORDS: ReadonlySet<string> = new Set(["then", "do", "else", "elif"]);
const CASE_CLOSER = "esac";
export const WORD_BREAK: ReadonlySet<string> = new Set(" \t\n;&|()<>");
export const KEYWORDS_AT_COMMAND_START: ReadonlySet<string> =
  new Set(["if", "then", "else", "elif", "fi", "while", "until", "do", "done", "!", "{", "}", "esac"]);
const HEREDOC_START_RE = /<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([A-Za-z0-9_.-]+))/y;
const SHELL_CODE_OPTION_RE = /^-[a-zA-Z]*c[a-zA-Z]*$/;
const ASSIGNMENT_NAME_RE = /^([A-Za-z_][A-Za-z0-9_]*)=/;

export function parseCommands(text: string): SimpleCommand[] {
  const commands: SimpleCommand[] = [];
  new Reader(text, false, commands).read();
  expandCodeStrings(commands);
  return commands;
}

function expandCodeStrings(commands: SimpleCommand[]): void {
  let index = 0;
  while (index < commands.length) {
    const command = commands[index] as SimpleCommand;
    for (const code of codeStrings(commands, index)) {
      const nested: SimpleCommand[] = [];
      new Reader(code, true, nested, command).read();
      commands.push(...nested);
    }
    index += 1;
  }
}

function codeStrings(commands: readonly SimpleCommand[], index: number): string[] {
  const command = commands[index] as SimpleCommand;
  const invocation = unwrap(command);
  const name = invocation.name;
  const args = invocation.argv.slice(1);
  if (name === "eval") return [args.join(" ")];
  if ((name === "source" || name === ".") && args.length > 0 && ["/dev/stdin", "/dev/fd/0"].includes(args[0] ?? "")) {
    return [...command.heredocs];
  }
  if (!SHELLS.has(name)) return [];
  for (const [position, arg] of args.entries()) {
    if (SHELL_CODE_OPTION_RE.test(arg) && position + 1 < args.length) return [args[position + 1] ?? ""];
  }
  const runsScriptFile = args.some((arg) => !arg.startsWith("-"));
  if (runsScriptFile) return [];
  return [...command.heredocs, ...hereStrings(command), ...heredocsPipedInto(commands, index)];
}

export function hereStrings(command: SimpleCommand): string[] {
  return command.redirects.filter((redirect) => redirect.op === "<<<").map((redirect) => redirect.target);
}

function heredocsPipedInto(commands: readonly SimpleCommand[], index: number): string[] {
  let bodies: string[] = [];
  let previous = index - 1;
  while (previous >= 0 && (commands[previous] as SimpleCommand).pipesToNext) {
    bodies = [...(commands[previous] as SimpleCommand).heredocs, ...bodies];
    previous -= 1;
  }
  return bodies;
}

interface Frame {
  closer: string;
  groups: ShellGroup[];
  listStart: number;
  elementStart: number;
}

interface PendingHeredoc {
  command: SimpleCommand;
  delimiter: string;
  stripTabs: boolean;
}

class Reader {
  text: string;
  position = 0;
  nested: boolean;
  out: SimpleCommand[];
  parent: SimpleCommand | null;
  parentArgvIndex: number | null;
  substitutions: Array<[body: string, owner: SimpleCommand, ownerArgvIndex: number | null]> = [];
  pendingHeredocs: PendingHeredoc[] = [];
  pendingFd: string | null = null;
  current: SimpleCommand;
  frames: Frame[] = [{ closer: "", groups: [], listStart: 0, elementStart: 0 }];
  pendingFunctionBody: ShellGroup | null = null;
  afterPipe = false;

  constructor(
    text: string, nested: boolean, out: SimpleCommand[], parent: SimpleCommand | null = null, parentArgvIndex: number | null = null,
  ) {
    this.text = text;
    this.nested = nested;
    this.out = out;
    this.parent = parent;
    this.parentArgvIndex = parentArgvIndex;
    this.current = new SimpleCommand(nested, parent, parentArgvIndex);
  }

  read(): void {
    while (this.position < this.text.length) this.readNext();
    this.finishCommand(null);
    for (const [body, owner, ownerArgvIndex] of this.substitutions) new Reader(body, true, this.out, owner, ownerArgvIndex).read();
  }

  private readNext(): void {
    const text = this.text;
    const position = this.position;
    const char = text[position] ?? "";
    if (text.startsWith("\\\n", position)) {
      this.position += 2;
    } else if (char === "\n") {
      this.finishCommand(null);
      this.position += 1;
      this.readHeredocBodies();
    } else if (char === " " || char === "\t") {
      this.position += 1;
    } else if (char === "#") {
      const end = text.indexOf("\n", position);
      this.position = end < 0 ? text.length : end;
    } else if (text.startsWith("<(", position) || text.startsWith(">(", position)) {
      const [body, end] = readBalanced(text, position + 2);
      this.position = end;
      this.ownSubstitutions([body], this.addWord(text.slice(position, this.position), true));
    } else if (this.readOperator()) {
      return;
    } else {
      this.readWordOrFd();
    }
  }

  private readOperator(): boolean {
    const text = this.text;
    const position = this.position;
    for (const op of REDIRECT_OPS) {
      if (text.startsWith(op, position) && !text.startsWith("&&", position)) {
        this.position += op.length;
        this.readRedirectTarget(op);
        return true;
      }
    }
    for (const op of SEPARATOR_OPS) {
      if (text.startsWith(op, position)) {
        this.position += op.length;
        if (op === SUBSHELL_OPEN) this.readOpenParen();
        else if (op === SUBSHELL_CLOSE) this.readCloseParen();
        else this.finishCommand(op);
        return true;
      }
    }
    return false;
  }

  private readOpenParen(): void {
    let closeAt = this.position;
    while (this.text[closeAt] === " " || this.text[closeAt] === "\t") closeAt += 1;
    if (this.text[closeAt] === SUBSHELL_CLOSE && this.namesAFunction()) {
      this.position = closeAt + 1;
      this.current.definesFunction = true;
      this.pushCurrent();
      this.pendingFunctionBody = new ShellGroup("functionBody");
    } else if (this.atCommandStart()) {
      this.openFrame(SUBSHELL_CLOSE, new ShellGroup("subshell"));
    } else {
      this.pushCurrent();
      this.openFrame(SUBSHELL_CLOSE, null);
    }
  }

  private readCloseParen(): void {
    if (this.topFrame().closer === CASE_CLOSER) {
      this.finishCommand(null);
    } else if (!this.closeFrame(SUBSHELL_CLOSE)) {
      this.pushCurrent();
    }
  }

  private namesAFunction(): boolean {
    const command = this.current;
    if (command.assignments.length > 0 || command.redirects.length > 0) return false;
    return command.argv.length === 1 || (command.argv.length === 2 && command.argv[0] === FUNCTION_KEYWORD);
  }

  private atCommandStart(): boolean {
    const command = this.current;
    return command.argv.length === 0 && command.assignments.length === 0 && command.redirects.length === 0;
  }

  private topFrame(): Frame {
    return this.frames[this.frames.length - 1] as Frame;
  }

  private openFrame(closer: string, group: ShellGroup | null): void {
    const groups = group === null ? [] : [group];
    if (this.pendingFunctionBody !== null) groups.unshift(this.pendingFunctionBody);
    this.pendingFunctionBody = null;
    this.frames.push({ closer, groups, listStart: this.out.length, elementStart: this.out.length });
  }

  private closeFrame(closer: string): boolean {
    const index = this.frames.findLastIndex((frame, position) => position > 0 && (frame.closer === closer || frame.closer === SUBSHELL_CLOSE));
    if (index < 0 || this.frames[index]?.closer !== closer) return false;
    this.pushCurrent();
    this.frames.length = index;
    return true;
  }

  private openGroups(): ShellGroup[] {
    return this.frames.flatMap((frame) => frame.groups);
  }

  private markFrom(start: number, group: ShellGroup): void {
    const depth = this.openGroups().length;
    for (const command of this.out.slice(start)) command.groups.splice(depth, 0, group);
  }

  private readRedirectTarget(op: string): void {
    while (this.position < this.text.length && (this.text[this.position] === " " || this.text[this.position] === "\t")) {
      this.position += 1;
    }
    const [word, , end, substitutions] = readWordWithSubstitutions(this.text, this.position);
    this.position = end;
    this.ownSubstitutions(substitutions, null);
    const fd = this.pendingFd;
    this.pendingFd = null;
    if (op === "<<" || op === "<<-") {
      this.pendingHeredocs.push({ command: this.current, delimiter: word, stripTabs: op === "<<-" });
      return;
    }
    this.current.redirects.push(fd === null ? { op, target: word } : { op, target: word, fd });
  }

  private readWordOrFd(): void {
    const start = this.position;
    const [word, quoted, end, substitutions] = readWordWithSubstitutions(this.text, this.position);
    this.position = end;
    const next = this.text.slice(this.position, this.position + 2);
    const isFdNumber = isDigits(word) && !quoted && ["<", ">"].includes(next.slice(0, 1));
    if (isFdNumber) {
      if (next !== "<(" && next !== ">(") this.pendingFd = word;
      this.ownSubstitutions(substitutions, null);
    } else {
      this.ownSubstitutions(substitutions, this.addWord(word, quoted, assignmentName(this.text.slice(start, this.position))));
    }
  }

  private ownSubstitutions(bodies: readonly string[], argvIndex: number | null): void {
    for (const body of bodies) this.substitutions.push([body, this.current, argvIndex]);
  }

  private addWord(word: string, quoted: boolean, name: string | null = null): number | null {
    const command = this.current;
    const atStart = command.argv.length === 0;
    if (!quoted && this.readsBraceOrKeyword(word, atStart && command.assignments.length === 0)) return null;
    if (atStart && name) {
      command.assignments.push([name, word.slice(name.length + 1)]);
      return null;
    }
    command.argv.push(word);
    return command.argv.length - 1;
  }

  private readsBraceOrKeyword(word: string, atStart: boolean): boolean {
    if (word === BRACE_CLOSE && atStart && this.closeFrame(BRACE_CLOSE)) return true;
    if (word === BRACE_OPEN && this.current.argv[0] === FUNCTION_KEYWORD && this.current.argv.length >= 2) {
      this.current.definesFunction = true;
      this.pushCurrent();
      this.pendingFunctionBody = new ShellGroup("functionBody");
      this.openFrame(BRACE_CLOSE, null);
      return true;
    }
    if (!atStart) return false;
    const closer = CLOSER_OF_OPENING_KEYWORD.get(word) ?? (word === BRACE_OPEN ? BRACE_CLOSE : undefined);
    if (closer !== undefined) {
      this.openFrame(closer, null);
    } else if (CLOSING_KEYWORDS.has(word)) {
      this.closeFrame(word);
    } else if (LIST_STARTING_KEYWORDS.has(word)) {
      this.finishCommand(null);
    } else if (!KEYWORDS_AT_COMMAND_START.has(word)) {
      const commandCloser = CLOSER_OF_OPENING_COMMAND.get(word);
      if (commandCloser !== undefined) this.openFrame(commandCloser, null);
      return false;
    }
    return true;
  }

  private finishCommand(separator: string | null): void {
    this.pushCurrent(separator);
    const frame = this.topFrame();
    if (separator !== null && PIPE_OPS.has(separator)) {
      this.markFrom(frame.elementStart, new ShellGroup("pipeline"));
      this.afterPipe = true;
    } else if (separator === BACKGROUND_OP) {
      this.markFrom(frame.listStart, new ShellGroup("background"));
      frame.listStart = this.out.length;
    } else if (separator !== AND_OP && separator !== OR_OP) {
      frame.listStart = this.out.length;
    }
    frame.elementStart = this.out.length;
  }

  private pushCurrent(separator: string | null = null): void {
    const command = this.current;
    if (command.argv.length > 0 || command.assignments.length > 0 || command.redirects.length > 0) {
      command.pipesToNext = separator !== null && PIPE_OPS.has(separator);
      command.andsToNext = separator === AND_OP;
      command.pipedInto = this.afterPipe;
      command.groups = this.openGroups();
      if (this.pendingFunctionBody !== null) command.groups.push(this.pendingFunctionBody);
      this.pendingFunctionBody = null;
      this.afterPipe = false;
      this.out.push(command);
      this.current = new SimpleCommand(this.nested, this.parent, this.parentArgvIndex);
    }
  }

  private readHeredocBodies(): void {
    for (const { command, delimiter, stripTabs } of this.pendingHeredocs) {
      const [body, end] = readHeredocBody(this.text, this.position, delimiter, stripTabs);
      this.position = end;
      command.heredocs.push(body);
    }
    this.pendingHeredocs = [];
  }
}

function assignmentName(rawWord: string): string | null {
  return ASSIGNMENT_NAME_RE.exec(rawWord)?.[1] ?? null;
}

function readWordWithSubstitutions(text: string, start: number): [string, boolean, number, string[]] {
  const substitutions: string[] = [];
  return [...readWord(text, start, substitutions), substitutions];
}

function readWord(text: string, start: number, substitutions: string[]): [string, boolean, number] {
  const parts: string[] = [];
  let quoted = false;
  let position = start;
  while (position < text.length) {
    const char = text[position] ?? "";
    if (WORD_BREAK.has(char)) break;
    if (char === "\\") {
      if (text.startsWith("\\\n", position)) {
        position += 2;
        continue;
      }
      parts.push(text.slice(position + 1, position + 2));
      position += 2;
    } else if (char === "'") {
      const close = text.indexOf("'", position + 1);
      const end = close < 0 ? text.length : close;
      parts.push(text.slice(position + 1, end));
      quoted = true;
      position = end + 1;
    } else if (char === '"') {
      const [content, end] = readDoubleQuoted(text, position + 1, substitutions);
      parts.push(content);
      quoted = true;
      position = end;
    } else if (text.startsWith("$((", position)) {
      const [, end] = readBalanced(text, position + 2);
      parts.push(text.slice(position, end));
      position = end;
    } else if (text.startsWith("${", position)) {
      const close = text.indexOf("}", position);
      const end = close < 0 ? text.length : close + 1;
      parts.push(text.slice(position, end));
      position = end;
    } else {
      const substitution = readSubstitution(text, position, substitutions);
      if (substitution) {
        parts.push(substitution[0]);
        position = substitution[1];
      } else {
        parts.push(char);
        position += 1;
      }
    }
  }
  return [parts.join(""), quoted, position];
}

function readDoubleQuoted(text: string, start: number, substitutions: string[]): [string, number] {
  const parts: string[] = [];
  let position = start;
  while (position < text.length) {
    const char = text[position] ?? "";
    if (char === '"') return [parts.join(""), position + 1];
    if (char === "\\" && position + 1 < text.length) {
      const following = text[position + 1] ?? "";
      parts.push(['"', "\\", "$", "`"].includes(following) ? following : "\\" + following);
      position += 2;
    } else {
      const substitution = readSubstitution(text, position, substitutions);
      if (substitution) {
        parts.push(substitution[0]);
        position = substitution[1];
      } else {
        parts.push(char);
        position += 1;
      }
    }
  }
  return [parts.join(""), position];
}

function readSubstitution(text: string, position: number, substitutions: string[]): [string, number] | null {
  let body: string;
  let verbatim: string;
  let end: number;
  if (text.startsWith("$(", position) && !text.startsWith("$((", position)) {
    [body, end] = readBalanced(text, position + 2);
    verbatim = text.slice(position, end);
  } else if (text[position] === "`") {
    const found = text.indexOf("`", position + 1);
    const close = found < 0 ? text.length : found;
    body = text.slice(position + 1, close);
    verbatim = text.slice(position, close + 1);
    end = close + 1;
  } else {
    return null;
  }
  substitutions.push(body);
  return [verbatim, end];
}

function matchHeredocStart(text: string, position: number): RegExpExecArray | null {
  HEREDOC_START_RE.lastIndex = position;
  return HEREDOC_START_RE.exec(text);
}

function readBalanced(text: string, start: number): [string, number] {
  let depth = 1;
  let position = start;
  let pendingDelimiters: Array<[delimiter: string, stripTabs: boolean]> = [];
  while (position < text.length) {
    const char = text[position];
    const heredoc = matchHeredocStart(text, position);
    if (heredoc) {
      const delimiter = heredoc.slice(2, 5).find((group) => group !== undefined) ?? "";
      pendingDelimiters.push([delimiter, heredoc[1] === "-"]);
      position = heredoc.index + heredoc[0].length;
    } else if (char === "\n" && pendingDelimiters.length > 0) {
      position += 1;
      for (const [delimiter, stripTabs] of pendingDelimiters) {
        [, position] = readHeredocBody(text, position, delimiter, stripTabs);
      }
      pendingDelimiters = [];
    } else if (char === "\\") {
      position += 2;
    } else if (char === "'") {
      const close = text.indexOf("'", position + 1);
      position = close < 0 ? text.length : close + 1;
    } else if (char === '"') {
      [, position] = readDoubleQuoted(text, position + 1, []);
    } else if (char === "(") {
      depth += 1;
      position += 1;
    } else if (char === ")") {
      depth -= 1;
      if (depth === 0) return [text.slice(start, position), position + 1];
      position += 1;
    } else {
      position += 1;
    }
  }
  return [text.slice(start), text.length];
}

function readHeredocBody(text: string, start: number, delimiter: string, stripTabs: boolean): [string, number] {
  const lines: string[] = [];
  let position = start;
  while (position < text.length) {
    const found = text.indexOf("\n", position);
    const end = found < 0 ? text.length : found;
    const line = text.slice(position, end);
    position = end + 1;
    if ((stripTabs ? lstripChar(line, "\t") : line) === delimiter) return [lines.join("\n"), position];
    lines.push(line);
  }
  return [lines.join("\n"), text.length];
}
