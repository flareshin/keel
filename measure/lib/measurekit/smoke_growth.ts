import { BASELINE_FILE, BaselineError, measureCoreSize, newestBaseline } from "./core_size.ts"
import type { CoreBaseline, CoreSize } from "./core_size.ts"
import { GitError } from "./gitutil.ts"
import { PASS, WARN } from "./metrics.ts"
import { assertion } from "./smoke_context.ts"
import type { Assertion, SmokeContext } from "./smoke_context.ts"

const GROWTH_LIMIT_PERCENT = 10
const MEASURES = ["design_md_bytes", "non_test_loc"] as const

export function checkCoreGrowth(ctx: SmokeContext): Assertion[] {
  let current: CoreSize
  let baseline: CoreBaseline
  try {
    baseline = newestBaseline(ctx.keelHome)
    current = measureCoreSize(ctx.keelHome)
  } catch (error) {
    if (error instanceof BaselineError || error instanceof GitError) return [assertion("core-growth", "all", WARN, `core growth not checked: ${error.message}`)]
    throw error
  }
  const detail = MEASURES.map((measure) => `${measure} ${current[measure]} vs baseline ${baseline[measure]} (${signedPercent(current[measure], baseline[measure])})`).join("; ")
  const over = MEASURES.filter((measure) => (current[measure] - baseline[measure]) * 100 > GROWTH_LIMIT_PERCENT * baseline[measure])
  if (over.length === 0) return [assertion("core-growth", "all", PASS, detail)]
  return [assertion("core-growth", "all", WARN, `${detail}; over ${GROWTH_LIMIT_PERCENT}%: ${over.join(", ")}; raise ${BASELINE_FILE} only in a reviewed commit that says why`)]
}

function signedPercent(current: number, baseline: number): string {
  const percent = ((current - baseline) / baseline) * 100
  return `${percent >= 0 ? "+" : ""}${percent.toFixed(1)}%`
}
