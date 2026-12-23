import { spawnSync } from 'node:child_process';

const LSOF = '/usr/sbin/lsof';
const LSOF_FIELDS = ['-nP', '-F', 'pcfati'];
const LSOF_TIMEOUT_MS = 10_000;
const LSOF_MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const RELAY_INPUT_FD = '0';
const FIFO = 'FIFO';
const NO_WRITER_LISTED = 'lsof lists no process with the output open for writing';

interface OpenFile {
  pid: number;
  command: string;
  fd: string;
  access: string;
  type: string;
  inode: string;
}

export function outputHolders(relayPid: number, lsof: string = LSOF): string {
  const listed = spawnSync(lsof, LSOF_FIELDS, { encoding: 'utf8', timeout: LSOF_TIMEOUT_MS, maxBuffer: LSOF_MAX_OUTPUT_BYTES });
  if (listed.error !== undefined) return `the holders of the output are unknown: ${lsof} did not run: ${listed.error.message}`;
  return describeHolders(listed.stdout, relayPid);
}

export function describeHolders(lsofFields: string, relayPid: number): string {
  const openFiles = parseOpenFiles(lsofFields);
  const relayInput = openFiles.find((file) => file.pid === relayPid && file.fd === RELAY_INPUT_FD && file.type === FIFO);
  if (relayInput === undefined) return 'the holders of the output are unknown: the listing does not show the relay reading a FIFO';
  const others = openFiles.filter((file) => file.type === FIFO && file.inode === relayInput.inode && file.pid !== relayPid);
  const writers = others.filter(canWrite);
  if (writers.length > 0) return `the output is still open for writing in ${byProcess(writers)}`;
  const readers = others.filter((file) => !canWrite(file));
  if (readers.length > 0) return `${NO_WRITER_LISTED}; open for reading in ${byProcess(readers)}`;
  return NO_WRITER_LISTED;
}

function parseOpenFiles(lsofFields: string): OpenFile[] {
  const openFiles: OpenFile[] = [];
  let pid = 0;
  let command = '';
  let current: OpenFile | null = null;
  for (const line of lsofFields.split('\n')) {
    const value = line.slice(1);
    switch (line[0]) {
      case 'p':
        pid = Number(value);
        current = null;
        break;
      case 'c':
        command = value;
        break;
      case 'f':
        current = { pid, command, fd: value, access: '', type: '', inode: '' };
        openFiles.push(current);
        break;
      case 'a':
        if (current !== null) current.access = value;
        break;
      case 't':
        if (current !== null) current.type = value;
        break;
      case 'i':
        if (current !== null) current.inode = value;
        break;
    }
  }
  return openFiles;
}

function canWrite(file: OpenFile): boolean {
  return file.access === 'w' || file.access === 'u';
}

function byProcess(files: OpenFile[]): string {
  const fdsOfPid = new Map<number, OpenFile[]>();
  for (const file of files) fdsOfPid.set(file.pid, [...(fdsOfPid.get(file.pid) ?? []), file]);
  return [...fdsOfPid.values()]
    .map((held) => `${held[0]!.command} (pid ${held[0]!.pid}, fd ${held.map((file) => file.fd).join(' ')})`)
    .join(', ');
}
