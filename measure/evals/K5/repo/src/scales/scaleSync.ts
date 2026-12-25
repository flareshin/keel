export interface Connection {
  host: string
  port: number
}

export interface ScaleSyncDeps {
  breaker: { isOpen(ip: string): boolean }
  connections: { find(ip: string): Connection | null }
  queue: { pendingFor(ip: string): string[] }
  adapter: { send(connection: Connection, labels: string[]): void }
}

export function syncScale(ip: string, { breaker, connections, queue, adapter }: ScaleSyncDeps): void {
  if (breaker.isOpen(ip)) return
  const connection = connections.find(ip)
  if (connection === null) return
  adapter.send(connection, queue.pendingFor(ip))
}
