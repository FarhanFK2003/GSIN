import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fakeAdmin } from "@/test-utils/fakeAdmin";
import {
  checkIndependence,
  decideCorroboration,
  evaluateIndependence,
  type CorroborationLevel,
  type EvidenceProvenance,
  type SupportCandidate,
} from "./independenceChecker";

const prov = (indicatorId: string, analystId: string, evidenceFileId: string | null, contentHash: string | null): EvidenceProvenance => ({
  indicatorId,
  analystId,
  evidenceFileId,
  contentHash,
});
const X = prov("x", "analyst-1", "file-1", "hash-1");
const support = (supporter: EvidenceProvenance, over: Partial<SupportCandidate> = {}): SupportCandidate => ({
  supporter,
  relationshipType: "exact_match",
  relationshipReviewStatus: "active",
  relationshipLevel: "unverified",
  supporterLevel: "unverified",
  valuesStillMatch: true,
  ...over,
});

describe("evaluateIndependence", () => {
  it("different analysts, files and hashes → independent", () => {
    expect(evaluateIndependence(X, prov("y", "analyst-2", "file-2", "hash-2"))).toEqual({ isIndependent: true });
  });
  it("same analyst → same_analyst (even with different files and hashes)", () => {
    expect(evaluateIndependence(X, prov("y", "analyst-1", "file-2", "hash-2"))).toEqual({ isIndependent: false, reason: "same_analyst" });
  });
  it("same evidence file → same_evidence_file", () => {
    expect(evaluateIndependence(X, prov("y", "analyst-2", "file-1", "hash-1"))).toEqual({ isIndependent: false, reason: "same_evidence_file" });
  });
  it("identical content under a different file → duplicate_evidence_content", () => {
    expect(evaluateIndependence(X, prov("y", "analyst-2", "file-2", "hash-1"))).toEqual({
      isIndependent: false,
      reason: "duplicate_evidence_content",
    });
  });
  it("no evidence file on either side → never independent", () => {
    expect(evaluateIndependence(X, prov("y", "analyst-2", null, null)).isIndependent).toBe(false);
    expect(evaluateIndependence(prov("x", "analyst-1", null, null), prov("y", "analyst-2", "file-2", "hash-2")).isIndependent).toBe(false);
  });
  it("is symmetric", () => {
    const y = prov("y", "analyst-2", "file-2", "hash-1");
    expect(evaluateIndependence(X, y)).toEqual(evaluateIndependence(y, X));
  });
});

describe("decideCorroboration", () => {
  const independent = prov("y", "analyst-2", "file-2", "hash-2");

  it("one independent exact_match supporter → corroborated (two independent sources)", () => {
    expect(decideCorroboration(X, "unverified", [support(independent)])).toMatchObject({ level: "corroborated", independentCount: 1 });
  });
  it("many indicators from one evidence file / repeated extractions do not inflate the count", () => {
    const sameFile = [prov("y1", "analyst-1", "file-1", "hash-1"), prov("y2", "analyst-1", "file-1", "hash-1"), prov("y3", "analyst-1", "file-1", "hash-1")];
    const result = decideCorroboration(X, "unverified", sameFile.map((p) => support(p)));
    expect(result).toMatchObject({ level: "unverified", independentCount: 0 });
    // The same supporter offered twice (e.g. re-run) counts once.
    expect(decideCorroboration(X, "unverified", [support(independent), support(independent)]).independentCount).toBe(1);
  });
  it.each([
    ["similarity lead", { relationshipType: "similarity_lead" as const }],
    ["needs_review relationship", { relationshipReviewStatus: "needs_review" }],
    ["disputed relationship", { relationshipLevel: "disputed" as const }],
    ["invalidated relationship", { relationshipLevel: "invalidated" as const }],
    ["disputed supporter", { supporterLevel: "disputed" as const }],
    ["invalidated supporter", { supporterLevel: "invalidated" as const }],
    ["values no longer match", { valuesStillMatch: false }],
  ])("%s never corroborates, however independent", (_label, over) => {
    expect(decideCorroboration(X, "unverified", [support(independent, over)]).level).toBe("unverified");
  });
  it("downgrades corroborated → unverified when qualifying support is gone", () => {
    expect(decideCorroboration(X, "corroborated", [support(independent, { relationshipReviewStatus: "needs_review" })]).level).toBe("unverified");
  });
  it.each(["human-reviewed", "disputed", "invalidated"] as CorroborationLevel[])("never changes an Analyst decision (%s)", (level) => {
    expect(decideCorroboration(X, level, []).level).toBe(level);
    expect(decideCorroboration(X, level, [support(independent)]).level).toBe(level);
  });
  it("records why evidence was excluded", () => {
    expect(decideCorroboration(X, "unverified", [support(prov("y", "analyst-1", "file-9", "hash-9"))]).excluded).toEqual([
      { indicatorId: "y", reason: "same_analyst" },
    ]);
  });
});

// --- Properties -------------------------------------------------------------------------

const provArb = (id: string) =>
  fc.record({
    indicatorId: fc.constant(id),
    analystId: fc.constantFrom("a1", "a2", "a3"),
    evidenceFileId: fc.option(fc.constantFrom("f1", "f2", "f3"), { nil: null, freq: 5 }),
    contentHash: fc.constantFrom("h1", "h2", "h3"),
  });
const levelArb = fc.constantFrom<CorroborationLevel>("unverified", "corroborated", "human-reviewed", "disputed", "invalidated");
const candidatesArb = fc
  .array(
    fc.record({
      p: provArb("tmp"),
      relationshipType: fc.constantFrom<"exact_match" | "similarity_lead">("exact_match", "similarity_lead"),
      relationshipReviewStatus: fc.constantFrom("active", "needs_review"),
      relationshipLevel: levelArb,
      supporterLevel: levelArb,
      valuesStillMatch: fc.boolean(),
    }),
    { maxLength: 8 },
  )
  .map((list) =>
    list.map((c, i): SupportCandidate => ({ ...c, supporter: { ...c.p, indicatorId: `y${i}` } })),
  );
const sameFileSameHash = (p: EvidenceProvenance) => (p.evidenceFileId === null ? { ...p, contentHash: null } : p);

describe("Property 7: Corroboration Requires Independence (Requirements 4.4, 4.5)", () => {
  it("corroborated only with an eligible exact_match supporter that differs in analyst, file and hash", () => {
    fc.assert(
      fc.property(provArb("x"), fc.constantFrom<CorroborationLevel>("unverified", "corroborated"), candidatesArb, (x, current, candidates) => {
        const xs = sameFileSameHash(x);
        const cs = candidates.map((c) => ({ ...c, supporter: sameFileSameHash(c.supporter) }));
        const { level, independentCount } = decideCorroboration(xs, current, cs);
        const qualifying = cs.filter(
          (c) =>
            c.relationshipType === "exact_match" &&
            c.relationshipReviewStatus === "active" &&
            !["disputed", "invalidated"].includes(c.relationshipLevel) &&
            !["disputed", "invalidated"].includes(c.supporterLevel) &&
            c.valuesStillMatch &&
            xs.evidenceFileId !== null &&
            c.supporter.evidenceFileId !== null &&
            c.supporter.analystId !== xs.analystId &&
            c.supporter.evidenceFileId !== xs.evidenceFileId &&
            c.supporter.contentHash !== xs.contentHash,
        );
        expect(independentCount).toBe(qualifying.length);
        expect(level).toBe(qualifying.length > 0 ? "corroborated" : "unverified");
        // Similarity leads alone never corroborate.
        if (cs.every((c) => c.relationshipType === "similarity_lead")) expect(level).toBe("unverified");
      }),
      { numRuns: 500 },
    );
  });

  it("Analyst decisions are never changed by automated recalculation", () => {
    fc.assert(
      fc.property(provArb("x"), fc.constantFrom<CorroborationLevel>("human-reviewed", "disputed", "invalidated"), candidatesArb, (x, current, cs) => {
        expect(decideCorroboration(x, current, cs).level).toBe(current);
      }),
      { numRuns: 200 },
    );
  });
});

describe("Property 8: Independence Failure Reason Recorded (Requirement 4.6)", () => {
  it("every failure carries one of the reasons; identical hashes always fail", () => {
    fc.assert(
      fc.property(provArb("a"), provArb("b"), (a, b) => {
        const result = evaluateIndependence(a, b);
        if (!result.isIndependent) {
          expect(["same_analyst", "same_evidence_file", "duplicate_evidence_content", "no_evidence_file"]).toContain(result.reason);
        } else {
          expect(result.reason).toBeUndefined();
        }
        if (a.contentHash === b.contentHash) expect(result.isIndependent).toBe(false);
      }),
      { numRuns: 300 },
    );
  });
});

describe("checkIndependence (stored provenance)", () => {
  it("evaluates the provenance loaded from the database, not caller claims", async () => {
    const admin = fakeAdmin({
      select: () => ({
        data: [
          { id: "a", evidence_file_id: "f1", scam_reports: { analyst_id: "u1" }, evidence_files: { content_hash: "h1" } },
          { id: "b", evidence_file_id: "f2", scam_reports: { analyst_id: "u2" }, evidence_files: { content_hash: "h1" } },
        ],
      }),
    });
    expect(await checkIndependence(admin.client, "a", "b")).toEqual({ isIndependent: false, reason: "duplicate_evidence_content" });
  });
  it("fails loudly for unknown indicators", async () => {
    const admin = fakeAdmin({ select: () => ({ data: [] }) });
    await expect(checkIndependence(admin.client, "a", "b")).rejects.toThrow("indicator not found");
  });
});
