#!/usr/bin/env node
import { EXIT_OK, noPositionals, parseCommandLine, printJson, runMain, stringOption } from "./lib/measurekit/cli.ts"
import type { CommandSpec } from "./lib/measurekit/cli.ts"
import { addDays } from "./lib/measurekit/dates.ts"
import { buildExpiryProposals, buildModelChangeProposals, buildRereviewProposals } from "./lib/measurekit/propose.ts"
import type { Proposal } from "./lib/measurekit/propose.ts"
import { workingModel } from "./lib/measurekit/session_models.ts"
import { SmokeContext } from "./lib/measurekit/smoke_context.ts"

const MODEL_WINDOW_DAYS = 14
const NO_MODEL_NOTE = `no working model observed in the last ${MODEL_WINDOW_DAYS} days of sessions; no model-change rereview proposed`

const COMMAND: CommandSpec = {
  prog: "measure/propose",
  usage: "measure/propose [-h] [--model-upgrade MODEL]",
  description: "Propose demotions for expired ledger rows and re-reviews for eval rows with no pass on the working model.",
  argumentHelp: [["--model-upgrade MODEL", "emit one re-review proposal per active row instead"]],
  options: { "model-upgrade": { type: "string" } },
}

function main(argv: string[]): number {
  const parsed = parseCommandLine(COMMAND, argv)
  noPositionals(COMMAND, parsed)
  const ctx = SmokeContext.fromEnvironment()
  const modelUpgrade = stringOption(parsed, "model-upgrade")
  printJson(modelUpgrade ? { proposals: buildRereviewProposals(ctx.countedRows, modelUpgrade), notes: [] } : proposeWeekly(ctx))
  return EXIT_OK
}

function proposeWeekly(ctx: SmokeContext): { proposals: Proposal[]; notes: string[] } {
  const expiry = buildExpiryProposals(ctx.countedRows, ctx.metricWindowStart, ctx.today)
  const model = workingModel(addDays(ctx.today, -MODEL_WINDOW_DAYS))
  if (model === null) return { proposals: expiry, notes: [NO_MODEL_NOTE] }
  return { proposals: [...expiry, ...buildModelChangeProposals(ctx.countedRows, model, ctx.metricWindowStart)], notes: [] }
}

runMain(main)
