import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import type { Observation, ObservedDelta, Run } from "../recorded-cases.ts";
import { GIT_GUARD, HANDOFF, MODEL_ASSIGN, REPORT_GATE, ENV_PREFLIGHT, SHIP_GATE } from "./helpers.ts";
import { adversarialInputDigest, FIXTURE_DIRECTORY, fullCorpusRequested, goldenOf, judgeCase, runParity, selectedCases, SHARD_COUNT, shardCases, summary, withCorpus } from "./hook-parity.ts";
import type { ParityCase, ParityReport, RecordedAdversarial } from "./hook-parity.ts";
import { buildAdversarialSet } from "./hook-parity-adversarial.ts";
import { jsonLimitCases } from "./hook-parity-json-limits.ts";
import { fineClass, sampleCases, samplingGroup } from "./hook-parity-sample.ts";
import type { SampleCandidate } from "./hook-parity-sample.ts";
import { wrongTypeCases } from "./hook-parity-wrong-types.ts";

const MIN_RECORDED_CASES = 300;
const MIN_ADVERSARIAL_CASES = 50;
const MIN_SAMPLED_RECORDED_CASES = 100;
const MIN_SAMPLED_ADVERSARIAL_CASES = 150;
const MIN_WRONG_TYPE_CASES = 400;
const SHARD_FILE = /^hook-parity-shard-\d+\.test\.ts$/;
const HOOK_ENTRIES = [GIT_GUARD, HANDOFF, MODEL_ASSIGN, REPORT_GATE, ENV_PREFLIGHT, SHIP_GATE];
const DENY = 2;
const ROOT = "/root";
const FIRES = "data/logs/keel-fires.jsonl";
const DECODE_MASKED = "<JSON syntax error message>";
const DETAIL_LIMIT = 200;
const RECORDING_TEMP = "/private/var/folders/aa/recorder/T/keel-parity-1";
const REPLAYING_TEMP = "/private/var/folders/bb/replayer/T/keel-parity-2";
const TEMP_PATH = /\/var\/folders\//;

function fire(detail: string): string {
  return `{"ts": "<ts>", "rule_id": "K2", "hook": "report-gate", "outcome": "error", "session": "s", "detail": "${detail}"}\n`;
}

function detailEndingIn(path: string, length: number): string {
  const lead = "is a live checkout. Work in a worktree: `git -C ";
  return (lead.padStart(length - path.length, "x") + path).slice(0, length);
}

function recorded(code: number, stderr: string, fires = "", overrides: Partial<ObservedDelta> = {}): ObservedDelta {
  return { code, stdout: "", stderr, set: fires === "" ? {} : { [FIRES]: fires }, removed: [], ...overrides };
}

function run(code: number | null, stderr: string, fires = ""): Run {
  const observation: Observation = { code, stdout: "", stderr, files: new Map(fires === "" ? [] : [[FIRES, fires]]) };
  return { observation, initial: new Map() };
}

describe("hook parity selected corpus", () => {
  let corpus: ParityCase[];
  let selected: ParityCase[];

  before(() => {
    corpus = withCorpus((cases) => cases);
    selected = selectedCases(corpus, fullCorpusRequested());
  });

  it("selects enough recorded runs and adversarial payloads, some for every hook, and fewer than the corpus unless HOOK_PARITY_FULL=1", () => {
    const full = fullCorpusRequested();
    const adversarial = selected.filter((testCase) => testCase.input !== undefined).length;
    const recordedRuns = selected.length - adversarial;
    assert.ok(recordedRuns >= (full ? MIN_RECORDED_CASES : MIN_SAMPLED_RECORDED_CASES), `only ${recordedRuns} cases selected`);
    assert.ok(adversarial >= (full ? MIN_ADVERSARIAL_CASES : MIN_SAMPLED_ADVERSARIAL_CASES), `only ${adversarial} adversarial cases selected`);
    assert.equal(selected.length < corpus.length, !full);
    for (const entry of HOOK_ENTRIES) assert.ok(selected.some((testCase) => testCase.script === entry), `no case recorded for ${entry}`);
  });

  it("selects every case of the corpus with the full switch and a subset of it otherwise", () => {
    assert.deepEqual(selectedCases(corpus, true).map((testCase) => testCase.id), corpus.map((testCase) => testCase.id));
    const ids = new Set(corpus.map((testCase) => testCase.id));
    assert.ok(selectedCases(corpus, false).every((testCase) => ids.has(testCase.id)));
  });

  it("gives every selected case to exactly one shard", () => {
    const shares = Array.from({ length: SHARD_COUNT }, (_unused, index) => shardCases(selected, { index, count: SHARD_COUNT }));
    assert.equal(shares.reduce((total, share) => total + share.length, 0), selected.length);
    assert.equal(new Set(shares.flat().map((testCase) => testCase.id)).size, selected.length);
    assert.ok(shares.every((share) => share.length > 0), "a shard replays no case");
  });

  it("has one shard test file for each shard", () => {
    const files = readdirSync(import.meta.dirname).filter((name) => SHARD_FILE.test(name)).sort();
    const expected = Array.from({ length: SHARD_COUNT }, (_unused, index) => `hook-parity-shard-${index + 1}.test.ts`).sort();
    assert.deepEqual(files, expected);
  });
});

describe("hook parity shards", () => {
  it("takes the cases whose position leaves the shard's index modulo its count, in order", () => {
    const cases = ["a", "b", "c", "d", "e", "f", "g"];
    assert.deepEqual(shardCases(cases, { index: 0, count: 3 }), ["a", "d", "g"]);
    assert.deepEqual(shardCases(cases, { index: 2, count: 3 }), ["c", "f"]);
    assert.deepEqual(shardCases(cases, { index: 5, count: 9 }), ["f"]);
    assert.deepEqual(shardCases(cases, { index: 8, count: 9 }), []);
    assert.deepEqual(shardCases(cases, { index: 0, count: 1 }), cases);
  });

  it("rejects a shard that is not an index below a count of at least one", () => {
    for (const shard of [{ index: 0, count: 0 }, { index: 3, count: 3 }, { index: -1, count: 3 }, { index: 0.5, count: 3 }, { index: 0, count: Number.NaN }]) {
      assert.throws(() => runParity(shard, false), /is not a shard of the parity corpus/, JSON.stringify(shard));
    }
  });

  it("replays only its share but reports the size of the whole corpus", () => {
    const report = runParity({ index: 0, count: 10_000 }, false);
    assert.equal(report.cases, 1);
    assert.equal(report.mismatches, 0, report.details.join("\n"));
    assert.equal(report.sampled, true);
    assert.equal(report.corpus, withCorpus((cases) => cases.length));
    assert.equal(summary(report), `golden: 1 of ${report.corpus} cases (sample), 0 mismatches`);
  });

  it("replays nothing when the shard's index is past the selected cases", () => {
    const report = runParity({ index: 9_999, count: 10_000 }, false);
    assert.equal(report.cases, 0);
    assert.equal(report.perHook.size, 0);
  });
});

describe("hook parity comparison", () => {
  it("reports a difference in exit code, stderr or a written file", () => {
    const denied = recorded(DENY, "[K1] git-guard: blocked\n");
    assert.deepEqual(judgeCase(denied, run(DENY, "[K1] git-guard: blocked\n"), ROOT), []);
    assert.equal(judgeCase(denied, run(0, "[K1] git-guard: blocked\n"), ROOT).length, 1);
    assert.equal(judgeCase(denied, run(DENY, "[K1] git-guard: blocked.\n"), ROOT).length, 1);
    assert.equal(judgeCase(recorded(0, "", fire("x")), run(0, "", fire("y")), ROOT).length, 1);
    assert.equal(judgeCase(recorded(0, ""), run(0, "", fire("x")), ROOT).length, 1);
  });

  it("names the recorded side golden in a difference", () => {
    assert.deepEqual(judgeCase(recorded(DENY, "old"), run(DENY, "new"), ROOT), ['stderr: golden "old" / node "new"']);
  });

  it("reports a recorded deny that node lets through as a difference", () => {
    assert.equal(judgeCase(recorded(DENY, "x"), run(0, "x"), ROOT).length, 1);
    assert.equal(judgeCase(recorded(DENY, "x"), run(null, "x"), ROOT).length, 1);
  });

  it("ignores the wording of a JSON syntax error in a fire detail, which differs between node versions", () => {
    const syntax = recorded(0, "", fire(`JsonSyntaxError: ${DECODE_MASKED}`));
    assert.deepEqual(judgeCase(syntax, run(0, "", fire("JsonSyntaxError: Expected property name or '}' in JSON at position 1")), ROOT), []);
    const payload = recorded(0, "", fire(`payload is not JSON: ${DECODE_MASKED}`));
    assert.deepEqual(judgeCase(payload, run(0, "", fire("payload is not JSON: Unexpected end of JSON input")), ROOT), []);
  });

  it("still compares a fire detail that is not a JSON syntax error", () => {
    const golden = recorded(0, "", fire("hook payload is not a JSON object"));
    assert.equal(judgeCase(golden, run(0, "", fire("hook payload is not an object")), ROOT).length, 1);
  });

  it("ignores the path that the detail limit cut off at the end of a fire detail, which names the temporary folder of the machine that ran", () => {
    const golden = goldenOf(run(DENY, "", fire(detailEndingIn(RECORDING_TEMP, DETAIL_LIMIT))), ROOT);
    assert.deepEqual(judgeCase(golden, run(DENY, "", fire(detailEndingIn(REPLAYING_TEMP, DETAIL_LIMIT))), ROOT), []);
    assert.doesNotMatch(golden.set[FIRES] as string, TEMP_PATH);
  });

  it("still compares the words ahead of a cut-off path, and a path that ends a detail shorter than the limit", () => {
    const golden = goldenOf(run(DENY, "", fire(detailEndingIn(RECORDING_TEMP, DETAIL_LIMIT))), ROOT);
    const otherWords = detailEndingIn(REPLAYING_TEMP, DETAIL_LIMIT).replace("worktree", "checkout");
    assert.equal(judgeCase(golden, run(DENY, "", fire(otherWords)), ROOT).length, 1);
    const short = goldenOf(run(DENY, "", fire(detailEndingIn(RECORDING_TEMP, DETAIL_LIMIT - 1))), ROOT);
    assert.equal(judgeCase(short, run(DENY, "", fire(detailEndingIn(REPLAYING_TEMP, DETAIL_LIMIT - 1))), ROOT).length, 1);
  });

  it("still compares a path under the sandbox root that the detail limit cut off past the root", () => {
    const golden = goldenOf(run(DENY, "", fire(detailEndingIn(`${ROOT}/evidence/r.js`, DETAIL_LIMIT))), ROOT);
    assert.match(golden.set[FIRES] as string, /\{\{ROOT\}\}\/evidence\/r\.js/);
    assert.equal(judgeCase(golden, run(DENY, "", fire(detailEndingIn(`${ROOT}/evidence/q.js`, DETAIL_LIMIT))), ROOT).length, 1);
  });
});

describe("hook parity golden recording", () => {
  const observed = run(DENY, `denied in ${ROOT}/repo\n`, fire("JsonSyntaxError: Unexpected end of JSON input"));

  it("tokenizes the run's paths and masks its decode wording", () => {
    const golden = goldenOf(observed, ROOT);
    assert.equal(golden.stderr, "denied in {{ROOT}}/repo\n");
    assert.equal(golden.set[FIRES], fire(`JsonSyntaxError: ${DECODE_MASKED}`));
  });

  it("compares equal to the run it was recorded from", () => {
    assert.deepEqual(judgeCase(goldenOf(observed, ROOT), observed, ROOT), []);
  });
});

describe("hook parity wrong-type payloads", () => {
  it("records the golden outcome of every wrong-type payload", () => {
    const adversarial = buildAdversarialSet();
    try {
      const golden = JSON.parse(readFileSync(join(FIXTURE_DIRECTORY, "adversarial.json"), "utf8")) as Record<string, RecordedAdversarial>;
      const wrongType = adversarial.cases.filter((adversarialCase) => adversarialCase.name.includes("wrong-type"));
      assert.ok(wrongType.length >= MIN_WRONG_TYPE_CASES, `${wrongType.length} wrong-type payloads`);
      for (const adversarialCase of wrongType) {
        assert.equal(golden[adversarialCase.name]?.input, adversarialInputDigest(adversarialCase, adversarial.sandbox.root), adversarialCase.name);
      }
    } finally {
      adversarial.sandbox.close();
    }
  });
});

const RENAMED_NATIVE_TESTS: Record<string, string> = {
  commit_deniedWithFSecrets_whenAddChainedBeforeIt: "commit_deniedWithTheSecret_whenSecretFileIsAddedInTheSameCall",
  commit_denied_whenAddAllChainedBeforeIt: "commit_deniedWithTheSecret_whenAddAllChainedBeforeIt",
  commit_denied_whenAPlainShellVariableNamesTheRepoForAddAndCommit: "commit_deniedOnlyWithAPush_whenAPlainShellVariableNamesTheRepoForAddAndCommit",
  commit_denied_whenAddChainedAfterCdIntoRepo: "commit_deniedOnlyWithAPush_whenAddChainedAfterCdIntoRepo",
  commit_denied_whenAllFlagClusteredWithMessage: "commit_deniedWithTheSecret_whenAllFlagCommitsATrackedEditHoldingIt",
  commit_denied_whenIncludeWithPathspec: "commit_deniedWithTheSecret_whenIncludeWithPathspec",
  commit_denied_whenLongAllFlag: "commit_deniedWithTheSecret_whenLongAllFlag",
  commit_denied_whenPathspecOperand: "commit_deniedWithTheSecret_whenPathspecOperand",
  dispatch_capsFableToOpus_whenAgentDispatch: "dispatch_passesUntouched_whenAgentDispatchNamesFable",
};
const GIT_GUARD_FIRE = '{"ts": "<ts>", "rule_id": "K1", "hook": "git-guard", "outcome": "deny", "session": "s", "detail": "reason"}\n';
const BLOCKED = "[K1] git-guard: blocked\n- [K1] reason\n";
const RETRY_HINT = "Run it yourself in your terminal: cd /root/repo && git push\n";

interface FireLine {
  hook?: string;
  outcome?: string;
  rule?: string;
  detail?: string;
  session?: string;
}

function firesLog(...lines: FireLine[]): string {
  return lines.map((line) => (
    `{"ts": "<ts>", "rule_id": "${line.rule ?? "K1"}", "hook": "${line.hook ?? "git-guard"}", "outcome": "${line.outcome ?? "deny"}", "session": "${line.session ?? "s"}", "detail": "${line.detail ?? "reason"}"}\n`
  )).join("");
}

function recordedCase(test: string, script: string, expected: ObservedDelta | undefined): SampleCandidate {
  return expected === undefined ? { test, script } : { test, script, expected };
}

function adversarialCase(test: string, script: string, expected: ObservedDelta | undefined): SampleCandidate {
  return { ...recordedCase(test, script, expected), input: "digest" };
}

function keptTests(cases: SampleCandidate[]): string[] {
  return sampleCases(cases).map((testCase) => testCase.test);
}

describe("hook parity sample over synthetic cases", () => {
  const denied = recorded(DENY, BLOCKED, GIT_GUARD_FIRE);

  it("keeps the first recorded case of each outcome class of each hook", () => {
    const cases = [
      recordedCase("first", GIT_GUARD, denied), recordedCase("repeat", GIT_GUARD, denied),
      recordedCase("other hook", ENV_PREFLIGHT, denied), recordedCase("other hook repeat", ENV_PREFLIGHT, denied),
      recordedCase("other reason", GIT_GUARD, recorded(DENY, "[K1] git-guard: blocked\n- [K1] other reason\n", GIT_GUARD_FIRE)),
    ];
    assert.deepEqual(keptTests(cases), ["first", "other hook", "other reason"]);
  });

  it("tells outcome classes apart by exit code, stdout, stderr reason, written file and removed file", () => {
    const variants: Array<[string, ObservedDelta]> = [
      ["exit code", recorded(0, BLOCKED, GIT_GUARD_FIRE)],
      ["stdout", recorded(DENY, BLOCKED, GIT_GUARD_FIRE, { stdout: '{"decision": "block"}' })],
      ["stderr reason", recorded(DENY, `${BLOCKED}- [K2] a second reason\n`, GIT_GUARD_FIRE)],
      ["written file", { ...denied, set: { ...denied.set, "data/state/x.json": "{}" } }],
      ["removed file", { ...denied, removed: ["data/handoff/x.md"] }],
    ];
    for (const [label, variant] of variants) {
      assert.deepEqual(keptTests([recordedCase("base", GIT_GUARD, denied), recordedCase(label, GIT_GUARD, variant)]), ["base", label], label);
    }
  });

  it("compares the set of written files and not what they hold", () => {
    const otherContent = recorded(DENY, BLOCKED, firesLog({ session: "another session" }));
    assert.deepEqual(keptTests([recordedCase("base", GIT_GUARD, denied), recordedCase("other content", GIT_GUARD, otherContent)]), ["base"]);
  });

  it("leaves a retry hint out of the stderr reasons, however it reads, and keeps any other line", () => {
    const hinted = (hint: string): ObservedDelta => recorded(DENY, BLOCKED + hint, GIT_GUARD_FIRE);
    const cases = [
      recordedCase("no hint", GIT_GUARD, denied), recordedCase("hint", GIT_GUARD, hinted(RETRY_HINT)),
      recordedCase("other hint", GIT_GUARD, hinted("Run it yourself in your terminal: cd /root/other && git push --force\n")),
    ];
    assert.deepEqual(keptTests(cases), ["no hint"]);
    assert.deepEqual(keptTests([recordedCase("other line", GIT_GUARD, hinted("Retry it yourself: git push\n")), recordedCase("none", GIT_GUARD, denied)]), ["other line", "none"]);
  });

  it("looks only at the last two fires lines", () => {
    const tail: FireLine[] = [{ detail: "second to last" }, { detail: "last" }];
    const withEarlier = (detail: string): ObservedDelta => recorded(DENY, BLOCKED, firesLog({ detail }, ...tail));
    assert.deepEqual(keptTests([recordedCase("first", GIT_GUARD, withEarlier("first")), recordedCase("second", GIT_GUARD, withEarlier("second"))]), ["first"]);
    const twoLines = recorded(DENY, BLOCKED, firesLog(...tail));
    const oneLine = recorded(DENY, BLOCKED, firesLog({ detail: "last" }));
    assert.deepEqual(keptTests([recordedCase("two lines", GIT_GUARD, twoLines), recordedCase("one line", GIT_GUARD, oneLine)]), ["two lines", "one line"]);
  });

  it("tells fires lines apart by hook, outcome, rule and detail, and not by session", () => {
    const fires = (line: FireLine): ObservedDelta => recorded(DENY, BLOCKED, firesLog(line));
    const variants: Array<[string, FireLine]> = [["hook", { hook: "report-gate" }], ["outcome", { outcome: "warn" }], ["rule", { rule: "K2" }], ["detail", { detail: "another detail" }]];
    for (const [label, line] of variants) {
      assert.deepEqual(keptTests([recordedCase("base", GIT_GUARD, fires({})), recordedCase(label, GIT_GUARD, fires(line))]), ["base", label], label);
    }
    assert.deepEqual(keptTests([recordedCase("base", GIT_GUARD, fires({})), recordedCase("session", GIT_GUARD, fires({ session: "another" }))]), ["base"]);
  });

  describe("masks", () => {
    const masks: Array<[string, string, string]> = [["compact timestamps", "20261023T060915Z", "20261023T060943Z"], ["hex hashes", "9b10b788", "ffc9aad2"]];
    const places: Array<[string, (mask: string) => ObservedDelta]> = [
      ["stdout", (mask) => recorded(DENY, BLOCKED, GIT_GUARD_FIRE, { stdout: `review-${mask}.json` })],
      ["stderr", (mask) => recorded(DENY, `${BLOCKED}- [K1] expired review-${mask}.json\n`, GIT_GUARD_FIRE)],
      ["fires detail", (mask) => recorded(DENY, BLOCKED, firesLog({ detail: `review-${mask}.json` }))],
      ["written path", (mask) => ({ ...denied, set: { ...denied.set, [`data/review-${mask}.json`]: "x" } })],
      ["removed path", (mask) => ({ ...denied, removed: [`data/old-${mask}.json`] })],
    ];
    for (const [maskName, first, second] of masks) {
      for (const [place, expectedWith] of places) {
        it(`reads two ${maskName} in the ${place} as one value`, () => {
          assert.deepEqual(keptTests([recordedCase("first", GIT_GUARD, expectedWith(first)), recordedCase("second", GIT_GUARD, expectedWith(second))]), ["first"]);
        });
      }
    }

    it("still tells apart short words that only look like a hash", () => {
      const word = (text: string): ObservedDelta => recorded(DENY, `${BLOCKED}- [K1] ${text}\n`, GIT_GUARD_FIRE);
      assert.deepEqual(keptTests([recordedCase("cafe", GIT_GUARD, word("cafe")), recordedCase("beef", GIT_GUARD, word("beef"))]), ["cafe", "beef"]);
    });
  });

  it("samples the recorded cases and the wrong-type payloads apart, each from its own first of a class", () => {
    const cases = [
      recordedCase("recorded", GIT_GUARD, denied), adversarialCase("git-guard wrong-type command number#0", GIT_GUARD, denied),
      adversarialCase("git-guard wrong-type command list#0", GIT_GUARD, denied), recordedCase("recorded again", GIT_GUARD, denied),
    ];
    assert.deepEqual(keptTests(cases), ["recorded", "git-guard wrong-type command number#0"]);
  });

  it("samples the adversarial payloads that are not wrong-type as a group of their own, from the first of a class", () => {
    const cases = [
      adversarialCase("git-guard command 0#0", GIT_GUARD, denied), adversarialCase("git-guard command 0#1", GIT_GUARD, denied),
      adversarialCase("git-guard denying command 10001-deep arrays", GIT_GUARD, recorded(0, BLOCKED, GIT_GUARD_FIRE)), adversarialCase("git-guard denying command 10001-deep objects", GIT_GUARD, recorded(0, BLOCKED, GIT_GUARD_FIRE)),
      adversarialCase("env-preflight command 0#0", ENV_PREFLIGHT, denied), adversarialCase("git-guard wrong-type command number#0", GIT_GUARD, denied),
    ];
    assert.deepEqual(keptTests(cases), ["git-guard command 0#0", "git-guard denying command 10001-deep arrays", "env-preflight command 0#0", "git-guard wrong-type command number#0"]);
  });

  it("keeps a case with no golden outcome, so that the replay reports it", () => {
    const cases = [adversarialCase("git-guard wrong-type a", GIT_GUARD, undefined), adversarialCase("git-guard wrong-type b", GIT_GUARD, undefined), recordedCase("recorded", GIT_GUARD, undefined)];
    assert.deepEqual(keptTests(cases), ["git-guard wrong-type a", "git-guard wrong-type b", "recorded"]);
  });

  it("puts a case without an input digest in the recorded group and names the wrong-type payloads by their name", () => {
    assert.equal(samplingGroup({ test: "test_git_guard.AttributionTest.test_x" }), "recorded");
    assert.equal(samplingGroup({ test: "git-guard wrong-type command number#0", input: "digest" }), "wrong-type");
    assert.equal(samplingGroup({ test: "git-guard command 0#0", input: "digest" }), "adversarial");
    assert.equal(samplingGroup({ test: "model-assign tool_input 3000-deep arrays", input: "digest" }), "adversarial");
  });

  it("keeps the cases it samples in corpus order", () => {
    const cases = [
      recordedCase("b", GIT_GUARD, recorded(0, "b")), recordedCase("a", GIT_GUARD, recorded(0, "a")), recordedCase("b again", GIT_GUARD, recorded(0, "b")),
      adversarialCase("adversarial", GIT_GUARD, denied),
    ];
    assert.deepEqual(keptTests(cases), ["b", "a", "adversarial"]);
  });

  it("builds an outcome class from the hook and the masked outcome", () => {
    assert.notEqual(fineClass(GIT_GUARD, denied), fineClass(ENV_PREFLIGHT, denied));
    assert.equal(fineClass(GIT_GUARD, denied), fineClass(GIT_GUARD, { ...denied, stderr: denied.stderr + RETRY_HINT }));
  });
});

describe("hook parity run selection and report", () => {
  const report = (overrides: Partial<ParityReport>): ParityReport => ({ cases: 1, corpus: 1, sampled: false, adversarial: 0, mismatches: 0, perHook: new Map(), details: [], ...overrides });

  it("replays the sample unless HOOK_PARITY_FULL is 1", () => {
    assert.equal(fullCorpusRequested({}), false);
    assert.equal(fullCorpusRequested({ HOOK_PARITY_FULL: "1" }), true);
    assert.equal(fullCorpusRequested({ HOOK_PARITY_FULL: "0" }), false);
    assert.equal(fullCorpusRequested({ HOOK_PARITY_FULL: "" }), false);
  });

  it("reports a full run as N cases and a sampled run as N of M cases", () => {
    assert.equal(summary(report({})), "golden: 1 cases, 0 mismatches");
    assert.equal(summary(report({ cases: 0, sampled: true })), "golden: 0 of 1 cases (sample), 0 mismatches");
    assert.equal(summary(report({ cases: 3, corpus: 9, sampled: true, mismatches: 2 })), "golden: 3 of 9 cases (sample), 2 mismatches");
  });
});

describe("hook parity sample over the recorded golden", () => {
  const nativeTests = readdirSync(import.meta.dirname).filter((name) => name.endsWith(".test.ts") && !name.startsWith("hook-parity")).map((name) => readFileSync(join(import.meta.dirname, name), "utf8")).join("\n");
  let corpus: SampleCandidate[];
  let sample: SampleCandidate[];
  let sampleMembers: Set<SampleCandidate>;
  const classOf = (testCase: SampleCandidate): string => `${samplingGroup(testCase)}\n${fineClass(testCase.script, testCase.expected as ObservedDelta)}`;

  before(() => {
    corpus = withCorpus((cases) => cases.map(({ test, script, input, expected }) => ({ test, script, ...(input === undefined ? {} : { input }), ...(expected === undefined ? {} : { expected }) })));
    sample = sampleCases(corpus);
    sampleMembers = new Set(sample);
  });

  it("records enough cases, some for every hook", () => {
    const recordedCases = corpus.filter((testCase) => testCase.input === undefined);
    assert.ok(recordedCases.length >= MIN_RECORDED_CASES, `only ${recordedCases.length} cases recorded`);
    assert.ok(corpus.length - recordedCases.length >= MIN_ADVERSARIAL_CASES, `only ${corpus.length - recordedCases.length} adversarial cases`);
    for (const entry of [GIT_GUARD, HANDOFF, MODEL_ASSIGN, REPORT_GATE, ENV_PREFLIGHT]) assert.ok(recordedCases.some((testCase) => testCase.script === entry), `no case recorded for ${entry}`);
  });

  it("holds no temporary folder of the machine that recorded it in a golden outcome", () => {
    for (const testCase of corpus) assert.doesNotMatch(JSON.stringify(testCase.expected), TEMP_PATH, testCase.test);
  });

  it("has a golden outcome for every case", () => {
    assert.deepEqual(corpus.filter((testCase) => testCase.expected === undefined).map((testCase) => testCase.test), []);
  });

  it("samples only recorded cases whose source test a native test of the same name covers", () => {
    for (const testCase of corpus.filter((candidate) => samplingGroup(candidate) === "recorded")) {
      const method = testCase.test.slice(testCase.test.lastIndexOf(".") + 1).replace(/^test_/, "");
      assert.ok(nativeTests.includes(`"${RENAMED_NATIVE_TESTS[method] ?? method}"`), `${testCase.test} has no native test`);
    }
  });

  it("names the wrong-type group by the cases wrongTypeCases builds and no other", () => {
    const adversarial = buildAdversarialSet();
    try {
      const wrongType = new Set(wrongTypeCases(adversarial.sandbox, adversarial.sandbox.root).map((adversarialCase) => adversarialCase.name));
      assert.ok(wrongType.size >= MIN_WRONG_TYPE_CASES, `${wrongType.size} wrong-type payloads`);
      for (const adversarialCase of adversarial.cases) {
        assert.equal(samplingGroup({ test: adversarialCase.name, input: "digest" }) === "wrong-type", wrongType.has(adversarialCase.name), adversarialCase.name);
      }
      const jsonLimits = jsonLimitCases(adversarial.sandbox, adversarial.sandbox.root);
      assert.ok(jsonLimits.length > 0);
      for (const adversarialCase of jsonLimits) assert.equal(samplingGroup({ test: adversarialCase.name, input: "digest" }), "adversarial", adversarialCase.name);
    } finally {
      adversarial.sandbox.close();
    }
  });

  it("keeps every outcome class that the full corpus has in each group, and fewer cases than the groups hold", () => {
    for (const group of ["recorded", "wrong-type", "adversarial"]) {
      const inGroup = (cases: SampleCandidate[]): SampleCandidate[] => cases.filter((testCase) => samplingGroup(testCase) === group);
      const classesIn = (cases: SampleCandidate[]): string[] => [...new Set(inGroup(cases).map(classOf))].sort();
      assert.ok(classesIn(corpus).length > 0, group);
      assert.deepEqual(classesIn(sample), classesIn(corpus), group);
      assert.ok(inGroup(sample).length < inGroup(corpus).length, group);
    }
  });

  it("keeps every outcome class that the full corpus has", () => {
    const outcomeClasses = (cases: SampleCandidate[]): string[] => [...new Set(cases.map((testCase) => fineClass(testCase.script, testCase.expected as ObservedDelta)))].sort();
    assert.ok(outcomeClasses(corpus).length > 0);
    assert.deepEqual(outcomeClasses(sample), outcomeClasses(corpus));
  });

  it("keeps the first case of each class, once, in corpus order", () => {
    assert.deepEqual(sample, corpus.filter((testCase) => sampleMembers.has(testCase)));
    const firstOfClass = new Map<string, SampleCandidate>();
    for (const testCase of corpus) if (!firstOfClass.has(classOf(testCase))) firstOfClass.set(classOf(testCase), testCase);
    assert.deepEqual(sample, [...firstOfClass.values()]);
  });
});
