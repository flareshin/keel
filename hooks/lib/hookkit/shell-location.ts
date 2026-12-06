import { RUN_TIME_WORD_RE } from "./commands.ts";
import type { SimpleCommand } from "./commands.ts";
import { gitSubcommandIndex, optionValues } from "./gitargs.ts";
import { findToplevel } from "./repo.ts";
import { FUNCTION_KEYWORD } from "./parser.ts";
import { steps } from "./steps.ts";
import type { Step } from "./steps.ts";

export const PLAIN_CALL_TEXT_RE = /^(?:[A-Za-z0-9 \t\n'"_.,:;=@%+\-\/]|&&)*$/;
export const LITERAL_ABSOLUTE_DIRECTORY_RE = /^\/[^$`\\]*$/u;
const DIRECTORY_MOVES: ReadonlySet<string> = new Set(["cd", "pushd", "popd"]);
const SCRIPT_RUNNERS_IN_THIS_SHELL: ReadonlySet<string> = new Set(["source", "."]);
const BUILTIN_PREFIX_WORDS: ReadonlySet<string> = new Set(["builtin", "command", "--"]);

export function otherDirectories(step: Step, earlierSteps: readonly Step[], plainCallText: boolean): string[] {
  const trackedExactly = plainCallText && earlierSteps.every((earlier) => earlier.command.andsToNext);
  return trackedExactly ? [] : earlierSteps.map((earlier) => earlier.directory).filter((directory) => directory !== step.directory);
}

export function otherRepositories(repoDirectory: string, directories: readonly string[]): string[] {
  const own = findToplevel(repoDirectory);
  const toplevels = directories.map(findToplevel).filter((toplevel): toplevel is string => toplevel !== null && toplevel !== own);
  return [...new Set(toplevels)];
}

export function shellMayBeElsewhere(step: Step, earlierSteps: readonly Step[], namesItsDirectory: boolean): boolean {
  return !namesItsDirectory && earlierSteps.some((earlier) => !isAncestorOf(earlier.command, step.command) && mayMoveUnseen(earlier));
}

export function namesLiteralAbsoluteDirectory(argv: readonly string[]): boolean {
  const directories = optionValues(argv.slice(1, gitSubcommandIndex(argv) ?? undefined), ["-C"]);
  return directories.length > 0 && directories.every((directory) => LITERAL_ABSOLUTE_DIRECTORY_RE.test(directory));
}

function isAncestorOf(candidate: SimpleCommand, command: SimpleCommand): boolean {
  for (let parent = command.parent; parent !== null; parent = parent.parent) if (parent === candidate) return true;
  return false;
}

function mayMoveUnseen(step: Step): boolean {
  const viaBuiltin = step.argv[0] === "builtin";
  const words = viaBuiltin ? withoutBuiltinPrefix(step.argv) : step.argv;
  const [name = "", ...args] = words;
  if (SCRIPT_RUNNERS_IN_THIS_SHELL.has(name) || name === FUNCTION_KEYWORD || step.command.definesFunction) return true;
  if (name === "eval") {
    const text = args.join(" ");
    return RUN_TIME_WORD_RE.test(text) || steps(text, step.directory).some((inner) => DIRECTORY_MOVES.has(inner.name) || mayMoveUnseen(inner));
  }
  return viaBuiltin && DIRECTORY_MOVES.has(name);
}

function withoutBuiltinPrefix(argv: readonly string[]): readonly string[] {
  let start = 0;
  while (start < argv.length && (BUILTIN_PREFIX_WORDS.has(argv[start] ?? "") || (start > 0 && (argv[start] ?? "").startsWith("-")))) start += 1;
  return argv.slice(start);
}
