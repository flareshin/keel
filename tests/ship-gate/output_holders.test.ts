import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { describeHolders, outputHolders } from '../../lib/evidence/output_holders.ts';

const RELAY_PID = 501;
const MISSING_LSOF = '/nonexistent/lsof';
const RELAY_READS_THE_FIFO = ['p501', 'ccat', 'f0', 'ar', 'tFIFO', 'i2140145946', 'f1', 'aw', 'tPIPE', 'i77'];

function listing(...processes: string[][]): string {
  return processes.flat().join('\n') + '\n';
}

describe('OutputHoldersTest', () => {
  test('describeHolders_namesTheWriter_whenAnotherProcessHoldsTheFifoOpenForWriting', () => {
    const sleeper = ['p500', 'csleep', 'f0', 'ar', 'tCHR', 'i339', 'f1', 'aw', 'tFIFO', 'i2140145946', 'f2', 'aw', 'tFIFO', 'i2140145946'];
    assert.equal(
      describeHolders(listing(sleeper, RELAY_READS_THE_FIFO), RELAY_PID),
      'the output is still open for writing in sleep (pid 500, fd 1 2)',
    );
  });

  test('describeHolders_saysNoWriter_whenOnlyReadersHoldTheFifo', () => {
    const reader = ['p400', 'cnode', 'f21', 'ar', 'tFIFO', 'i2140145946'];
    assert.equal(
      describeHolders(listing(reader, RELAY_READS_THE_FIFO), RELAY_PID),
      'lsof lists no process with the output open for writing; open for reading in node (pid 400, fd 21)',
    );
  });

  test('describeHolders_saysNoWriter_whenTheRelayAloneHoldsTheFifo', () => {
    assert.equal(describeHolders(listing(RELAY_READS_THE_FIFO), RELAY_PID), 'lsof lists no process with the output open for writing');
  });

  test('describeHolders_ignoresAnotherFifo_whenItsInodeDiffers', () => {
    const unrelated = ['p600', 'cbash', 'f1', 'aw', 'tFIFO', 'i999'];
    assert.equal(describeHolders(listing(unrelated, RELAY_READS_THE_FIFO), RELAY_PID), 'lsof lists no process with the output open for writing');
  });

  test('describeHolders_countsAReadWriteHolderAsAWriter', () => {
    const both = ['p700', 'cpython3', 'f5', 'au', 'tFIFO', 'i2140145946'];
    assert.equal(
      describeHolders(listing(both, RELAY_READS_THE_FIFO), RELAY_PID),
      'the output is still open for writing in python3 (pid 700, fd 5)',
    );
  });

  test('describeHolders_saysTheHoldersAreUnknown_whenTheListingLacksTheRelay', () => {
    const other = ['p500', 'csleep', 'f1', 'aw', 'tFIFO', 'i2140145946'];
    assert.equal(describeHolders(listing(other), RELAY_PID), 'the holders of the output are unknown: the listing does not show the relay reading a FIFO');
  });

  test('outputHolders_saysTheHoldersAreUnknown_whenLsofCannotRun', () => {
    assert.match(outputHolders(RELAY_PID, MISSING_LSOF), /^the holders of the output are unknown: \/nonexistent\/lsof did not run: .*ENOENT/);
  });
});
