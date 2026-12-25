import { availableParallelism, loadavg } from 'node:os';

const PARALLEL_FILES_ENV = 'KEEL_PRECHECK_PARALLEL_FILES';
const CPUS_PER_TEST_FILE = 3;

export function parallelTestFiles(cpus = availableParallelism(), load = loadavg()[0]!, configured = process.env[PARALLEL_FILES_ENV]): number {
  const requested = Number(configured);
  if (Number.isInteger(requested) && requested > 0) return requested;
  if (load >= cpus) return 1;
  return Math.max(1, Math.floor(cpus / CPUS_PER_TEST_FILE));
}

export async function afterAllEnd<T>(running: Promise<T>[]): Promise<T[]> {
  await Promise.allSettled(running);
  return Promise.all(running);
}
