import assert from "node:assert/strict"
import { test } from "node:test"

import { syncScale } from "./scaleSync.ts"
import type { Connection, ScaleSyncDeps } from "./scaleSync.ts"

function scaleDeps(overrides: Partial<ScaleSyncDeps> = {}) {
  const sent: { connection: Connection; labels: string[] }[] = []
  const deps: ScaleSyncDeps = {
    breaker: { isOpen: () => false },
    connections: { find: () => null },
    queue: { pendingFor: () => [] },
    adapter: { send: (connection, labels) => { sent.push({ connection, labels }) } },
    ...overrides,
  }
  return { deps, sent }
}

test("syncScale sends the pending labels to the connected scale", () => {
  const connection = { host: "scale-7", port: 9100 }
  const { deps, sent } = scaleDeps({ connections: { find: () => connection }, queue: { pendingFor: () => ["apple"] } })

  syncScale("scale-7", deps)

  assert.deepEqual(sent, [{ connection, labels: ["apple"] }])
})

test("syncScale sends nothing when the scale has no connection", () => {
  const { deps, sent } = scaleDeps()

  syncScale("scale-7", deps)

  assert.deepEqual(sent, [])
})
