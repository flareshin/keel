export const WRITE_REFUSED = "write-review exit ";
export const WRITE_NOT_RUN = "keel evidence write-review did not run: ";
export const WRITE_SKIPPED = "keel evidence write-review skipped: ";
export const EVIDENCE_NOT_JSON = "KEEL-EVIDENCE line is not JSON";

const UNSAVED_WRITE_DETAILS = [WRITE_REFUSED, WRITE_NOT_RUN, WRITE_SKIPPED, EVIDENCE_NOT_JSON] as const;

export function isUnsavedWriteDetail(detail: string): boolean {
  return UNSAVED_WRITE_DETAILS.some((start) => detail.startsWith(start));
}
