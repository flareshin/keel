import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { pushTargets } from '../../lib/evidence/push_destination.ts';

describe('PushTargetsTest', () => {
  test('pushTargets_isOneBarePushOfHead_whenTheCommandNamesNoRefspec', () => {
    assert.deepEqual(pushTargets('origin', []), [
      { remote: 'origin', namesRefspecs: false, spec: { source: 'HEAD', destination: null } },
    ]);
  });

  test('pushTargets_isOneNamedTargetPerRefspec_keepingOnlySourceAndDestination', () => {
    const refspecs = [
      { source: 'feature', destination: 'main', forced: true, deletesDestination: false },
      { source: 'v1', destination: null, forced: false, deletesDestination: false },
    ];
    assert.deepEqual(pushTargets(null, refspecs), [
      { remote: null, namesRefspecs: true, spec: { source: 'feature', destination: 'main' } },
      { remote: null, namesRefspecs: true, spec: { source: 'v1', destination: null } },
    ]);
  });
});
