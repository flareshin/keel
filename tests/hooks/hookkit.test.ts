import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { join } from "node:path";
import * as contract from "../../hooks/lib/hookkit/contract.ts";
import { FireLog, parseFireLine } from "../../hooks/lib/hookkit/fires.ts";
import * as knownvalues from "../../hooks/lib/hookkit/knownvalues.ts";
import { OverlayDataError, readTsv } from "../../hooks/lib/hookkit/overlay.ts";
import * as protocol from "../../hooks/lib/hookkit/protocol.ts";
import { normalizeRepoKey } from "../../hooks/lib/hookkit/repo.ts";
import { unwrap } from "../../hooks/lib/hookkit/commands.ts";
import {
  configKey, ghSubcommandArgv, gitDirectory, gitSubcommandIndex, interpretPush, isConfigRead,
} from "../../hooks/lib/hookkit/gitargs.ts";
import { parseCommands } from "../../hooks/lib/hookkit/parser.ts";
import { steps } from "../../hooks/lib/hookkit/steps.ts";
import { commandWritesFiles, writeTargets } from "../../hooks/lib/hookkit/writes.ts";
import { Sandbox, withEnv } from "./helpers.ts";

function argvs(text: string): string[][] {
  return parseCommands(text).map((command) => command.argv);
}

function stepViews(text: string, cwd = "/work") {
  return steps(text, cwd).map((step) => ({ argv: step.argv, directory: step.directory, environment: Object.fromEntries(step.environment) }));
}

function directoriesOf(views: ReturnType<typeof stepViews>, argv: string[], prefixLength = argv.length): string[] {
  return views.filter((view) => view.argv.slice(0, prefixLength).join("\0") === argv.join("\0")).map((view) => view.directory);
}

describe("StepsTest", () => {
  it("steps_followCdPushdAndPopd_acrossChains", () => {
    const views = stepViews("cd /a && git push; pushd /b; git status; popd; git log");
    const gitDirectories = views.filter((view) => view.argv[0] === "git").map((view) => view.directory);
    assert.deepEqual(gitDirectories, ["/a", "/b", "/a"]);
  });

  it("steps_startNestedScriptWhereItsCommandStands", () => {
    const views = stepViews("cd /inner && bash -c 'cd sub && git push origin x'");
    assert.equal(directoriesOf(views, ["git", "push"])[0], "/inner/sub");
  });

  it("steps_keepOuterDirectory_afterANestedCd", () => {
    const views = stepViews("bash -c 'cd /elsewhere'; git status");
    assert.equal(directoriesOf(views, ["git", "status"])[0], "/work");
  });

  it("steps_keepACdInsideASubshellBackgroundJobEarlyPipelineElementOrFunctionBody_toThatGroup", () => {
    for (const command of [
      "(cd /lib && ls); git push", "cd /lib & git push", "cd /lib | cat; git push", "f() { cd /lib; }; git push",
      "f () { cd /lib; }; git push", "f() ( cd /lib ); git push", "function f() { cd /lib; }; git push", "function f { cd /lib; }; git push",
      "true && cd /lib & git push", "{ cd /lib; } & git push", "{ cd /lib } | cat; git push", "if cd /lib; then :; fi | cat; git push",
      "while cd /lib; do :; done & git push", "for x in a; do cd /lib; done | cat; git push",
      "case x in x) cd /lib;; esac | cat; git push", "(cd /lib) | cat; git push", "cd /lib |& cat; git push",
      "cd /lib & cd /lib/sub & git push", "( (cd /lib); ls ) & git push", "(arr=(a b); cd /lib); git push", "(ls *(.); cd /lib); git push",
      "([[ x =~ (a|b) ]]; cd /lib); git push", "({ echo }; cd /lib); git push", "(echo }; cd /lib); git push", "(echo a(b); cd /lib); git push",
      "{ (echo }; cd /lib); }; git push", "(if true; then cd /lib; fi); git push", "(case x in x) cd /lib;; esac); git push",
    ]) {
      assert.deepEqual(directoriesOf(stepViews(command), ["git", "push"]), ["/work"], command);
    }
  });

  it("steps_followACdThatRunsInTheCurrentShell_aroundGroups", () => {
    for (const [command, expected] of [
      ["(cd /a && git push)", "/a"], ["cd /a && git push &", "/a"], ["{ cd /a; }; git push", "/a"], ["cd /a; (ls); git push", "/a"],
      ["true | cd /a; git push", "/a"], ["case x in x) cd /a ;& esac; git push", "/a"], ["(cd /b); cd /a; git push", "/a"],
      ["() { cd /a; }; git push", "/a"], ["if cd /a; then :; fi; git push", "/a"], ["ls | cat; cd /a; git push", "/a"],
      ["cd /a; (cd /b; git push)", "/b"], ["cd /a; (cd b) && git push", "/a"], ["echo a(b); cd /a; git push", "/a"],
      ["x=(1 2); cd /a; git push", "/a"], ["(cd /b; (cd /c); git push)", "/b"], ["cd /a & cd /b; git push", "/b"],
      ["{ echo }; cd /a; }; git push", "/a"], ["{ cd /a }; git push", "/a"], ["case x in (x) cd /a;; esac; git push", "/a"],
    ] as const) {
      assert.deepEqual(directoriesOf(stepViews(command), ["git", "push"]), [expected], command);
    }
  });

  it("steps_followCdDashToTheDirectoryTheCallLeft", () => {
    for (const [command, expected] of [
      ["cd /a; cd /b; cd -; git status", "/a"],
      ["cd /a; cd -; git status", "/work"],
      ["cd /a; cd -; cd -; git status", "/a"],
      ["pushd /b; cd -; git status", "/work"],
      ["cd /a; pushd /b; popd; cd -; git status", "/b"],
      ["cd /a; OLDPWD=/x; cd /b; cd -; git status", "/a"],
      ["cd /a; cd; cd -; git status", "/a"],
      ["cd /a; bash -c 'cd /b; cd -; git status'", "/a"],
      ["cd /a; x=$(cd /c); cd /b; cd -; git status", "/a"],
    ] as const) {
      assert.equal(directoriesOf(stepViews(command), ["git", "status"])[0], expected, command);
    }
  });

  it("steps_leaveCdDashUnresolved_whenTheCallHasNotChangedDirectoryOrMayHaveSetOldpwd", () => {
    for (const [command, expected] of [
      ["cd -; git status", "/work/$OLDPWD"],
      ["cd /a; bash -c 'cd -; git status'", "/a/$OLDPWD"],
      ["cd /a; OLDPWD=/x; cd -; git status", "/a/$OLDPWD"],
      ["cd /a; OLDPWD=/x cd -; git status", "/a/$OLDPWD"],
      ["cd /a; export OLDPWD=/x; cd -; git status", "/a/$OLDPWD"],
      ["cd /a; unset OLDPWD; cd -; git status", "/a/$OLDPWD"],
      ["cd /a; cd /b; OLDPWD+=/x; cd -; git status", "/b/$OLDPWD"],
      ["cd /a; cd /b; declare -n r=OLDPWD; r=/x; cd -; git status", "/b/$OLDPWD"],
      ["cd /a; cd /b; eval 'true; OLDPWD=/x'; cd -; git status", "/b/$OLDPWD"],
      ["cd /a; cd /b; x=OLD; eval \"${x}PWD=/x\"; cd -; git status", "/b/$OLDPWD"],
      ["cd /a; cd /b; source ./env.sh; cd -; git status", "/b/$OLDPWD"],
      ["cd /a; cd /b; . ./env.sh; cd -; git status", "/b/$OLDPWD"],
    ] as const) {
      assert.equal(directoriesOf(stepViews(command), ["git", "status"])[0], expected, command);
    }
  });

  it("steps_leaveCdDashUnresolved_afterAnyCommandOtherThanAModeledDirectoryMove", () => {
    for (const command of [
      "cd /a; cd /b; git fetch; cd -; git status",
      "cd /a; cd /b; x=OLD; declare ${x}PWD=/t; cd -; git status",
      "f() { cd /c; }; cd /a; cd /b; f; cd -; git status",
      "cd /a; cd /b; $g; cd -; git status",
      "cd /a; CDPATH=/x cd b; cd -; git status",
      "cd /a; builtin cd /b; cd -; git status",
      "cd /a; pushd /b; pushd; cd -; git status",
      "cd /a; pushd -n /x; cd -; git status",
      "cd /a; pushd /b; pushd +1; cd -; git status",
      "cd /a; pushd /b; pushd -1; cd -; git status",
      "cd /a; pushd /b; popd -n; cd -; git status",
      "cd /a; cd /b; cd -P /c; cd -; git status",
      "cd /a; cd /b; cd -L; cd -; git status",
      "cd /a; cd /b /c; cd -; git status",
      "cd /a; cd /b; eval 'cd /c'; cd /d; cd -; git status",
      "f() { cd /c; }; cd /a; cd /b; f; cd /d; cd -; git status",
      "cd /a; cd /b; $g; cd /d; cd -; git status",
      "cd /a; git fetch; cd /d; cd /e; cd -; git status",
      "cd /a; cd /b; eval 'cd /c'; x=1; cd /d; cd -; git status",
      "cd /a; cd /b; eval 'cd /c'; cd d; cd /e; cd -; git status",
      "cd /a; pushd /b; eval 'pushd /q'; popd; cd /e; cd -; git status",
      "cd /a; cd /b; f; bash -c 'cd d; cd /e; cd -; git status'",
      "cd /a; CDPATH=/x; cd b; cd /e; cd -; git status",
      "cd /a; HOME=/q; cd; cd /e; cd -; git status",
      "cd /a; PWD=/x; cd /b; cd -; git status",
      "cd /a; env cd /b; cd -; git status",
      "cd /a; nohup cd /b; cd -; git status",
      "cd /a; cd /b; true | cd /c; cd -; git status",
      "cd /a; cd /b | cat; cd -; git status",
      "cd /a; cd /b | cd /c; cd -; git status",
    ]) {
      const directory = directoriesOf(stepViews(command), ["git", "status"])[0] ?? "";
      assert.ok(directory.endsWith("/$OLDPWD"), `${command} => ${directory}`);
    }
  });

  it("steps_expandWithTheLastAssignment_whetherPlainOrExported", () => {
    const later = steps("export D=/a; D=/b; X=/c; export X; echo $D $X", "/w").at(-1);
    assert.ok(later);
    assert.deepEqual([later.expansion.get("D"), later.expansion.get("X")], ["/b", "/c"]);
    assert.deepEqual([later.environment.get("D"), later.environment.get("X")], ["/b", "/c"]);
  });

  it("steps_expandAnAssignedValue_withTheCallsOwnVariablesOnly", () => {
    withEnv({ KEEL_SENTINEL_SECRET: "ghp_SENTINEL" }, () => {
      const later = steps("S=/a; export D=$S/x G=$KEEL_SENTINEL_SECRET/.git; echo $D", "/w").at(-1);
      assert.ok(later);
      assert.deepEqual([later.environment.get("D"), later.environment.get("G")], ["/a/x", "$KEEL_SENTINEL_SECRET/.git"]);
    });
  });

  it("steps_expandEveryValueOfOneExport_againstTheVariablesBeforeIt", () => {
    const views = stepViews("A=/old; export A=/x B=$A; cd $B && git status");
    assert.equal(directoriesOf(views, ["git", "status"])[0], "/old");
  });

  it("steps_keepPlainVariables_outOfTheChildEnvironment", () => {
    const later = steps("D=/a; echo $D", "/w").at(-1);
    assert.ok(later);
    assert.deepEqual([later.expansion.get("D"), later.environment.get("D")], ["/a", undefined]);
  });

  it("steps_giveExportedAndPrefixVariables_toLaterAndNestedCommands", () => {
    const views = stepViews("export A=1; B=2 gh pr merge 7; env C=3 bash -c 'gh pr merge 8'");
    const merges = views.filter((view) => view.argv.slice(0, 3).join(" ") === "gh pr merge").map((view) => view.environment);
    assert.deepEqual(merges, [{ A: "1", B: "2" }, { A: "1", C: "3" }]);
  });

  it("steps_dropInheritedVariables_whenSudoClearsTheEnvironment", () => {
    const views = stepViews("export A=1; sudo git push");
    assert.deepEqual(views.filter((view) => view.argv.slice(0, 2).join(" ") === "git push").map((view) => view.environment)[0], {});
  });

  it("steps_readHereString_asACodeStringForAShell", () => {
    assert.ok(stepViews("bash <<< 'git push origin x'").some((view) => view.argv.join(" ") === "git push origin x"));
  });

  it("steps_leaveHereString_asDataForANonShell", () => {
    assert.ok(!stepViews("cat <<< 'git push origin x'").some((view) => view.argv.join(" ") === "git push origin x"));
  });

  it("steps_followCd_intoAnExportedVariable", () => {
    const views = stepViews("export APP=/x/app; cd $APP && git status");
    assert.equal(directoriesOf(views, ["git", "status"])[0], "/x/app");
  });
});

describe("GitDirectoryTest", () => {
  it("gitDirectory_spellsOutHomeForms_whenDashCNamesThem", () => {
    withEnv({ HOME: "/home/u" }, () => {
      for (const target of ["$HOME/app", "${HOME}/app", "~/app"]) {
        assert.equal(gitDirectory(["git", "-C", target, "push"], "/work", new Map()), "/home/u/app", target);
      }
    });
  });

  it("gitDirectory_takesAVariable_fromTheStepEnvironment", () => {
    assert.equal(gitDirectory(["git", "-C", "$APP", "push"], "/work", new Map([["APP", "/x/app"]])), "/x/app");
  });

  it("gitDirectory_keepsAnUnknownVariable_asWritten", () => {
    withEnv({}, () => {
      assert.equal(gitDirectory(["git", "-C", "$NOPE/app", "push"], "/work", new Map()), "/work/$NOPE/app");
    }, { clear: true });
  });

  it("gitDirectory_followsEveryDashC_beforeTheSubcommandOnly", () => {
    const argv = ["git", "-C", "/a", "-c", "x=y", "-C", "b", "log", "-C", "z"];
    assert.equal(gitDirectory(argv, "/work", new Map()), "/a/b");
  });
});

describe("GitSubcommandIndexTest", () => {
  it("gitSubcommandIndex_skipsTheValueOfEachGlobalOption_whateverItsSpelling", () => {
    for (const argv of [["git", "-c", "a.b=c", "push"], ["git", "--config-env", "a.b=V", "push"],
                        ["git", "--config-env=a.b=V", "push"], ["git", "-C", "/x", "push"]]) {
      assert.equal(gitSubcommandIndex(argv), argv.length - 1, argv.join(" "));
    }
  });

  it("gitSubcommandIndex_isNone_whenOnlyGlobalOptionsAreGiven", () => {
    assert.equal(gitSubcommandIndex(["git", "--config-env", "a.b=V"]), null);
  });
});

describe("GhSubcommandArgvTest", () => {
  it("ghSubcommandArgv_putsPrMergeFirst_whereverTheRepoFlagStands", () => {
    const spellings = [["gh", "-R", "o/r", "pr", "merge", "7"], ["gh", "pr", "-R", "o/r", "merge", "7"],
                       ["gh", "--repo", "o/r", "pr", "merge", "7"], ["gh", "pr", "--repo=o/r", "merge", "7"],
                       ["gh", "-Ro/r", "pr", "merge", "7"], ["gh", "pr", "-R=o/r", "merge", "7"]];
    const movedRepoFlags = [["-R", "o/r"], ["--repo", "o/r"], ["--repo=o/r"], ["-Ro/r"], ["-R=o/r"]];
    for (const argv of spellings) {
      const normalized = ghSubcommandArgv(argv);
      assert.deepEqual(normalized.slice(0, 4), ["gh", "pr", "merge", "7"], argv.join(" "));
      assert.ok(movedRepoFlags.some((flag) => flag.join("\0") === normalized.slice(4).join("\0")), argv.join(" "));
    }
  });

  it("ghSubcommandArgv_keepsTheArgv_whenTheRepoFlagFollowsTheSubcommand", () => {
    const argv = ["gh", "pr", "merge", "7", "-R", "o/r"];
    assert.deepEqual(ghSubcommandArgv(argv), argv);
  });
});

describe("ReadPushArgumentsTest", () => {
  function sources(push: ReturnType<typeof interpretPush>): string[] {
    return push.refspecs.map((spec) => (spec.forced ? "+" : "") + spec.source + (spec.destination ? ":" + spec.destination : ""));
  }

  it("interpretPush_splitsRemoteRefspecsAndOptions", () => {
    const pushed = interpretPush(["-u", "--force-with-lease=main", "-o", "ci.skip", "upstream", "+a:b", "--", "-odd"]);
    assert.deepEqual([pushed.remote, sources(pushed)], ["upstream", ["+a:b", "-odd"]]);
    assert.deepEqual([pushed.forceWithLease, pushed.force, pushed.wholeRepo], [true, false, false]);
  });

  it("interpretPush_hasNoRemote_whenOnlyOptionsAreGiven", () => {
    const pushed = interpretPush(["-u", "--dry-run"]);
    assert.deepEqual([pushed.remote, pushed.refspecs], [null, []]);
  });

  it("interpretPush_takesTheRepoOption_asTheRemote_whenNoRemoteWordFollows", () => {
    for (const args of [["--repo=upstream"], ["--repo", "upstream"]]) {
      const pushed = interpretPush(args);
      assert.deepEqual([pushed.remote, pushed.refspecs], ["upstream", []], args.join(" "));
    }
  });

  it("interpretPush_takesTheRemoteWord_overTheRepoOption", () => {
    for (const args of [["--repo=upstream", "origin", "feature"], ["--repo", "upstream", "origin", "feature"]]) {
      const pushed = interpretPush(args);
      assert.deepEqual([pushed.remote, sources(pushed)], ["origin", ["feature"]], args.join(" "));
    }
  });

  it("interpretPush_readsAnAttachedPushOptionValue_asTheValueNotAsFlags", () => {
    for (const args of [["-odeploy", "origin", "feature"], ["-uodeploy", "origin", "feature"], ["-uo", "deploy", "origin", "feature"],
      ["-ofd", "origin", "feature"]]) {
      const pushed = interpretPush(args);
      assert.deepEqual([pushed.remote, sources(pushed), pushed.force, pushed.deletes], ["origin", ["feature"], false, false], args.join(" "));
    }
  });

  it("interpretPush_marksWholeRepo_forAllBranchesAndMirror", () => {
    for (const option of ["--all", "--branches", "--mirror"]) {
      assert.equal(interpretPush([option, "origin"]).wholeRepo, true, option);
    }
  });
});

describe("InterpretPushTest", () => {
  it("interpretPush_splitsEachRefspecIntoSourceAndDestination_andReadsTheLeadingPlus", () => {
    const cases: Array<[word: string, expected: object]> = [
      ["topic", { source: "topic", destination: null, forced: false, deletesDestination: false }],
      ["topic:", { source: "topic", destination: null, forced: false, deletesDestination: false }],
      ["a:refs/heads/b", { source: "a", destination: "refs/heads/b", forced: false, deletesDestination: false }],
      ["+a:b", { source: "a", destination: "b", forced: true, deletesDestination: false }],
      ["++a", { source: "a", destination: null, forced: true, deletesDestination: false }],
      [":old", { source: "", destination: "old", forced: false, deletesDestination: true }],
      ["+:old", { source: "", destination: "old", forced: true, deletesDestination: true }],
      [":", { source: "", destination: null, forced: false, deletesDestination: false }],
      ["+:", { source: "", destination: null, forced: true, deletesDestination: false }],
      ["", { source: "", destination: null, forced: false, deletesDestination: false }],
    ];
    for (const [word, expected] of cases) {
      assert.deepEqual(interpretPush(["origin", word]).refspecs, [expected], JSON.stringify(word));
    }
  });

  it("interpretPush_readsTheDeleteOption", () => {
    for (const args of [["--delete", "origin", "old"], ["-d", "origin", "old"], ["-fd", "origin", "old"]]) {
      assert.equal(interpretPush(args).deletes, true, args.join(" "));
    }
    assert.equal(interpretPush(["-u", "origin", "old"]).deletes, false);
  });

  it("interpretPush_readsTheMatchingRefspec_asAWholeRepoPush", () => {
    for (const spec of [":", "+:"]) assert.equal(interpretPush(["origin", spec]).wholeRepo, true, spec);
    for (const spec of [":old", "topic"]) assert.equal(interpretPush(["origin", spec]).wholeRepo, false, spec);
    assert.equal(interpretPush(["--all", "origin"]).wholeRepo, true);
  });
});

describe("PushOptionReaderTest", () => {
  function read(line: string) {
    return interpretPush(line.split(" "));
  }

  it("aLaterNegation_undoesAnEarlierOption_andTheLastSpellingWins", () => {
    const cases: Array<[line: string, field: "dryRun" | "deletes" | "tags" | "wholeRepo" | "force" | "skipsHooks", expected: boolean]> = [
      ["-n --no-dry-run origin feature", "dryRun", false],
      ["--no-dry-run -n origin feature", "dryRun", true],
      ["--dry-run --no-dry origin feature", "dryRun", false],
      ["-d --no-delete origin feature", "deletes", false],
      ["--delete --no-delete origin feature", "deletes", false],
      ["--tags --no-tags origin", "tags", false],
      ["--all --no-all origin", "wholeRepo", false],
      ["--mirror --no-mirror origin", "wholeRepo", false],
      ["-f --no-force origin feature", "force", false],
      ["--no-verify --verify origin feature", "skipsHooks", false],
      ["--no-verify --verif origin feature", "skipsHooks", false],
    ];
    for (const [line, field, expected] of cases) assert.equal(read(line)[field], expected, line);
  });

  it("aUniquePrefix_readsAsTheOptionItAbbreviates", () => {
    assert.equal(read("--dry origin feature").dryRun, true);
    assert.equal(read("--de origin feature").deletes, true);
    assert.equal(read("--ta origin").tags, true);
    for (const line of ["--al origin", "--mirro origin", "--branc origin"]) assert.equal(read(line).wholeRepo, true, line);
    assert.equal(read("--no-verif origin feature").skipsHooks, true);
    assert.equal(read("--force-w origin feature").forceWithLease, true);
    assert.equal(read("--recu=on-demand origin feature").recurseSubmodules, "on-demand");
    assert.equal(read("--no-recurse origin feature").recurseSubmodules, "no");
  });

  it("aValueOption_takesTheNextWord_whenSpelledInFullOrAbbreviated", () => {
    for (const line of ["--recurse-submodules on-demand origin feature", "--recurse-sub on-demand origin feature"]) {
      const push = read(line);
      assert.deepEqual([push.remote, push.refspecs.map((spec) => spec.source), push.recurseSubmodules], ["origin", ["feature"], "on-demand"], line);
    }
    for (const line of ["--push-o ci.skip origin feature", "--rep upstream origin feature", "--exe x origin feature"]) {
      const push = read(line);
      assert.deepEqual([push.remote, push.refspecs.map((spec) => spec.source)], ["origin", ["feature"]], line);
    }
    assert.equal(read("--rep upstream").remote, "upstream");
  });

  it("mirror_forcesEveryRef", () => {
    for (const line of ["--mirror origin", "--mirro origin"]) assert.equal(read(line).force, true, line);
  });

  it("anAmbiguousOrUnknownSpelling_countsForEveryDenyingReading_andForNoPassingOne", () => {
    assert.equal(read("--forc origin feature").force, true);
    const ambiguous = read("--d origin feature");
    assert.deepEqual([ambiguous.deletes, ambiguous.dryRun], [false, false]);
    assert.equal(read("-n --no-such-option origin feature").dryRun, false);
    assert.equal(read("-n -Z origin feature").dryRun, false);
  });
});

describe("GitConfigCallTest", () => {
  it("isConfigRead_isTrue_forEveryReadSpelling", () => {
    for (const args of [["user.email"], ["--global", "user.email"], ["get", "user.email"], ["list"], ["-l"],
                        ["--get", "remote.pushDefault"], ["--get-regexp", "^remote\\."], ["--show-origin", "user.email"],
                        ["--file", ".git/config", "remote.pushDefault"], ["--type", "bool", "push.autoSetupRemote"], []]) {
      assert.equal(isConfigRead(args), true, JSON.stringify(args));
    }
  });

  it("isConfigRead_isFalse_forEveryWriteSpelling", () => {
    for (const args of [["user.email", "bot@example.invalid"], ["set", "remote.pushDefault", "upstream"],
                        ["--unset", "branch.feature.pushRemote"], ["unset", "branch.feature.pushRemote"],
                        ["--unset-all", "remote.origin.pushurl"], ["--remove-section", "remote.origin"],
                        ["remove-section", "remote.origin"], ["--rename-section", "remote.origin", "remote.fork"],
                        ["--add", "remote.origin.pushurl", "x"], ["--replace-all", "remote.origin.pushurl", "x"],
                        ["--edit"], ["-e"], ["edit"], ["--file", ".git/config", "remote.pushDefault", "upstream"]]) {
      assert.equal(isConfigRead(args), false, JSON.stringify(args));
    }
  });

  it("configKey_skipsOptionValuesAndALeadingSubcommand", () => {
    const cases: Array<[string[], string]> = [
      [["--file", ".git/config", "remote.pushDefault", "upstream"], "remote.pushDefault"],
      [["--type", "bool", "push.autoSetupRemote", "true"], "push.autoSetupRemote"],
      [["set", "--comment", "why", "remote.pushDefault", "upstream"], "remote.pushDefault"],
      [["unset", "branch.feature.pushRemote"], "branch.feature.pushRemote"],
      [["--unset", "branch.feature.pushRemote"], "branch.feature.pushRemote"],
      [["--file=.git/config", "remote.pushDefault", "upstream"], "remote.pushDefault"],
      [["user.email", "bot@example.invalid"], "user.email"],
    ];
    for (const [args, key] of cases) assert.equal(configKey(args), key, JSON.stringify(args));
  });

  it("configKey_isNone_whenTheCallNamesNoKey", () => {
    for (const args of [["--edit"], ["edit"], ["--unset"], ["--file", ".git/config"], []]) {
      assert.equal(configKey(args), null, JSON.stringify(args));
    }
  });
});

describe("ParseCommandsTest", () => {
  it("parseCommands_splitsChainsAndPipelines_whenSeparatorsUsed", () => {
    assert.deepEqual(argvs("cd /x && git push; echo a || echo b | tail -1"),
                     [["cd", "/x"], ["git", "push"], ["echo", "a"], ["echo", "b"], ["tail", "-1"]]);
  });

  it("parseCommands_recordsWhichArgvWordEachSubstitutionCameFrom", () => {
    const commands = parseCommands('X="$(a)" git -c k="$(b)" commit -m "$(c)$(d)" <(e) > "$(f)" <<"$(g)"\nx\n$(g)');
    const origins = commands.filter((command) => command.parent !== null).map((command) => [command.name, command.parentArgvIndex]);
    assert.deepEqual(origins.sort(), [["a", null], ["b", 2], ["c", 5], ["d", 5], ["e", 6], ["f", null], ["g", null]]);
  });

  it("parseCommands_marksOnlyTheCommandsEndedByAnd", () => {
    assert.deepEqual(parseCommands("a && b; c || d | e\nf & g && h").map((command) => command.andsToNext),
                     [true, false, false, false, false, false, true, false]);
  });

  it("parseCommands_splitsAtAParenthesisThatOpensOrClosesNoSubshell", () => {
    assert.deepEqual(argvs("echo a(b) c; x=(1) d"), [["echo", "a"], ["b"], ["c"], [], ["1"], ["d"]]);
  });

  it("parseCommands_givesTheBodyOfAFunctionKeywordDefinitionItsOwnGroup", () => {
    assert.deepEqual(parseCommands("function f { cd /lib; ls; }; g").map((command) => [command.argv, command.definesFunction, command.groups.map((group) => group.kind)]),
                     [[["function", "f"], true, []], [["cd", "/lib"], false, ["functionBody"]], [["ls"], false, ["functionBody"]], [["g"], false, []]]);
  });

  it("parseCommands_keepsTheWordThatOpensALoopOrCase", () => {
    assert.deepEqual(argvs('for n in 1; do :; done; case "$x" in a|b) break;; esac'),
                     [["for", "n", "in", "1"], [":"], ["case", "$x", "in", "a"], ["b"], ["break"]]);
  });

  it("parseCommands_marksAPosixFunctionDefinition_butNotAnAnonymousFunction", () => {
    assert.deepEqual(parseCommands("f() { :; }; () { :; }; echo a(b)").map((command) => [command.name, command.definesFunction]),
                     [["f", true], [":", false], [":", false], ["echo", false], ["b", false]]);
  });

  it("parseCommands_keepsQuotedSeparators_whenInsideQuotes", () => {
    assert.deepEqual(argvs("echo 'a; b' \"c && d\""), [["echo", "a; b", "c && d"]]);
  });

  it("parseCommands_recordsPrefixAssignments_whenBeforeCommandWord", () => {
    const command = parseCommands("JAVA_HOME=$(/usr/libexec/java_home -v 17) mvn test")[0];
    assert.deepEqual(command?.assignments, [["JAVA_HOME", "$(/usr/libexec/java_home -v 17)"]]);
    assert.deepEqual(command?.argv, ["mvn", "test"]);
  });

  it("parseCommands_treatsQuotedNameAsWord_whenEqualsSignIsQuoted", () => {
    assert.deepEqual(parseCommands("echo 'A=1'")[0]?.assignments, []);
  });

  it("parseCommands_parsesSubstitutionBody_asNestedCommand", () => {
    const nested = parseCommands("echo $(keel approve r1)").filter((command) => command.nested).map((command) => command.argv);
    assert.deepEqual(nested, [["keel", "approve", "r1"]]);
  });

  it("parseCommands_keepsHeredocBodyAsData_whenFedToNonShell", () => {
    const commands = parseCommands("cat > out.txt <<'EOF'\nkeel approve r1 > x\nEOF\necho done");
    assert.deepEqual(commands.map((command) => command.argv), [["cat"], ["echo", "done"]]);
    assert.deepEqual(commands[0]?.heredocs, ["keel approve r1 > x"]);
  });

  it("parseCommands_parsesHeredocBody_whenPipedIntoShell", () => {
    const commands = parseCommands("cat <<EOF | bash\nkeel approve r1\nEOF");
    assert.deepEqual(commands.filter((command) => command.nested).map((command) => command.argv), [["keel", "approve", "r1"]]);
  });

  it("parseCommands_parsesCodeString_whenBashDashC", () => {
    const commands = parseCommands("bash -lc 'rm -rf /tmp/x'");
    assert.deepEqual(commands.filter((command) => command.nested).map((command) => command.argv), [["rm", "-rf", "/tmp/x"]]);
  });

  it("parseCommands_readsHeredocInsideSubstitution_whenBodyHasApostrophe", () => {
    const commands = parseCommands("git commit -m \"$(cat <<'EOF'\nDon't stop\nEOF\n)\" && echo ok");
    assert.deepEqual(commands.filter((command) => !command.nested).map((command) => command.argv).at(-1), ["echo", "ok"]);
  });

  it("parseCommands_dropsComment_whenHashStartsWord", () => {
    assert.deepEqual(argvs("ls # > not-a-redirect"), [["ls"]]);
  });

  it("parseCommands_keepsTheFdOnlyOnTheRedirectItPrecedes", () => {
    assert.deepEqual(parseCommands("cat 2>/dev/null > f")[0]?.redirects, [{ op: ">", target: "/dev/null", fd: "2" }, { op: ">", target: "f" }]);
    assert.deepEqual(parseCommands("tee 2<(true) > f")[0]?.redirects, [{ op: ">", target: "f" }]);
  });

  it("parseCommands_ignoresFdNumber_whenRedirectFollows", () => {
    const command = parseCommands("mvn test 2>&1")[0];
    assert.deepEqual(command?.argv, ["mvn", "test"]);
    assert.deepEqual(command?.redirects, [{ op: ">&", target: "1", fd: "2" }]);
  });
});

describe("UnwrapTest", () => {
  const unwrapped = (command: string) => unwrap(parseCommands(command)[0]!);

  it("unwrap_stripsWrappersAndKeepsEnvAssignments_whenChained", () => {
    const invocation = unwrapped("timeout -k 5 60 nohup env X=1 mvn test");
    assert.deepEqual(invocation.argv, ["mvn", "test"]);
    assert.deepEqual(invocation.assignments, [["X", "1"]]);
    assert.equal(invocation.dropsInherited("JAVA_HOME"), false);
  });

  it("unwrap_skipsLongOptionValues_whenTimeoutSpellsThemApart", () => {
    for (const command of ["timeout --signal TERM 60 mvn test", "gtimeout --kill-after 5 60 mvn test"]) {
      assert.deepEqual(unwrapped(command).argv, ["mvn", "test"], command);
    }
  });

  it("unwrap_marksInheritedDropped_whenEnvIgnoresEnvironment", () => {
    assert.equal(unwrapped("env -i PATH=/bin mvn test").dropsInherited("JAVA_HOME"), true);
  });

  it("unwrap_marksVariableRemoved_whenEnvUnsetsIt", () => {
    assert.equal(unwrapped("env -u JAVA_HOME mvn test").dropsInherited("JAVA_HOME"), true);
  });

  it("unwrap_leavesLookup_whenCommandDashV", () => {
    assert.deepEqual(unwrapped("command -v mvn").argv, ["command", "-v", "mvn"]);
  });

  it("unwrap_readsPastAnOptionItDoesNotRead_andRecordsIt", () => {
    const cases: Array<[string, string[], string[]]> = [
      ["sudo -i git push", ["git", "push"], ["-i"]],
      ["sudo --chdir /tmp git push", ["git", "push"], ["--chdir"]],
      ["sudo -D /tmp git push", ["git", "push"], ["-D"]],
      ["sudo -R /srv git push", ["git", "push"], ["-R"]],
      ["sudo -iu bob git push", ["git", "push"], ["-iu"]],
      ["sudo -nD /tmp git push", ["git", "push"], ["-nD"]],
      ["sudo -Zu bob git push", ["git", "push"], ["-Zu"]],
      ["sudo -ni git push", ["git", "push"], ["-ni"]],
      ["sudo -Zn git push", ["git", "push"], ["-Zn"]],
      ["exec -la git-push git origin x", ["git", "origin", "x"], ["-a"]],
      ["env --chdir=/x A=1 git push", ["git", "push"], ["--chdir=/x"]],
      ["timeout --bogus 5 git push", ["git", "push"], ["--bogus"]],
      ["nice --bogus git push", ["git", "push"], ["--bogus"]],
      ["nohup --bogus git push", ["git", "push"], ["--bogus"]],
      ["time -v git push", ["git", "push"], ["-v"]],
      ["sudo - git push", ["git", "push"], ["-"]],
      ["sudo --chdir=/tmp git push", ["git", "push"], ["--chdir=/tmp"]],
      ["exec -a $A git origin x", ["git", "origin", "x"], ["-a"]],
      ["exec -agit-push git origin x", ["git", "origin", "x"], ["-a"]],
      ["exec -a git-merge /usr/bin/git x", ["/usr/bin/git", "x"], ["-a"]],
      ["exec -a git-push sh -c x", ["sh", "-c", "x"], ["-a"]],
      ["timeout --bogus=5 30 git push", ["git", "push"], ["--bogus=5"]],
      ["exec - git push", ["git", "push"], ["-"]],
      ["sudo -i env -S x git push", ["x", "git", "push"], ["-i", "-S"]],
    ];
    for (const [command, argv, unread] of cases) {
      const invocation = unwrapped(command);
      assert.deepEqual([invocation.argv, invocation.unattributableOptions], [argv, unread], command);
    }
  });

  it("unwrap_marksADirectoryMove_onlyForTheWrappersOwnMovingOption", () => {
    const cases: Array<[string, boolean]> = [
      ["sudo -i git push", true], ["sudo -nD/tmp git push", true], ["sudo --chroot=/srv git push", true],
      ["sudo -D /tmp git push", true], ["sudo -ni git push", true], ["sudo --chdir /tmp git push", true],
      ["sudo -R /srv git push", true], ["env --chdir=/x git push", true], ["env -iC/tmp git push", true],
      ["sudo -nC3 git push", false], ["sudo -nuDavid git push", false], ["env -iv git push", false],
      ["sudo -nE git push", false], ["env -P/opt/homebrew/Cellar/x git push", false], ["env -S-C/tmp git push", true],
      ["env --split-string='-C /tmp' git push", true], ["env -S'--chdir=/tmp' git push", true],
      ["env -SX=1 git push", true], ["env -S'A=1 -C /x' git push", true], ["env --split-string=X=1 git push", true],
      ["timeout --bogus 5 git push", false],
    ];
    for (const [command, moves] of cases) assert.equal(unwrapped(command).movesDirectory, moves, command);
  });

  it("steps_carryTheOptionsTheParserReadPast", () => {
    const [sudo, git] = steps("sudo -i git push; git status", "/work");
    assert.deepEqual([sudo?.unattributableOptions, git?.unattributableOptions], [["-i"], []]);
  });

  it("steps_leaveTheRunnersOptionsOffItsScriptsAndSubstitutions", () => {
    for (const [command, recorded] of [["sudo -D /tmp sh -c 'git push'", ["-D"]], ["sudo -i echo $(git push)", ["-i"]]] as const) {
      const [runner, inner] = steps(command, "/work");
      assert.deepEqual([runner?.unattributableOptions, inner?.unattributableOptions], [recorded, []], command);
    }
  });

  it("steps_dropTheExportedEnvironment_onlyWhenExecClearsIt", () => {
    const cases: Array<[string, Record<string, string>]> = [
      ["export A=1; exec -c git push", {}], ["export A=1; exec -cl git push", {}], ["export A=1; exec -a -c -c git push", {}],
      ["export A=1; exec -l git push", { A: "1" }], ["export A=1; exec -a -c git push", { A: "1" }],
    ];
    for (const [command, environment] of cases) {
      assert.deepEqual(Object.fromEntries(steps(command, "/work")[1]!.environment), environment, command);
    }
  });

  it("unwrap_readsTheOptionsItKnows_beforeTheCommand", () => {
    for (const command of ["sudo -E -u bob git push", "sudo --user=bob -- git push", "nice -n 5 git push",
                           "nice -5 git push", "exec -a name git push", "timeout --preserve-status -s TERM 30s git push",
                           "env -i -u HOME A=1 git push", "env -- git push", "command -p git push", "time -p git push",
                           "sudo -uroot git push", "sudo --preserve-env=PATH git push", "timeout -sKILL -k5 30 git push",
                           "exec -aname git push", "nice -n5 git push", "sudo -nE git push", "sudo -Hu bob git push",
                           "sudo -Eu root git push", "sudo -nuroot git push", "exec -la x git push", "exec -cl git push",
                           "timeout -vs KILL 5 git push"]) {
      const invocation = unwrapped(command);
      assert.deepEqual([invocation.argv, invocation.unattributableOptions], [["git", "push"], []], command);
    }
  });

  it("unwrap_readsGitsOwnDashedProgram_asGitAndItsSubcommand", () => {
    const cases: Array<[string, string[]]> = [
      ["/usr/libexec/git-core/git-push origin x", ["git", "push", "origin", "x"]],
      ["timeout 5 git-commit --no-verify -m m", ["git", "commit", "--no-verify", "-m", "m"]],
      ["./git-merge-base main HEAD", ["git", "merge-base", "main", "HEAD"]],
    ];
    for (const [command, argv] of cases) assert.deepEqual(unwrapped(command).argv, argv, command);
  });

  it("unwrap_leavesDashedProgram_whenItsPathIsResolvedAtRunTime", () => {
    for (const command of ["$CORE/git-push origin x", "\"$(git --exec-path)\"/git-push origin x"]) {
      assert.deepEqual(unwrapped(command).argv, parseCommands(command)[0]?.argv, command);
    }
  });
});

describe("WriteTargetsTest", () => {
  const targetsOf = (command: string) => writeTargets(parseCommands(command)[0]!);

  it("writeTargets_namesRedirectTarget_whenNotDevNull", () => {
    assert.deepEqual(targetsOf("echo x > a.txt 2>/dev/null").written, ["a.txt"]);
  });

  it("writeTargets_namesDestinationAndSources_whenMove", () => {
    const targets = targetsOf("mv a b dest/");
    assert.deepEqual(targets.written, ["dest/", "dest/a", "dest/b"]);
    assert.deepEqual(targets.removed, ["a", "b"]);
  });

  it("writeTargets_namesTheFile_whenAWrapperCarriesAnOptionTheParserDoesNotRead", () => {
    assert.deepEqual(targetsOf("sudo -nE tee /live/x.txt").written, ["/live/x.txt"]);
    assert.ok(targetsOf("sudo -i sed -i s/a/b/ /live/README.md").written.includes("/live/README.md"));
  });

  it("writeTargets_namesSources_whenCopy", () => {
    const targets = targetsOf("cp -r a b dest/");
    assert.deepEqual([targets.written, targets.sources, targets.removed], [["dest/", "dest/a", "dest/b"], ["a", "b"], []]);
    assert.deepEqual(targetsOf("cp -t dest a b").sources, ["a", "b"]);
  });

  it("writeTargets_namesTheLandedFile_whenTheDestinationIsADirectory", () => {
    assert.ok(targetsOf("cp stage/settings.json dest").written.includes("dest/settings.json"));
    assert.ok(targetsOf("cp -t dest stage/settings.json").written.includes("dest/settings.json"));
    assert.deepEqual(targetsOf("echo x > a.txt").sources, []);
  });

  it("writeTargets_namesFiles_whenTeeAppends", () => {
    assert.deepEqual(targetsOf("tee -a log.txt").written, ["log.txt"]);
  });

  it("writeTargets_namesFiles_whenSedInPlace", () => {
    assert.ok(targetsOf("sed -i '' s/a/b/ f.txt").written.includes("f.txt"));
  });

  it("writeTargets_namesTheFile_whenBsdSedEditsInPlaceWithCapitalI", () => {
    assert.ok(targetsOf("sed -I .bak -e s/a/b/ f").written.includes("f"));
    assert.deepEqual(targetsOf("sed -I '' 's#a#b#' f").written, ["f"]);
  });

  it("writeTargets_isEmpty_whenPerlTakesAnIncludePathWithCapitalI", () => {
    assert.equal(targetsOf("perl -I lib -ne 'print' f").any(), false);
  });

  it("writeTargets_namesOnlyTheFile_whenSedTakesItsScriptAsTheFirstOperand", () => {
    assert.deepEqual(targetsOf("sed -i '' 's#^files=.*#files=x#' /tmp/notes.txt").written, ["/tmp/notes.txt"]);
    assert.deepEqual(targetsOf("sed -i s/a/b/ f.txt").written, ["f.txt"]);
  });

  it("writeTargets_namesEveryOperand_whenSedTakesItsScriptFromAnOption", () => {
    assert.deepEqual(targetsOf("sed -i -e s/a/b/ a.txt b.txt").written, ["a.txt", "b.txt"]);
    assert.deepEqual(targetsOf("sed -i -f prog.sed a.txt").written, ["a.txt"]);
    assert.deepEqual(targetsOf("sed -i --expression=s/a/b/ a.txt").written, ["a.txt"]);
    assert.deepEqual(targetsOf("sed -i --file=prog.sed a.txt").written, ["a.txt"]);
  });

  it("writeTargets_namesEveryOperand_whenSedAbbreviatesTheLongScriptOption", () => {
    assert.deepEqual(targetsOf("sed -i --e=s/a/b/ a.txt").written, ["a.txt"]);
    assert.deepEqual(targetsOf("sed -i --expr=s/a/b/ a.txt").written, ["a.txt"]);
    assert.deepEqual(targetsOf("sed -i --fi=prog.sed a.txt").written, ["a.txt"]);
  });

  it("writeTargets_namesOnlyTheFile_whenSedLongOptionsCarryNoScript", () => {
    const targets = targetsOf("sed --in-place --follow-symlinks 's#^files=.*#x#' cfg.txt");
    assert.deepEqual(targets.written, ["cfg.txt"]);
  });

  it("writeTargets_namesEveryOperand_whenAShortClusterCarriesTheScriptAttached", () => {
    assert.deepEqual(targetsOf("sed -i -es/a/b/ a.txt").written, ["a.txt"]);
    assert.deepEqual(targetsOf("sed -i -nes/a/b/p a.txt").written, ["a.txt"]);
  });

  it("writeTargets_keepsTheScriptOperandAsAFile_whenAShortClusterMayCarryTheScriptOption", () => {
    assert.deepEqual(targetsOf("sed -i -ne s/a/b/p a.txt").written, ["s/a/b/p", "a.txt"]);
  });

  it("writeTargets_isEmpty_whenSedPrintsOnly", () => {
    assert.equal(targetsOf("sed -n 1p f.txt").any(), false);
  });

  it("writeTargets_marksUnknown_whenGitApply", () => {
    assert.equal(targetsOf("git apply p.diff").unknown, true);
  });

  it("commandWritesFiles_isFalse_whenReadOnlyPipeline", () => {
    assert.equal(commandWritesFiles("grep -c x f | wc -l > /dev/null"), false);
  });

  it("commandWritesFiles_isTrue_whenInlinePythonWrite", () => {
    assert.equal(commandWritesFiles("python3 - <<'EOF'\nopen('x', 'w').write('1')\nEOF"), true);
  });

  it("commandWritesFiles_ignoresWritesUnderExemptPrefixes", () => {
    assert.equal(commandWritesFiles("echo x > /tmp/notes.txt && rm /tmp/old.txt", ["/tmp/"]), false);
    assert.equal(commandWritesFiles("echo x > /tmp/a && echo y > notes.txt", ["/tmp/"]), true);
    assert.equal(commandWritesFiles("git apply p.diff", ["/tmp/"]), true);
    assert.equal(commandWritesFiles("python3 - <<'EOF'\nopen('x', 'w')\nEOF", ["/tmp/"]), true);
  });
});

describe("FileEditToolsTest", () => {
  it("fileEditTools_namesEveryClaudeCodeFileEditTool_lowercased", () => {
    assert.deepEqual([...protocol.FILE_EDIT_TOOLS].sort(), ["edit", "multiedit", "notebookedit", "write"]);
  });

  it("hookSources_spellNoOtherEditToolList", () => {
    const hooksRoot = join(import.meta.dirname, "..", "..", "hooks");
    const copies = (readdirSync(hooksRoot, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".ts") && !file.endsWith(join("hookkit", "protocol.ts")))
      .filter((file) => /["'](?:multiedit|notebookedit)["']/u.test(readFileSync(join(hooksRoot, file), "utf8")));
    assert.deepEqual(copies, []);
  });
});

describe("ProtocolMessageTest", () => {
  it("formatMessage_startsWithFirstId_andEndsWithNextStep", () => {
    const message = protocol.formatMessage("git-guard", "blocked", [["F-secrets", "a"], ["K1", "b"]], protocol.runYourself("git push"));
    assert.deepEqual(message.split("\n"),
                     ["[F-secrets] git-guard: blocked", "- [F-secrets] a", "- [K1] b", "Run it yourself in your terminal: git push"]);
  });

  it("formatMessage_endsWithAskUser_whenNoCommandGiven", () => {
    assert.equal(protocol.formatMessage("h", "s", [["K1", "x"]]).split("\n").at(-1), "Stop and ask the user.");
  });

  it("formatWarning_hasNoNextStep", () => {
    assert.deepEqual(protocol.formatWarning("ship-gate", "stale", [["K1", "x"]]).split("\n"), ["[K1] ship-gate: stale", "- [K1] x"]);
  });

  it("formatMessage_capsLength_andKeepsTheLastLine", () => {
    const message = protocol.formatMessage("h", "s", [["K1", "x".repeat(5000)]], protocol.runYourself("git push origin f"));
    assert.ok(Array.from(message).length <= protocol.MESSAGE_LIMIT);
    assert.ok(message.endsWith("Run it yourself in your terminal: git push origin f"));
  });

  it("listed_truncatesAtTenItems", () => {
    assert.equal(protocol.listed(["a", "b"]), "a, b");
    const shown = protocol.listed(Array.from({ length: 500 }, (_, index) => String(index)));
    assert.ok(shown.endsWith(", …and 490 more"), shown);
  });
});

describe("ContractTest", () => {
  let sandbox: Sandbox;
  beforeEach(() => {
    sandbox = new Sandbox();
  });
  afterEach(() => sandbox.close());

  it("missingFields_namesAbsentNoneAndEmptyValues", () => {
    const payload = { agent_id: "", tool_input: { message: null }, cwd: "/x" };
    assert.deepEqual(contract.missingFields(payload, "agent_id", "tool_input.message", "cwd", "prompt"), ["agent_id", "tool_input.message", "prompt"]);
  });

  it("missDetail_namesFieldsKeysAndVersion_andCachesTheVersionPerSession", () => {
    const path = sandbox.stubClaude("1.2.3");
    withEnv({ PATH: path, KEEL_DATA_DIR: sandbox.data }, () => {
      const detail = contract.missDetail({ session_id: "s1", cwd: "/x" }, ["prompt"]);
      assert.equal(detail, "contract-miss: cc_version=1.2.3; missing prompt; keys=cwd,session_id");
      unlinkSync(join(sandbox.root, "stubs", "claude"));
      assert.match(contract.missDetail({ session_id: "s1" }, ["prompt"]), /cc_version=1\.2\.3/);
    });
  });

  it("missDetail_keepsTheVersionInTheLoggedDetail_whenTheContextAndKeysRunPastTheDetailLimit", () => {
    const path = sandbox.stubClaude("1.2.3");
    const subagentStopKeys = [
      "agent_id", "agent_transcript_path", "agent_type", "background_tasks", "cwd", "effort", "hook_event_name",
      "permission_mode", "prompt_id", "scratchpad_dir", "session_crons", "session_id", "stop_hook_active", "transcript_path",
    ];
    const payload = Object.fromEntries(subagentStopKeys.map((key) => [key, "s1"]));
    const longToolName = "mcp__1e974420-7e39-45e2-b98b-a4f913126142__notion-query-multiple-data-sources";
    const context = ["agent_id=a454ca5bb3193c53e", "agent_type=keel:auditor", `last_tool=${longToolName}`];
    withEnv({ PATH: path, KEEL_DATA_DIR: sandbox.data }, () => {
      new FireLog("report-gate", "s1").append("K2", contract.OUTCOME, {
        detail: contract.missDetail(payload, ["last_assistant_message"], context),
      });
    });
    const fire = JSON.parse(readFileSync(join(sandbox.data, "logs", "keel-fires.jsonl"), "utf8")) as { detail: string };
    assert.ok(fire.detail.includes("cc_version=1.2.3"), fire.detail);
  });

  it("ccVersion_returnsTheVersion_whenTheCacheCannotBeWritten", () => {
    const path = sandbox.stubClaude("4.5.6");
    const blockedDataDir = sandbox.write(join(sandbox.root, "data-is-a-file"), "x");
    withEnv({ PATH: path, KEEL_DATA_DIR: blockedDataDir }, () => {
      assert.equal(contract.ccVersion("s4"), "4.5.6");
    });
  });

  it("ccVersion_asksClaude_whenTheCacheCannotBeRead", () => {
    const path = sandbox.stubClaude("7.8.9");
    mkdirSync(join(sandbox.data, "state", "keel", "sessions", "s5.cc-version"), { recursive: true });
    withEnv({ PATH: path, KEEL_DATA_DIR: sandbox.data }, () => {
      assert.equal(contract.ccVersion("s5"), "7.8.9");
    });
  });

  it("ccVersion_isUnknown_whenClaudeIsNotOnPath", () => {
    withEnv({ PATH: sandbox.root, KEEL_DATA_DIR: sandbox.data }, () => {
      assert.equal(contract.ccVersion("s2"), "unknown");
    });
  });
});

describe("KnownValuesTest", () => {
  let sandbox: Sandbox;
  let table: string;
  beforeEach(() => {
    sandbox = new Sandbox();
    sandbox.write(join(sandbox.home, "app.yml"),
                  "host: db.example\npassword: \"pw-abcdef\"  # rotate\napi_token: short\n'auth.key': key-123456,\n");
    table = sandbox.write(join(sandbox.overlay, "known-values.tsv"), `source\tpattern\nfile\t${sandbox.home}/*.yml\nenv\tKEEL_TEST_SECRET\n`);
  });
  afterEach(() => sandbox.close());

  it("load_takesSecretNamedKeys_ofSixCharactersOrMore", () => {
    const values = withEnv({ KEEL_TEST_SECRET: "env-secret-1" }, () => knownvalues.load(table));
    assert.deepEqual(values.map((known) => [known.value, known.key, known.origin]),
                     [["pw-abcdef", "password", "app.yml"], ["key-123456", "auth.key", "app.yml"], ["env-secret-1", "KEEL_TEST_SECRET", "env"]]);
  });

  describe("file patterns follow Python glob", () => {
    beforeEach(() => {
      sandbox.write(join(sandbox.home, "cfg", "top.conf"), "token: top-value-1\n");
      sandbox.write(join(sandbox.home, "cfg", ".dot.conf"), "token: dot-value-1\n");
      sandbox.write(join(sandbox.home, "cfg", "sub", "deep.conf"), "token: deep-value-1\n");
      sandbox.write(join(sandbox.home, "cfg", "sub", "sub2", "deeper.conf"), "token: deeper-value-1\n");
      mkdirSync(join(sandbox.home, "cfg", "dirx.conf"));
    });

    function loadedValues(pattern: string): string[] {
      const path = sandbox.write(join(sandbox.overlay, "globs.tsv"), `source\tpattern\nfile\t${sandbox.home}/cfg/${pattern}\n`);
      return knownvalues.load(path).map((known) => known.value);
    }

    it("load_readsDoubleStarAsStar_notAsRecursion", () => {
      assert.deepEqual(loadedValues("**/*.conf"), ["deep-value-1"]);
    });

    it("load_treatsBracesAsLiteralText", () => {
      assert.deepEqual(loadedValues("{top,sub/deep}.conf"), []);
    });

    it("load_skipsDotfiles_unlessThePatternNamesTheDot", () => {
      assert.deepEqual(loadedValues("*.conf"), ["top-value-1"]);
      assert.deepEqual(loadedValues(".*.conf"), ["dot-value-1"]);
    });
  });

  it("load_matchesSecretKeyNames_withPythonIgnoreCaseForDottedAndDotlessI", () => {
    sandbox.write(join(sandbox.home, "turkic.yml"), "credentİal: dotted-value-1\nCREDENTıAL: dotless-value-1\n");
    const path = sandbox.write(join(sandbox.overlay, "turkic.tsv"), `source\tpattern\nfile\t${sandbox.home}/turkic.yml\n`);
    assert.deepEqual(knownvalues.load(path).map((known) => known.value), ["dotted-value-1", "dotless-value-1"]);
  });

  it("load_findsNoValue_forAnEnvRowNamingAnObjectMember", () => {
    const path = sandbox.write(join(sandbox.overlay, "members.tsv"), "source\tpattern\nenv\tconstructor\nenv\ttoString\n");
    assert.deepEqual(knownvalues.load(path), []);
  });

  it("load_raises_whenSourceIsUnknown", () => {
    const path = sandbox.write(join(sandbox.overlay, "bad.tsv"), "source\tpattern\nurl\thttp://x\n");
    assert.throws(() => knownvalues.load(path), OverlayDataError);
  });

  it("find_namesPathLineAndKey_neverTheValue", () => {
    const values = [{ value: "pw-abcdef", key: "password", origin: "app.yml" }];
    const hits = knownvalues.find(knownvalues.numberedLines("r.md", "ok\nuse pw-abcdef here\n"), values);
    assert.equal(hits[0]?.describe(), "r.md:2 holds the value of password (app.yml)");
  });
});

describe("RepoKeyTest", () => {
  it("normalizeRepoKey_returnsOwnerRepo_forEachOriginForm", () => {
    for (const url of ["git@example.com:Acme/App.git", "https://example.com/acme/app", "/tmp/remotes/acme/app.git/"]) {
      assert.equal(normalizeRepoKey(url), "acme/app", url);
    }
  });

  it("normalizeRepoKey_returnsNone_whenSingleSegment", () => {
    assert.equal(normalizeRepoKey("app.git"), null);
  });
});

describe("ReadTsvTest", () => {
  let sandbox: Sandbox;
  beforeEach(() => {
    sandbox = new Sandbox();
  });
  afterEach(() => sandbox.close());

  it("readTsv_returnsRows_whenHeaderMatches", () => {
    const path = sandbox.write(join(sandbox.overlay, "x.tsv"), "# note\n\na\tb\n1\t2\n");
    assert.deepEqual(readTsv(path, ["a", "b"]), [{ a: "1", b: "2" }]);
  });

  it("readTsv_raises_whenHeaderDiffers", () => {
    const path = sandbox.write(join(sandbox.overlay, "x.tsv"), "a\tc\n1\t2\n");
    assert.throws(() => readTsv(path, ["a", "b"]), OverlayDataError);
  });

  it("readTsv_returnsNoRows_whenFileMissing", () => {
    assert.deepEqual(readTsv(join(sandbox.overlay, "absent.tsv"), ["a"]), []);
  });

  it("readTsv_acceptsOptionalTrailingColumns_whenPresentOrAbsent", () => {
    const withColumn = sandbox.write(join(sandbox.overlay, "x.tsv"), "a\tb\tc\n1\t2\t3\n");
    const without = sandbox.write(join(sandbox.overlay, "y.tsv"), "a\tb\n1\t2\n");
    assert.deepEqual(readTsv(withColumn, ["a", "b"], ["c"]), [{ a: "1", b: "2", c: "3" }]);
    assert.deepEqual(readTsv(without, ["a", "b"], ["c"]), [{ a: "1", b: "2" }]);
    assert.throws(() => readTsv(withColumn, ["a", "b"]), OverlayDataError);
  });

  it("readTsv_acceptsEachLeadingRunOfOptionalColumns_butNotAGap", () => {
    const first = sandbox.write(join(sandbox.overlay, "p.tsv"), "a\tc\n1\t3\n");
    const both = sandbox.write(join(sandbox.overlay, "q.tsv"), "a\tc\td\n1\t3\t4\n");
    const gap = sandbox.write(join(sandbox.overlay, "r.tsv"), "a\td\n1\t4\n");
    assert.deepEqual(readTsv(first, ["a"], ["c", "d"]), [{ a: "1", c: "3" }]);
    assert.deepEqual(readTsv(both, ["a"], ["c", "d"]), [{ a: "1", c: "3", d: "4" }]);
    assert.throws(() => readTsv(gap, ["a"], ["c", "d"]), OverlayDataError);
  });
});

describe("FireLineTest", () => {
  it("parseFireLine_returnsTheRecord_onlyForAJsonObjectLine", () => {
    assert.deepEqual(parseFireLine('{"rule_id":"K1","outcome":"warn"}'), { rule_id: "K1", outcome: "warn" });

    assert.deepEqual(
      ["", "  ", '{"rule_id":"K1"', "[1]", "7", "null"].map(parseFireLine),
      [null, null, null, null, null, null],
    );
  });
});
