import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import * as cli from "../../lib/evidence/cli.ts"
import { committedRepo, writeFiles } from "./fixture.ts"

const KEEL = join(import.meta.dirname, "..", "..", "bin", "keel.ts")

describe("keel comments scan", () => {
  const repos: string[] = []
  after(() => repos.forEach((repo) => rmSync(repo, { recursive: true, force: true })))

  function repoWith(files: Record<string, string>): string {
    const repo = committedRepo(files)
    repos.push(repo)
    git(repo, "branch", "base")
    return repo
  }

  function git(repo: string, ...args: string[]): string {
    return execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim()
  }

  function commitAll(repo: string): void {
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "change")
  }

  function scan(...args: string[]): { status: number | null; stdout: string; stderr: string } {
    return spawnSync(process.execPath, [KEEL, "comments", ...args], { encoding: "utf8" })
  }

  function scanRepo(repo: string, base = "base"): ReturnType<typeof scan> {
    return scan("scan", "--repo", repo, "--base", base)
  }

  it("scan_printsCleanWithTheReviewersSummaryAndTheScannedTree_whenTheChangedFilesHoldOnlyAShebang", () => {
    const repo = repoWith({ "old.ts": "// a comment in a file the change leaves alone\n", "gone.ts": "// deleted\n" })
    writeFiles(repo, { "src/a.ts": "export const a = 1\n", "bin/run.mjs": "#!/usr/bin/env node\nrun()\n", "notes.md": "# Notes\n" })
    rmSync(join(repo, "gone.ts"))

    const completed = scanRepo(repo)

    assert.equal(completed.status, 0, completed.stderr)
    const head = git(repo, "rev-parse", "HEAD")
    const [outcome, summary, ...rest] = completed.stdout.trimEnd().split("\n")
    assert.equal(outcome, "CLEAN")
    const scanned = /^files=2 comments=1 delete=0 must_kill=0 encode=0 keep=1 · keel comments scan · tree ([0-9a-f]{40}) · HEAD ([0-9a-f]{40}) · base ([0-9a-f]{40})$/.exec(summary ?? "")
    assert.deepEqual(scanned?.slice(2), [head, head], summary)
    assert.equal(git(repo, "show", `${scanned?.[1]}:src/a.ts`), "export const a = 1")
    assert.deepEqual(rest, [])
  })

  it("scan_printsReviewWithEachFileAndLine_forCommittedEditedAndUntrackedFiles", () => {
    const repo = repoWith({ "edited.ts": "// was here before\nexport const a = 1\n" })
    writeFiles(repo, { "committed.ts": "export const b = 2 // new\n" })
    commitAll(repo)
    appendFileSync(join(repo, "edited.ts"), "export const c = 3\n")
    writeFiles(repo, { "untracked.yml": "a: 1\n" })

    const completed = scanRepo(repo)

    assert.equal(completed.status, 1, completed.stderr)
    const lines = completed.stdout.trimEnd().split("\n")
    assert.deepEqual(lines.slice(0, -1), ["REVIEW", "committed.ts:1 comment", "edited.ts:1 comment", "untracked.yml undecided: the scan cannot decide a .yml"])
    assert.match(lines.at(-1) ?? "", /^3 to judge in 3 code files · keel comments scan · tree /)
  })

  it("scan_leavesOutFilesOnlyTheBaseChanged", () => {
    const repo = repoWith({ "a.ts": "export const a = 1\n" })
    git(repo, "checkout", "-q", "base")
    writeFiles(repo, { "theirs.ts": "// theirs\n" })
    commitAll(repo)
    git(repo, "checkout", "-q", "-b", "topic", "HEAD~1")
    writeFiles(repo, { "mine.ts": "export const b = 2\n" })

    const completed = scanRepo(repo)

    assert.equal(completed.status, 0, completed.stdout)
  })

  it("scan_saysNoCodeFileWasInScope_whenOnlyDocsAndDeletionsChanged", () => {
    const repo = repoWith({ "gone.ts": "// deleted\n" })
    rmSync(join(repo, "gone.ts"))
    writeFileSync(join(repo, "notes.md"), "# Notes\n")

    const completed = scanRepo(repo)

    assert.equal(completed.status, 0, completed.stderr)
    const lines = completed.stdout.split("\n")
    assert.equal(lines[1], "no code file in scope: none of the 2 changed files holds code, so no comment was looked for")
    assert.match(lines[2] ?? "", /^files=0 comments=0 /)
  })

  it("scan_leavesASymlinkAndAStagedIgnoredFileToTheReviewer", () => {
    const repo = repoWith({ ".gitignore": "ignored.ts\n" })
    symlinkSync(".gitignore", join(repo, "link.ts"))
    writeFileSync(join(repo, "ignored.ts"), "// note\n")
    git(repo, "add", "-f", "ignored.ts")

    const completed = scanRepo(repo)

    assert.equal(completed.status, 1, completed.stdout)
    assert.deepEqual(completed.stdout.split("\n").slice(1, 3), [
      "link.ts undecided: a symlink or a submodule",
      "ignored.ts undecided: git lists it as changed but the snapshot tree does not hold the change",
    ])
  })

  it("scan_refusesInsteadOfPrintingClean_whenNothingChangedOrTheBaseIsUnknown", () => {
    const repo = repoWith({ "a.ts": "export const a = 1\n" })

    for (const [base, reason] of [["base", "nothing changed since base"], ["nowhere", "nowhere does not resolve to a commit"]] as const) {
      const completed = scanRepo(repo, base)
      assert.equal(completed.status, 3, base)
      assert.equal(completed.stdout, "")
      assert.equal(completed.stderr.trimEnd(), `keel: refused: ${reason}`)
    }
  })

  it("scan_refusesWhenTypescriptIsNotInstalled_andTreatsAnyOtherLoadFailureAsInternal", async (t) => {
    const repo = repoWith({ "a.ts": "export const a = 1\n" })
    t.mock.method(cli.seams, "loadCommentScan", () => Promise.reject(new Error("load failed")))
    for (const [resolves, status] of [[false, 3], [true, 70]] as const) {
      t.mock.method(cli.seams, "typescriptResolves", () => resolves)
      assert.equal(await cli.main(["comments", "scan", "--repo", repo, "--base", "base"]), status)
    }
  })

  it("scan_isAUsageError_withoutASubcommandOrAnOption", () => {
    for (const args of [[], ["list"], ["scan"], ["scan", "--repo", "."]]) {
      const completed = scan(...args)
      assert.equal(completed.status, 2, args.join(" "))
      const [problem, ...usage] = completed.stderr.split("\n")
      assert.equal(problem, "keel: keel comments scan --repo <path> --base <ref>")
      assert.ok(usage.some((line) => line.trim().startsWith("keel comments scan --repo <path> --base <ref>   (is there any comment to judge?")), completed.stderr)
    }
  })
})
