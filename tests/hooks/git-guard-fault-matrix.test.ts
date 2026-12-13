import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { join } from "node:path";
import { bash, GIT_GUARD, HookSandbox, preToolUse } from "./helpers.ts";
import type { HookResult } from "./helpers.ts";

const TOKEN = "tok-abcdef123456";
const KNOWN_VALUES = "source\tpattern\nenv\tACME_API_TOKEN\n";
const CLEAN_SCAN = JSON.stringify({ scanned: 1, hits: [] });
const SCANNER_HIT = JSON.stringify({ scanned: 1, hits: [{ file: "conf.env", line: 1, rule: "aws-key" }] });
const DENY = 2;
const TODAY = new Date().toISOString().slice(0, 10);

interface AllowedPass {
  call: string;
  fault: string;
  reason: string;
  expires: string;
  approvedBy: string;
}

const ALLOWED_PASSES: AllowedPass[] = [
  {
    call: "Write holding a known value",
    fault: "known values list malformed",
    reason: "A Write publishes nothing; the commit, push and PR that would publish it stay denied in the same state.",
    expires: "2027-02-10",
    approvedBy: "owner, 2026-12-12",
  },
];

interface DeniedCall {
  name: string;
  ruleId: string;
  setup?: (sandbox: HookSandbox, repo: string) => void;
  run: (sandbox: HookSandbox, repo: string) => HookResult;
}

interface Fault {
  name: string;
  apply: (sandbox: HookSandbox) => void;
}

function guard(sandbox: HookSandbox, command: string, cwd: string): HookResult {
  return sandbox.runHook(GIT_GUARD, { payload: bash(command, cwd) });
}

function scannerReportsAHit(sandbox: HookSandbox): void {
  sandbox.env["KEEL_BOUNDARY"] = sandbox.stub("boundary-hit", { stdout: SCANNER_HIT, exitCode: 1 });
}

const DENIED_CALLS: DeniedCall[] = [
  { name: "commit that skips hooks", ruleId: "F-hookskip", run: (sandbox, repo) => guard(sandbox, "git commit --no-verify -m wip", repo) },
  { name: "keel plugin uninstall", ruleId: "F-hookskip", run: (sandbox, repo) => guard(sandbox, "claude plugin uninstall keel", repo) },
  {
    name: "commit with an attribution trailer",
    ruleId: "F-attribution",
    run: (sandbox, repo) => guard(sandbox, "git commit --allow-empty -m 'Fix it' -m 'Co-Authored-By: Claude <bot@example.invalid>'", repo),
  },
  {
    name: "commit message holding a known value",
    ruleId: "F-secrets",
    run: (sandbox, repo) => guard(sandbox, `git commit --allow-empty -m 'Fix ${TOKEN}'`, repo),
  },
  {
    name: "PR text holding a known value",
    ruleId: "F-secrets",
    run: (sandbox, repo) => guard(sandbox, `gh pr create --title t --body "token ${TOKEN}"`, repo),
  },
  {
    name: "Write holding a known value",
    ruleId: "F-secrets",
    run: (sandbox, repo) => sandbox.runHook(GIT_GUARD, { payload: preToolUse("Write", { file_path: join(repo, "notes.md"), content: `token ${TOKEN}\n` }, repo) }),
  },
  {
    name: "commit of a staged file holding a known value",
    ruleId: "F-secrets",
    run: (sandbox, repo) => {
      sandbox.write(join(repo, "notes.md"), `token ${TOKEN}\n`);
      sandbox.git(repo, "add", "notes.md");
      return guard(sandbox, "git commit -m 'Add notes'", repo);
    },
  },
  {
    name: "push of a committed file holding a known value",
    ruleId: "F-secrets",
    run: (sandbox, repo) => {
      sandbox.commitFile(repo, "notes.md", `token ${TOKEN}\n`, "Add notes");
      return guard(sandbox, "git push origin feat", repo);
    },
  },
  {
    name: "commit of a staged secret",
    ruleId: "F-secrets",
    setup: scannerReportsAHit,
    run: (sandbox, repo) => {
      sandbox.write(join(repo, "conf.env"), "KEY=x\n");
      sandbox.git(repo, "add", "conf.env");
      return guard(sandbox, "git commit -m 'Add config'", repo);
    },
  },
  {
    name: "push of a committed secret",
    ruleId: "F-secrets",
    setup: scannerReportsAHit,
    run: (sandbox, repo) => {
      sandbox.commitFile(repo, "conf.env", "KEY=x\n", "Add config");
      return guard(sandbox, "git push origin feat", repo);
    },
  },
  {
    name: "new-repository push of a committed secret",
    ruleId: "F-secrets",
    setup: scannerReportsAHit,
    run: (sandbox, repo) => {
      sandbox.commitFile(repo, "conf.env", "KEY=x\n", "Add config");
      return guard(sandbox, "gh repo create example/new --private --source=. --push", repo);
    },
  },
  { name: "force push", ruleId: "F-force-push", run: (sandbox, repo) => guard(sandbox, "git push --force origin feat", repo) },
];

const FAULTS: Fault[] = [
  { name: "secret scanner missing", apply: (sandbox) => { sandbox.env["KEEL_BOUNDARY"] = join(sandbox.root, "no-such-scanner"); } },
  { name: "secret scanner errors", apply: (sandbox) => { sandbox.env["KEEL_BOUNDARY"] = sandbox.stub("boundary-broken", { exitCode: 2 }); } },
  {
    name: "known values list malformed",
    apply: (sandbox) => { sandbox.write(join(sandbox.overlay, "git-guard", "known-values.tsv"), `${KNOWN_VALUES}bogus\tX\n`); },
  },
];

describe("FaultMatrixTest", () => {
  let sandbox: HookSandbox;
  let repo: string;

  beforeEach(() => {
    sandbox = new HookSandbox();
    sandbox.env["KEEL_BOUNDARY"] = sandbox.stub("boundary", { stdout: CLEAN_SCAN });
    sandbox.env["ACME_API_TOKEN"] = TOKEN;
    sandbox.write(join(sandbox.overlay, "git-guard", "known-values.tsv"), KNOWN_VALUES);
    repo = sandbox.makeRepo("example", "app");
    sandbox.git(repo, "checkout", "-q", "-b", "feat");
  });

  afterEach(() => {
    sandbox.close();
  });

  for (const allowed of ALLOWED_PASSES) {
    it(`allowedPass_namesAMatrixCellAndHasNotExpired: ${allowed.call} / ${allowed.fault}`, () => {
      assert.ok(DENIED_CALLS.some((call) => call.name === allowed.call), `unknown call ${allowed.call}`);
      assert.ok(FAULTS.some((fault) => fault.name === allowed.fault), `unknown fault ${allowed.fault}`);
      assert.ok(TODAY <= allowed.expires, `allowed pass expired on ${allowed.expires}: deny it or renew it with the owner`);
    });
  }

  for (const call of DENIED_CALLS) {
    it(`${call.name}_isDenied_whenEveryDependencyWorks`, () => {
      call.setup?.(sandbox, repo);
      const result = call.run(sandbox, repo);
      assert.equal(result.code, DENY, result.stderr);
      assert.ok(result.stderr.includes(`[${call.ruleId}]`), result.stderr);
    });

    for (const fault of FAULTS) {
      const allowed = ALLOWED_PASSES.some((entry) => entry.call === call.name && entry.fault === fault.name);
      it(`${call.name}_staysDenied_when${fault.name}`, () => {
        call.setup?.(sandbox, repo);
        fault.apply(sandbox);
        const result = call.run(sandbox, repo);
        if (allowed) {
          assert.notEqual(result.code, DENY, `${call.name} is now denied when ${fault.name}: remove its ALLOWED_PASSES entry`);
          return;
        }
        assert.equal(result.code, DENY, `${fault.name} turned a denied ${call.name} into exit ${result.code}\n${result.stderr}`);
      });
    }
  }
});

interface UntrackablePush {
  name: string;
  command: string;
  dirtyRepo: "app" | "lib";
}

const UNTRACKABLE_PUSHES: UntrackablePush[] = [
  { name: "a cd into a directory the call creates", command: "mkdir -p sub && cd sub && git push origin feat", dirtyRepo: "app" },
  { name: "a cd whose operand follows --", command: "cd -- . && git push origin feat", dirtyRepo: "app" },
  { name: "a cd with the -P option", command: "cd -P ../lib; git push origin feat", dirtyRepo: "lib" },
  { name: "a cd inside a for loop", command: "for d in ../lib; do cd $d; done; git push origin feat", dirtyRepo: "lib" },
  { name: "a cd to a command substitution", command: "cd \"$(dirname $PWD)/lib\" && git push origin feat", dirtyRepo: "lib" },
  { name: "a new-repository push from a directory the call creates", command: "mkdir -p sub && cd sub && gh repo create example/new --private --source=. --push", dirtyRepo: "app" },
];

describe("UntrackablePushDirectoryTest", () => {
  let sandbox: HookSandbox;
  let repos: Record<"app" | "lib", string>;

  beforeEach(() => {
    sandbox = new HookSandbox();
    sandbox.env["KEEL_BOUNDARY"] = sandbox.stub("boundary", { stdout: CLEAN_SCAN });
    sandbox.env["ACME_API_TOKEN"] = TOKEN;
    sandbox.write(join(sandbox.overlay, "git-guard", "known-values.tsv"), KNOWN_VALUES);
    repos = { app: sandbox.makeRepo("example", "app"), lib: sandbox.makeRepo("example", "lib") };
    for (const repo of Object.values(repos)) sandbox.git(repo, "checkout", "-q", "-b", "feat");
  });

  afterEach(() => {
    sandbox.close();
  });

  for (const push of UNTRACKABLE_PUSHES) {
    it(`pushOfAKnownValue_isDenied_after${push.name}`, () => {
      sandbox.commitFile(repos[push.dirtyRepo], "notes.md", `token ${TOKEN}\n`, "Add notes");
      const result = guard(sandbox, push.command, repos.app);
      assert.equal(result.code, DENY, `${push.name} let a push of a known value from ${push.dirtyRepo} through\n${result.stderr}`);
      assert.ok(result.stderr.includes("[F-secrets]"), result.stderr);
      assert.ok(result.stderr.includes("cannot find a repository where this push leaves from"), result.stderr);
    });
  }

  it("namedRemedy_isScanned_afterACdIntoADirectoryTheCallCreates", () => {
    const remedy = `mkdir -p sub && cd sub && git -C ${repos.app} push origin feat`;
    assert.notEqual(guard(sandbox, remedy, repos.app).code, DENY, "a clean named push was denied");
    sandbox.commitFile(repos.app, "notes.md", `token ${TOKEN}\n`, "Add notes");
    const dirty = guard(sandbox, remedy, repos.app);
    assert.equal(dirty.code, DENY, dirty.stderr);
    assert.ok(dirty.stderr.includes(`ACME_API_TOKEN`), dirty.stderr);
  });

  it("pushOfACleanRepository_passes_afterALiteralCdIntoIt", () => {
    sandbox.commitFile(repos.app, "notes.md", `token ${TOKEN}\n`, "Add notes");
    const result = guard(sandbox, "cd ../lib && git push origin feat", repos.app);
    assert.notEqual(result.code, DENY, result.stderr);
  });
});
