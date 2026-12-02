import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { Registration } from "../../measure/lib/measurekit/hook_settings.ts"

function registration(command: string): Registration {
  return new Registration("PreToolUse", "Bash", { type: "command", command })
}

describe("hook registration", () => {
  it("script_isTheFirstNonInterpreterWord_whenTheCommandRunsNodeDirectly", () => {
    const hook = registration("node /keel/hooks/git-guard/git-guard.ts")
    assert.equal(hook.script, "/keel/hooks/git-guard/git-guard.ts")
    assert.equal(hook.hookName, "git-guard")
  })

  it("script_skipsLeadingEnvironmentAssignments", () => {
    const hook = registration("A=1 B=2 node /keel/hooks/ship-gate/ship-gate.ts")
    assert.equal(hook.script, "/keel/hooks/ship-gate/ship-gate.ts")
    assert.equal(hook.hookName, "ship-gate")
  })

  it("script_skipsInterpreterOptions_beforeTheScript", () => {
    const hook = registration("node --import=/keel/hooks/lib/hookkit/compile-cache.ts /keel/hooks/ship-gate/ship-gate.ts")
    assert.equal(hook.script, "/keel/hooks/ship-gate/ship-gate.ts")
    assert.equal(hook.hookName, "ship-gate")
  })

  it("script_keepsAnArgumentWithAnEqualsSign_afterTheScript", () => {
    const hook = registration("node /keel/hooks/demo/demo.js A=1")
    assert.equal(hook.script, "/keel/hooks/demo/demo.js")
  })
})

describe("hook registration matcher", () => {
  const covers = (matcher: string, toolName: string) =>
    new Registration("PreToolUse", matcher, { type: "command", command: "node /k/hooks/x/x.ts" }).coversTool(toolName)

  it("coversTool_coversEveryTool_whenTheMatcherIsAStarOrEmpty", () => {
    assert.equal(covers("*", "mcp__x__y"), true)
    assert.equal(covers("", "Bash"), true)
  })

  it("coversTool_readsALetterDigitUnderscoreAndBarMatcher_asAnExactList", () => {
    assert.equal(covers("Bash|Edit", "Edit"), true)
    assert.equal(covers("Bash|Edit", "BashOutput"), false)
  })

  it("coversTool_readsHyphensSpacesAndCommas_asPartOfAnExactList", () => {
    assert.equal(covers("Edit, Write", "Write"), true)
    assert.equal(covers("Bash,Edit", "Bash"), true)
    assert.equal(covers("mcp__my-server__merge_pull_request", "mcp__my-server__merge_pull_request"), true)
    assert.equal(covers("mcp__my-server__merge_pull_request", "mcp__my-server__merge_pull_request_x"), false)
  })

  it("coversTool_readsAnyOtherMatcher_asAnUnanchoredRegex", () => {
    assert.equal(covers("^mcp__.+__merge_pull_request$", "mcp__github__merge_pull_request"), true)
    assert.equal(covers("mcp__terminal__.", "mcp__terminal__run_in_terminal"), true)
    assert.equal(covers("mcp__terminal", "mcp__terminal__run_in_terminal"), false)
    assert.equal(covers("^mcp__.+__merge_pull_request$", "mcp__github__get_pull_request"), false)
  })

  it("coversTool_coversNoTool_whenTheMatcherIsNotAValidRegex", () => {
    assert.equal(covers("mcp__(", "mcp__("), false)
  })

  it("coversTool_trimsWhitespaceAroundAnExactList", () => {
    assert.equal(covers(" Bash | Edit ", "Bash"), true)
    assert.equal(covers(" Bash | Edit ", "Edit"), true)
  })

  it("listedTools_returnsTheNamesOfAnExactList", () => {
    assert.deepEqual(new Registration("PreToolUse", " Bash | mcp__gitea__push_files ", {}).listedTools(), ["Bash", "mcp__gitea__push_files"])
  })

  it("listedTools_returnsNoName_whenTheMatcherMatchesAllOrIsARegex", () => {
    assert.deepEqual(new Registration("PreToolUse", "*", {}).listedTools(), [])
    assert.deepEqual(new Registration("PreToolUse", "", {}).listedTools(), [])
    assert.deepEqual(new Registration("PreToolUse", "^mcp__gitea__push_files$", {}).listedTools(), [])
  })

  it("readsAsRegex_isTrue_onlyForAMatcherClaudeCodeReadsAsARegex", () => {
    assert.equal(new Registration("PreToolUse", "^mcp__gitea__.+$", {}).readsAsRegex(), true)
    assert.equal(new Registration("PreToolUse", "mcp__(", {}).readsAsRegex(), true)
    assert.equal(new Registration("PreToolUse", "Bash|Edit", {}).readsAsRegex(), false)
    assert.equal(new Registration("PreToolUse", "*", {}).readsAsRegex(), false)
    assert.equal(new Registration("PreToolUse", "", {}).readsAsRegex(), false)
  })
})
