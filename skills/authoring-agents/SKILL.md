---
name: authoring-agents
description: Choosing the form for delegated work and writing a subagent definition or an agent brief. Trigger; you are about to call `Agent` or a workflow `agent()` with a prompt of your own that runs past a one-line lookup, the same brief goes into a second dispatch, a new or edited `agents/*.md` file, "make an agent for X", "write a brief for the worker". Do NOT use for a quick lookup a few tool calls settle, an agent that keeps failing (improving-agents), the owner's loose one-line words (deepening-prompts), or a review dispatch.
---

# Authoring agents

Delegated work fails in two places: the wrong form (a new agent where a brief would do, always-on text where a skill would do) and a brief that leaves the agent guessing. This skill picks the cheapest form that works and writes the definition and the brief so the agent can finish without the conversation it never saw. The form order and the "large input, small answer" test are adapted from Harness² (github.com/google-research/harness2 at 1cfe254, Apache-2.0, `harness2/core/prompts.py`). The split, fold and prune rules are adapted from Anthropic's "Building agents: When to fold subagents into your main agent loop" (claude.com/resources/articles, 2026-10-22). The research-brief Done-when items are adapted from Gemini DemoLab (github.com/google-gemini/demolab at 6a5e364, Apache-2.0, `skills/deep-research/SKILL.md` step 3).

## Pick the form

Take the first form that can hold the work. Each later one costs more to keep.

| Form | Use it when | Cost |
|---|---|---|
| A brief to an existing agent (`general-purpose`, `Explore`, or `worker` where one is installed) | one task, not recurring | nothing kept |
| A skill | a recurring situation with a recognisable trigger | its description is always loaded |
| A script | a deterministic step agents hand-rolled and got wrong or slow | code and tests to keep |
| A new agent definition | a bounded sub-task whose input is large and whose answer is small, or one that needs a fixed tool set, model or effort | a file to keep; it sees only its file and the brief |
| A hook | a mechanical rule an agent must not be able to skip | runs on every matching call |
| Always-on text (CLAUDE.md, ledger prose) | a short rule that applies to every run | paid on every turn; cut something to add it |

A new agent is a bad trade when its output is as large as its input: the parent reads it all again. Pick `worker`, or `general-purpose` where no `worker` is installed, before writing a new definition, with the model and the effort picked as below.

Split delegated work by context, not by problem type or by team. Give an agent a piece that needs little from the rest of the run and returns a compact result; one agent per kind of problem passes the same facts through several handoffs and loses detail at each.

Fold an agent back into the main loop, as a skill for its procedure and a tool or script for its calls, when it chains on another agent's output, reads the same data as one, or is often called together with one. Keep it without a comparison when it needs a fresh or parallel context, or its tools or instructions would conflict with the main loop's. Otherwise fold one agent at a time: treat the fold as the candidate in `improving-agents` steps 4–6 (it needs no failing runs) and adopt it unless the label is `hurt`, after checking that the folded run still makes every check the agent made.

## Write the definition

An agent file is `agents/<name>.md` (keel-wide: the plugin install serves it as `keel:<name>`; the link install links it through a `settings/links.tsv` row), `~/git/keel-overlay/agents/` (personal or company), or `.claude/agents/` in one repository.

- **Frontmatter.** `name:` equals the file name; `description:` says when to dispatch it and when not, in one or two sentences; `tools:` lists only what the role needs (without it the agent inherits every tool, and keel's agent test requires it for keel agents); `effort:` or `model:` only when the role needs a pin. A reviewer or verifier leaves `model:` out so the model hook can raise it. The hook reads pins from `.claude/agents/<name>.md` in each directory from the dispatch's cwd up to its repository root (the closest wins), then `~/.claude/agents/<name>.md`; for a `keel:<name>` plugin agent from `agents/<name>.md` in the keel checkout the hook runs from, and for another plugin's `<plugin>:<name>` from `agents/<name>.md` under its install path in `installed_plugins.json`. It keeps a `model: haiku` pin only when `tools:` lists no Edit, MultiEdit, Write or NotebookEdit; it keeps any other pin as written, whatever tier it names. An agent it cannot find gets the hook's default model.
- **Body.** Who it is, what it receives, what it returns and in what shape, and what it does not do. A research agent's body also carries the two research items under Done when in Write the brief. It never sees the main conversation, so state the working directory rule (absolute paths; cwd resets between Bash calls) and where its output goes.
- **Output.** A fixed first line or schema the caller can check (a `VERDICT`, a count, a JSON shape). A read-only role says it never edits.

## Write the brief

The brief is all the agent knows. Include:

- **Goal and why**, in one or two sentences.
- **Target**: absolute paths, the branch or commit, the files worth reading first.
- **Already ruled out**: what you checked and what it showed, so the agent does not redo it.
- **Scope**: what is in, what is out, and that it does not commit, push or widen the change unless told.
- **Done when**: the check that proves it and the evidence to quote — a runner summary, an exit code, a count.
  A research brief, or the body of a research agent definition, adds two items: each key number comes back as an exact quote or the raw output it was read from, with its source; and when the search or tool budget runs out, the agent stops and returns the verified findings so far, the gaps left, and the word `INCOMPLETE` on its first line. That reply is a reported stop, not a finished brief, so it does not count as done.
- **Return shape**: the format and length of the reply. When the deliverable has a shape the agent must match (a report, a layout, a file format), point at a finished example to copy (or inline a short one when none exists), beside the checkable first line or schema, not in place of it.
- **On failure**: one bounded fallback and a stop condition; a tool error is reported with its output, not retried blindly.

Leave out your hypothesis as a fact, your verdict on the work and any "this looks correct" language: an agent handed a conclusion tends to return it confirmed. A coding brief tells the agent to load `writing-readable-code` or inlines the rules the task touches.

## Pick the model and effort

Adapted from Addy Osmani's "Which Claude model should you build with?" (claude.dev/blog, 2026-11-09).

- Pick the model and the effort separately, each from how hard this task is; neither fixes the other, so `opus` at `low` and `sonnet` at `high` are both normal. Model, by the judgment the task needs: `sonnet` when the goal and approach are clear, `opus` for tricky logic, an unclear root cause or a change across coupled files, `haiku` for an `Explore` lookup. Effort, by how much reasoning it takes: `low` for fully specified work, `medium` when some choices are left to the agent, `high` for careful multi-step reasoning, `xhigh` for the rare task harder than that. An agent description that gives its own scale wins.
- Name both on the call. The hook's own values (`sonnet`, `medium`) are fallbacks for a call that names none, not a recommendation: whenever the hook would fill in or raise a value, in auto mode it denies the call instead and names the value to set, so name the final `model` and `effort` (leave out a `model` or `effort` the agent file pins: a pinned value is not repeated, and a `haiku` named on the call is raised even when the file pins it), and give the agent a check it can run on its own work: a test, a build or a script that calls the endpoint. A self-check usually costs less than more effort. In a Workflow script, set `model` and `effort` in the opts of every `agent()` call: the hook cannot fill values into a script, only deny it.
- When the result is not good enough, change one thing at a time, in this order: give the agent that self-check, raise whichever of the effort and the model the task was misjudged on: effort one level when the reasoning was cut short, the next model up when judgment or knowledge was missing. Past `high`, try the next model up before another effort level; effort does not add knowledge the model lacks.
- When a grader or a test checks each item, run every item at `low` and rerun only the failures at `high`. In a published comparison this passed slightly more tasks than running every item at `high`, at under two thirds of the cost.
- Put `haiku` only on work where a wrong answer is cheap to spot, such as finding files, running tests and reading logs, and only on an `Explore` dispatch, or on an agent whose file pins `haiku` and has no edit tools, called with `model` left out: the hook raises a `haiku` named on any other call, or a `haiku` pin on an agent with edit tools, to `sonnet`. Code edits stay on `sonnet` or above, and a review or judgment dispatch names `opus`; one that puts VERDICT, NEEDS_FIXES or review-lenses in its prompt and leaves `model` out is raised to `opus` outside auto mode. The hook has no ceiling: a dispatch that names `fable`, or a tier released later, keeps that model even with a judgment marker, and the hook does not check that the name exists. A judgment marker raises only an omitted model, `haiku`, or a `haiku`, `sonnet` or `inherit` pin.
- A dispatch that runs on `fable` (named in the call, or pinned by the agent file's `model:`) at `low` or `medium` for multi-step work tends to stop early, so its brief adds: "Do not stop while you still owe work the brief asked for; a list of what remains is not a finished brief. Diagnose ordinary obstacles (errors, timeouts, empty results) and work through them with the access you have. A hook or permission denial, or a file the brief puts off limits, is a hard blocker: report it with its output, do not retry it or reach the same effect another way, and finish the parts that do not depend on it. Stop early only when the brief cannot move forward without the caller's answer. This does not replace the approval that risky actions need." Dispatches on any other model skip it (the hook never assigns `fable` itself), since it adds output tokens.

## Check it

- A new definition: dispatch it once on a small real task; the first reply shows whether the return shape holds. Until the file is loadable, pass its body as the brief to a `general-purpose` agent. A keel-wide file loads as `keel:<name>` once it is merged into `~/git/keel`, which the plugin reads in place; an overlay file needs its `links.tsv` row and a `bin/link --write`.
- A brief: read it as the agent would, with no other context. Every path it names exists, and "done" is something the agent can run.

## Prune what is kept

Every kept skill and agent costs on each run, so when adding one, look at its neighbours:

- **Unused or overlapping.** A skill with zero Skill-tool loads in `~/.claude` transcripts since it shipped, an agent with zero Agent-tool dispatches in those transcripts, or one whose trigger or rule another already covers, is merged or removed through the normal review path.
- **Written for an older model.** Text that only made sense for a weaker model, such as repeated warnings or step-by-step instructions for work the model now plans itself, is removed as an `improving-agents` candidate; the removal is adopted unless the label is `hurt`. A tagged `[ID]` rule leaves through its ledger row (`measure/propose --model-upgrade`), not by deleting the text.

## Rules
- [K5] Pick the first form in the table that holds the work; a new agent definition or always-on text needs a reason the earlier forms cannot carry it.
- [K1] A brief for a reviewer or verifier carries the material, not the author's verdict.
- [K2] Every brief names its done check and the evidence the agent returns.
