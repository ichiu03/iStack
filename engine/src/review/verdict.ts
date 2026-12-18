// The review verdict the done check reads: the reviewer's `ReviewResult` (result.ts), checked
// against its schema. Anything that doesn't fit is an error, never ship.
import { REVIEW_RESULT_SCHEMA, type ReviewResult, schemaErrors } from "./result.ts";

export type { ReviewResult };

/** The verdict, or the first way it doesn't fit the schema. */
export function parseVerdict(value: unknown): ReviewResult | string {
  return schemaErrors(REVIEW_RESULT_SCHEMA, value, "verdict")[0] ?? (value as ReviewResult);
}
