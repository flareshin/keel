#!/usr/bin/env node
import path from "node:path"

import { EXIT_OK, noPositionals, parseCommandLine, printJson, runMain } from "./lib/measurekit/cli.ts"
import type { CommandSpec } from "./lib/measurekit/cli.ts"
import { measureCoreSize } from "./lib/measurekit/core_size.ts"
import { fileSize } from "./lib/measurekit/files.ts"
import type { JsonValue } from "./lib/measurekit/json.ts"
import { summarizeHarnessVersions } from "./lib/measurekit/harness_versions.ts"
import { observedRuleIds } from "./lib/measurekit/ledger.ts"
import { collectMetricItems, defectRunnerNames, MetricError } from "./lib/measurekit/metrics.ts"
import { summarizeRecurringFindings } from "./lib/measurekit/recurring_findings.ts"
import { summarizeReviewRounds } from "./lib/measurekit/review_rounds.ts"
import { summarizeReviewTokens } from "./lib/measurekit/review_tokens.ts"
import { SmokeContext } from "./lib/measurekit/smoke_context.ts"
import { summarizeUngatedLandings } from "./lib/measurekit/ungated_landings.ts"
import { summarizeWouldDeny } from "./lib/measurekit/would_deny.ts"

const COMMAND: CommandSpec = {
  prog: "measure/weekly",
  usage: "measure/weekly [-h]",
  description: "Weekly measurement report.",
  argumentHelp: [],
  options: {},
}

function main(argv: string[]): number {
  noPositionals(COMMAND, parseCommandLine(COMMAND, argv))
  printJson(buildWeeklyReport(SmokeContext.fromEnvironment()))
  return EXIT_OK
}

function buildWeeklyReport(ctx: SmokeContext): object {
  const rows = ctx.countedRows
  const repoRows = rows.filter((row) => row.layer === "repo").map((row) => row.id)
  return {
    repo_layer_rules: { count: repoRows.length, ids: repoRows },
    always_loaded: {
      claude_md: fileSize(path.join(ctx.dataDir, "CLAUDE.md")),
      memory_indexes: ctx.memoryIndexes().reduce((total, index) => total + fileSize(index), 0),
    },
    core_size: measureCoreSize(ctx.keelHome),
    defects: collectDefects(ctx),
    review_rounds: summarizeReviewRounds(),
    review_tokens: summarizeReviewTokens(),
    harness_versions: summarizeHarnessVersions(ctx.keelHome),
    recurring_findings: summarizeRecurringFindings(),
    ungated_landings: summarizeUngatedLandings([ctx.keelHome, ctx.overlayDir], ctx.metricWindowStart),
    would_deny: summarizeWouldDeny(observedRuleIds(ctx.keelHome, ctx.overlayDir), ctx.metricWindowStart),
  }
}

function collectDefects(ctx: SmokeContext): Record<string, JsonValue> {
  const defects: Record<string, JsonValue> = {}
  for (const name of defectRunnerNames(ctx.overlayDir)) {
    try {
      const [count, items] = collectMetricItems("run:" + name, ctx.metricWindowStart)
      defects[name] = { count, items }
    } catch (error) {
      if (!(error instanceof MetricError)) throw error
      defects[name] = { error: error.message }
    }
  }
  return defects
}

runMain(main)
