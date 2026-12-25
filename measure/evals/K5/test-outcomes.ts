import type { TestEvent } from "node:test/reporters"

export default async function* testOutcomes(events: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const event of events) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue
    if (event.data.details.type === "suite") continue
    yield JSON.stringify({ file: event.data.file, name: event.data.name, passed: event.type === "test:pass" }) + "\n"
  }
}
