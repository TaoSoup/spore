// Tests only: the tagger's reads all ask the one local model since the Claude API paths were deleted (owner, Dec 18),
// so a request no longer names which read sent it. Fake clients in the quorum scenes tell the careful read (C) from
// the first (A) and second (B) reads by the model name, as when they were two models: this gives the first-read engines
// DEFAULT_MODEL again while the careful engine keeps cfg.model. Production never does this.
import { DEFAULT_MODEL } from "../../lib/narrtags.mjs";

export function splitModels(t, quickModel = DEFAULT_MODEL) {
  for (const e of [t?.quick, t?.qb]) if (e) e.model = quickModel;
  if (t?.batch) t.batch.model = quickModel;
  return t;
}
