import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { SigningFailed, useApprover } from '../lib/evidence/approver.ts';
import { withNodePreload } from '../lib/node-preload.ts';

export const APPROVER_KEY_VARIABLE = 'KEEL_TEST_APPROVER_KEY';
export const OWNER_DECLINES_VARIABLE = 'KEEL_TEST_OWNER_DECLINES';

const keyPath = process.env[APPROVER_KEY_VARIABLE];
if (keyPath) useTestApproverKey(keyPath, process.env[OWNER_DECLINES_VARIABLE] === '1');

export function writeTestApproverKey(path: string): string {
  writeFileSync(path, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
  return path;
}

export function useTestApproverKey(path: string, declines = false): void {
  const privateKey = readFileSync(path, 'utf8');
  useApprover({
    publicKey: () => createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString(),
    sign: (payload) => {
      if (declines) throw new SigningFailed('the owner did not confirm: declined');
      return sign('sha256', Buffer.from(payload), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
    },
  });
}

export function testApproverEnv(keyFile: string, inheritedNodeOptions?: string): Record<string, string> {
  return withNodePreload(new URL(import.meta.url), { [APPROVER_KEY_VARIABLE]: keyFile }, inheritedNodeOptions);
}
