import { describeError } from '../../hooks/lib/hookkit/errors.ts';
import { FireLog } from '../../hooks/lib/hookkit/fires.ts';
import * as gitcmd from './gitcmd.ts';
import * as pushDestination from './push_destination.ts';
import type { PushedCommit } from './push_destination.ts';
import { pushReadiness } from './readiness.ts';
import type { PushReadiness } from './readiness.ts';
import * as registry from './registry.ts';
import * as writers from './writers.ts';

const HOOK = 'pre-push';
const NO_SESSION = '-';
const RULE = 'risk';
const NO_COMMIT = /^0+$/;
const PUSH_LINE_FIELDS = 4;

export function recordPushes(cwd: string, pushLines: string): void {
  const log = new FireLog(HOOK, NO_SESSION);
  try {
    const repoRoot = gitcmd.toplevel(cwd);
    if (repoRoot === null) throw new writers.Usage(`${cwd} is not in a git repository`);
    const row = registry.lookup(registry.originKey(repoRoot));
    if (!registry.isGated(row)) return;
    for (const pushed of commitsPushed(pushLines)) {
      if (pushDestination.mayLandOn(repoRoot, row!.integrationBase, pushed.target)) fireOf(pushReadiness(repoRoot, 'as-the-push', pushed), log);
    }
  } catch (error) {
    log.append(RULE, 'error', { detail: describeError(error) });
  }
}

function commitsPushed(pushLines: string): PushedCommit[] {
  return pushLines.split('\n')
    .map((line) => line.split(' '))
    .filter((fields) => fields.length === PUSH_LINE_FIELDS && !NO_COMMIT.test(fields[1]!))
    .map(([, localSha, remoteRef]) => pushDestination.pushedCommit(localSha!, remoteRef!));
}

function fireOf(readiness: PushReadiness, log: FireLog): void {
  const where = {
    repo: readiness.repo, head: readiness.head, base: readiness.base, risk: readiness.risk,
    root_run_id: readiness.root_run_id, files: readiness.files, lines: readiness.lines,
  };
  if (readiness.ok) log.append(RULE, 'pass', where);
  else log.append(RULE, 'warn', { ...where, detail: readiness.reasons.map((reason) => reason.text).join('; ') });
}
