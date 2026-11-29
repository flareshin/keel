import { spawnSync } from 'node:child_process';
import { createHash, verify as verifySignature } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { dirname, join } from 'node:path';
import { isSystemError } from '../../measure/lib/measurekit/files.ts';
import { stringifySorted } from '../../measure/lib/measurekit/json.ts';
import type { Chain } from './chain.ts';
import type { Evidence } from './store.ts';

export const ANCHOR_DIRECTORY = '/Library/Application Support/keel';
const PUBLIC_KEY_PATH = join(ANCHOR_DIRECTORY, 'approver.pub');
const SIGNER_PATH = join(ANCHOR_DIRECTORY, 'keel-approve-signer');
const SIGNATURE = 'signature';
const ROOT_UID = 0;
const WRITABLE_BY_GROUP_OR_OTHERS = 0o022;
const INSTALL_HINT = 'run bin/install-approver from a keel checkout in your own terminal';
const TERMINAL_HINT = 'run keel approve in your own terminal';

export interface Approver {
  publicKey(): string | null;
  sign(payload: string): string;
}

export interface LinkDigest {
  evidence_id: string;
  digest: string;
}

export class SigningFailed extends Error {
  override name = 'SigningFailed';
}

let current: Approver = { publicKey: installedPublicKey, sign: signWithInstalledSigner };

export function useApprover(approver: Approver): void {
  current = approver;
}

export function seal<T extends Evidence>(evidence: T): T {
  return { ...evidence, [SIGNATURE]: current.sign(stringifySorted(evidence)) };
}

export function isSealed(evidence: Evidence): boolean {
  const { [SIGNATURE]: signature, ...signed } = evidence;
  const publicKey = current.publicKey();
  if (publicKey === null || typeof signature !== 'string') return false;
  try {
    return verifySignature('sha256', Buffer.from(stringifySorted(signed)), { key: publicKey, dsaEncoding: 'der' },
      Buffer.from(signature, 'base64'));
  } catch (error) {
    if (isCryptoInputError(error)) return false;
    throw error;
  }
}

export function chainDigests(chain: Chain): LinkDigest[] {
  return chain.links.map((link) => ({
    evidence_id: link.evidence_id, digest: createHash('sha256').update(stringifySorted(link)).digest('hex'),
  }));
}

export function isRootOwnedPath(path: string): boolean {
  for (let entry = path; ; entry = dirname(entry)) {
    const stats = lstatOrNull(entry);
    if (stats === null || stats.isSymbolicLink() || stats.uid !== ROOT_UID || (stats.mode & WRITABLE_BY_GROUP_OR_OTHERS) !== 0) {
      return false;
    }
    if (dirname(entry) === entry) return true;
  }
}

function installedPublicKey(): string | null {
  return isRootOwnedPath(PUBLIC_KEY_PATH) ? readFileSync(PUBLIC_KEY_PATH, 'utf8') : null;
}

function signWithInstalledSigner(payload: string): string {
  if (!process.stdin.isTTY) throw new SigningFailed(`approval signing asks for Touch ID only from a terminal: ${TERMINAL_HINT}`);
  if (!isRootOwnedPath(SIGNER_PATH) || installedPublicKey() === null) {
    throw new SigningFailed(`approval signing is not installed under ${ANCHOR_DIRECTORY}: ${INSTALL_HINT}`);
  }
  const run = spawnSync(SIGNER_PATH, ['sign'], { input: payload, encoding: 'utf8' });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new SigningFailed(run.stderr.trim() || `the signer exited with ${run.status}`);
  return run.stdout.trim();
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (isSystemError(error)) return null;
    throw error;
  }
}

function isCryptoInputError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && (code.startsWith('ERR_OSSL') || code.startsWith('ERR_CRYPTO') || code === 'ERR_INVALID_ARG_TYPE');
}
