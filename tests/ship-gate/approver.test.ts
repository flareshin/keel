import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { SigningFailed, installedApprover, isRootOwnedPath, isSealed, seal, useApprover } from '../../lib/evidence/approver.ts';
import type { Approver } from '../../lib/evidence/approver.ts';
import type { Evidence } from '../../lib/evidence/store.ts';

const directory = realpathSync(mkdtempSync(join(tmpdir(), 'keel-approver-')));
after(() => rmSync(directory, { recursive: true, force: true }));

const ROOT_OWNED_FILE = '/private/etc/hosts';
const ROOT_OWNED_EXECUTABLE = '/usr/bin/true';
const ROOT_OWNED_SILENT_FAILURE = '/usr/bin/false';
const ROOT_OWNED_LISTER = '/bin/ls';
const ROOT_OWNED_ECHO = '/bin/echo';
const THROUGH_ROOT_OWNED_SYMLINK = '/etc/hosts';
const ROOT_OWNED_WORLD_WRITABLE = '/private/tmp';
const evidence: Evidence = { schema: 1, kind: 'approval', evidence_id: 'approval-1', created_at: '2026-11-28T00:00:00Z',
  expires_at: '2026-11-29T00:00:00Z', root_run_id: 'rv-root-0001', heads: { 'acme/app': 'rv-1' } };

function userAnchor(name: string, publicKey: string): string {
  const anchor = join(directory, name);
  mkdirSync(anchor);
  writeFileSync(join(anchor, 'approver.pub'), publicKey);
  writeFileSync(join(anchor, 'keel-approve-signer'), '#!/bin/sh\n');
  return anchor;
}

function assertRefusedAsNotInstalled(installed: Approver, anchor: string): void {
  assertSigningFails(installed, `is not installed under ${anchor}`);
}

function assertSigningFails(installed: Approver, message: string): void {
  fromATerminal(() => assert.throws(() => installed.sign('{}'),
    (error: unknown) => error instanceof SigningFailed && error.message.includes(message)));
}

function fromATerminal<T>(run: () => T): T {
  const terminal = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  try {
    return run();
  } finally {
    if (terminal) Object.defineProperty(process.stdin, 'isTTY', terminal);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  }
}

function keyApprover() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    ownPublicKey: createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString(),
    sign: (payload: string) => sign('sha256', Buffer.from(payload), { key: privateKey, dsaEncoding: 'der' }).toString('base64'),
  };
}

describe('approver.isRootOwnedPath', () => {
  test('acceptsAFileWhoseWholePathIsOwnedAndWritableOnlyByRoot', () => {
    assert.equal(isRootOwnedPath(ROOT_OWNED_FILE), true);
  });

  test('refusesAFileTheUserOwns', () => {
    const path = join(directory, 'approver.pub');
    writeFileSync(path, 'key');
    assert.equal(isRootOwnedPath(path), false);
  });

  test('refusesASymlinkToARootOwnedFile', () => {
    const link = join(directory, 'hosts-link');
    symlinkSync(ROOT_OWNED_FILE, link);
    assert.equal(isRootOwnedPath(link), false);
  });

  test('refusesAPathThroughARootOwnedSymlink', () => {
    assert.equal(isRootOwnedPath(THROUGH_ROOT_OWNED_SYMLINK), false);
  });

  test('refusesARootOwnedEntryOthersCanWrite', () => {
    assert.equal(isRootOwnedPath(ROOT_OWNED_WORLD_WRITABLE), false);
  });

  test('refusesAMissingFile', () => {
    assert.equal(isRootOwnedPath(join(directory, 'absent.pub')), false);
  });
});

describe('approver.seal', () => {
  test('aSealedEvidenceVerifiesUntilAnyFieldChanges', () => {
    const approver = keyApprover();
    useApprover({ publicKey: () => approver.ownPublicKey, sign: approver.sign });
    const sealed = seal(evidence);
    assert.equal(isSealed(sealed), true);
    assert.equal(isSealed({ ...sealed, root_run_id: 'rv-other-0001' }), false);
    assert.equal(isSealed({ ...sealed, expires_at: '2099-12-31T00:00:00Z' }), false);
  });

  test('refusesAnUnsignedOrMalformedSignature', () => {
    const approver = keyApprover();
    useApprover({ publicKey: () => approver.ownPublicKey, sign: approver.sign });
    assert.equal(isSealed(evidence), false);
    assert.equal(isSealed({ ...evidence, signature: 'not base64 der' }), false);
    assert.equal(isSealed({ ...evidence, signature: 7 }), false);
  });

  test('refusesASealMadeWithAnotherKey', () => {
    const owner = keyApprover();
    const agent = keyApprover();
    useApprover({ publicKey: () => agent.ownPublicKey, sign: agent.sign });
    const forged = seal(evidence);
    useApprover({ publicKey: () => owner.ownPublicKey, sign: owner.sign });
    assert.equal(isSealed(forged), false);
  });

  test('refusesAKeyAndSignerInstalledInADirectoryTheUserOwns', () => {
    const approver = keyApprover();
    const anchor = userAnchor('user-anchor', approver.ownPublicKey);
    useApprover({ publicKey: () => approver.ownPublicKey, sign: approver.sign });
    const sealed = seal(evidence);
    assert.equal(isSealed(sealed), true);
    const userInstalled = installedApprover(join(anchor, 'approver.pub'), join(anchor, 'keel-approve-signer'));
    useApprover(userInstalled);
    assert.equal(userInstalled.publicKey(), null);
    assert.equal(isSealed(sealed), false);
    assertRefusedAsNotInstalled(userInstalled, anchor);
  });

  test('refusesToSignWhenOnlyThePublicKeyIsUserOwned', () => {
    const anchor = userAnchor('user-key', keyApprover().ownPublicKey);
    assertRefusedAsNotInstalled(installedApprover(join(anchor, 'approver.pub'), ROOT_OWNED_EXECUTABLE), dirname(ROOT_OWNED_EXECUTABLE));
  });

  test('refusesToSignWhenOnlyTheSignerIsUserOwned', () => {
    const anchor = userAnchor('user-signer', keyApprover().ownPublicKey);
    assertRefusedAsNotInstalled(installedApprover(ROOT_OWNED_FILE, join(anchor, 'keel-approve-signer')), anchor);
  });

  test('reportsTheExitStatusWhenTheSignerFailsSilently', () => {
    assertSigningFails(installedApprover(ROOT_OWNED_FILE, ROOT_OWNED_SILENT_FAILURE), 'the signer exited with 1');
  });

  test('reportsTheSignerErrorOutputWhenItFails', () => {
    assertSigningFails(installedApprover(ROOT_OWNED_FILE, ROOT_OWNED_LISTER), 'sign: No such file or directory');
  });

  test('returnsTheSignerOutputTrimmedAsTheSignature', () => {
    assert.equal(fromATerminal(() => installedApprover(ROOT_OWNED_FILE, ROOT_OWNED_ECHO).sign('{}')), 'sign');
  });

  test('refusesEverySealWhenThePublicKeyIsNotAKey', () => {
    const approver = keyApprover();
    useApprover({ publicKey: () => approver.ownPublicKey, sign: approver.sign });
    const sealed = seal(evidence);
    useApprover({ publicKey: () => 'not a key', sign: approver.sign });
    assert.equal(isSealed(sealed), false);
  });

  test('refusesEverySealWhenNoPublicKeyIsInstalled', () => {
    const approver = keyApprover();
    useApprover({ publicKey: () => approver.ownPublicKey, sign: approver.sign });
    const sealed = seal(evidence);
    useApprover({ publicKey: () => null, sign: approver.sign });
    assert.equal(isSealed(sealed), false);
  });
});
