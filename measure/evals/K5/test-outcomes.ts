import type { TestEvent } from "node:test/reporters"

const FAILED_THROUGH_ITS_TESTS = "subtestsFailed"

export default async function* testOutcomes(events: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const event of events) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue
    if (event.data.details.type === "suite" && !failedByItself(event)) continue
    yield JSON.stringify({ file: event.data.file, name: event.data.name, passed: event.type === "test:pass" }) + "\n"
  }
}

function failedByItself(suite: TestEvent): boolean {
  if (suite.type !== "test:fail") return false
  const error = suite.data.details.error
  return !("failureType" in error && error.failureType === FAILED_THROUGH_ITS_TESTS)
}
