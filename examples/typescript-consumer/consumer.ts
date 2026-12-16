// Consumer-project check: imports every published export subpath.
// Run: npm run typecheck (pinned typescript 5.9.3 devDependency)
import * as m0 from "@mohamad824/stellar-preflight";
import * as m1 from "@mohamad824/stellar-preflight/provider";
import * as m2 from "@mohamad824/stellar-preflight/repair";
import * as m3 from "@mohamad824/stellar-preflight/claimable";
import * as m4 from "@mohamad824/stellar-preflight/savings";
import * as m5 from "@mohamad824/stellar-preflight/approval";
import * as m6 from "@mohamad824/stellar-preflight/sdp";
import * as m7 from "@mohamad824/stellar-preflight/tracking";
import * as m8 from "@mohamad824/stellar-preflight/xdr";
import * as m9 from "@mohamad824/stellar-preflight/intelligence";
import * as m10 from "@mohamad824/stellar-preflight/asset";
import * as m11 from "@mohamad824/stellar-preflight/issuer-verification";
import * as m12 from "@mohamad824/stellar-preflight/failure-intelligence";
import * as m13 from "@mohamad824/stellar-preflight/guardian";
import * as m14 from "@mohamad824/stellar-preflight/repair-simulation";
import * as m15 from "@mohamad824/stellar-preflight/rest";
import * as m16 from "@mohamad824/stellar-preflight/batch-optimizer";
import * as m17 from "@mohamad824/stellar-preflight/metrics";
import * as m18 from "@mohamad824/stellar-preflight/csv";
import * as m19 from "@mohamad824/stellar-preflight/benchmark-v2";
import * as m20 from "@mohamad824/stellar-preflight/version";
import * as m21 from "@mohamad824/stellar-preflight/concurrency";
import * as m22 from "@mohamad824/stellar-preflight/nonce-store";
import * as m23 from "@mohamad824/stellar-preflight/policy";
import * as m24 from "@mohamad824/stellar-preflight/spending-reservations";
import * as m25 from "@mohamad824/stellar-preflight/observability";
import * as m26 from "@mohamad824/stellar-preflight/webhooks";
import * as m27 from "@mohamad824/stellar-preflight/anomaly";
import * as m28 from "@mohamad824/stellar-preflight/fee-advice";
import * as m29 from "@mohamad824/stellar-preflight/signer-readiness";
import * as m30 from "@mohamad824/stellar-preflight/ssrf";
import * as m31 from "@mohamad824/stellar-preflight/redact";
import * as m32 from "@mohamad824/stellar-preflight/sep41";
import * as m33 from "@mohamad824/stellar-preflight/anchor";
import * as m34 from "@mohamad824/stellar-preflight/path-quote";
export const modules = [m0, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, m15, m16, m17, m18, m19, m20, m21, m22, m23, m24, m25, m26, m27, m28, m29, m30, m31, m32, m33, m34];
// Provenance failover/notFoundReads are typed (not any): a consumer
// can read them without narrowing.
export function provenanceNotes(v: m0.Verdict): string[] {
  const notes: string[] = [];
  const failover = v.provenance?.failover;
  if (failover) notes.push(
    `failover lastServed=${failover.lastServed?.kind ?? "none"} ` +
    `servedDuringVerdict=${failover.servedDuringVerdict.length}`);
  for (const read of v.provenance?.notFoundReads ?? [])
    notes.push(`404 ${read.role} cached=${read.cached}`);
  return notes;
}
