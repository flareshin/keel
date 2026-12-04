import { spawnSync } from "node:child_process";
import { constants } from "node:os";
import { TimeoutExpired } from "../../../measure/lib/measurekit/timeout.ts";

const UNLIMITED_OUTPUT_BYTES = 1 << 30;
const NEWLINES = /\r\n|\r/g;

export interface CompletedProcess {
  returncode: number;
  stdout: string;
  stderr: string;
}

export class OSError extends Error {
  readonly code: string | undefined;

  constructor(message: string, code: string | undefined) {
    super(message);
    this.name = "OSError";
    this.code = code;
  }
}

export interface RunOptions {
  cwd?: string;
  input?: string;
  env?: NodeJS.ProcessEnv;
  keepsCarriageReturns?: boolean;
}

export function run(command: readonly string[], timeoutSeconds: number, options: RunOptions = {}): CompletedProcess {
  const [program, ...args] = command;
  if (program === undefined) throw new OSError("empty command", undefined);
  const result = spawnSync(program, args, {
    encoding: "utf8",
    cwd: options.cwd,
    input: options.input,
    env: options.env === undefined ? undefined : { ...process.env, ...options.env },
    timeout: timeoutSeconds * 1000,
    maxBuffer: UNLIMITED_OUTPUT_BYTES,
  });
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  if (result.error && code !== "EPIPE") {
    if (code === "ETIMEDOUT") throw new TimeoutExpired(`Command '${command.join(" ")}' timed out after ${timeoutSeconds} seconds`, timeoutSeconds);
    throw new OSError(result.error.message, code);
  }
  const returncode = result.status ?? -(constants.signals[result.signal as keyof typeof constants.signals] ?? 0);
  return {
    returncode,
    stdout: options.keepsCarriageReturns ? result.stdout : result.stdout.replace(NEWLINES, "\n"),
    stderr: result.stderr.replace(NEWLINES, "\n"),
  };
}
