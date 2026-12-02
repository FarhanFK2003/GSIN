// Seed plan (Task 11): three fictional investment-scam reports by two seed Analysts.
// Pure data + derived values. Everything here is fictional:
//   - emails use the reserved ".example" TLD (RFC 2606);
//   - phones are in officially reserved fictional ranges that pass the platform's real
//     validation (libphonenumber-js/max, isValid(), no default country):
//       +1 202 555 0147   NANP 555-0100..555-0199 — reserved by NANPA for entertainment /
//                         advertising use (https://nanpa.com/numbering/555-line-numbers)
//       +44 20 7946 0123  Ofcom drama range 020 7946 0000..0999 (London)
//                         (https://www.ofcom.org.uk/phones-and-broadband/phone-numbers/numbers-for-drama)
//   - domains, handles, company names and wallet addresses are invented for the demo.
// Normalized values are computed with the production normalizer (no seed-only rules).
import { createHash } from "node:crypto";
import type { IndicatorType } from "@/lib/extraction/types";
import { normalizeIndicatorDetailed } from "@/lib/normalization/normalizeIndicator";

export type SeedReportKey = "A" | "B" | "C";

export const SEED_ANALYSTS = [
  { key: "analyst1", email: "analyst.one@gsin-seed.example", displayName: "Seed Analyst One" },
  { key: "analyst2", email: "analyst.two@gsin-seed.example", displayName: "Seed Analyst Two" },
] as const;
export type SeedAnalystKey = (typeof SEED_ANALYSTS)[number]["key"];

export interface SeedReport {
  key: SeedReportKey;
  seedKey: string;
  analyst: SeedAnalystKey;
  title: string;
  description: string;
}

export const SEED_REPORTS: SeedReport[] = [
  {
    key: "A",
    seedKey: "seed:report:A",
    analyst: "analyst1",
    title: "NovaTrade Capital",
    description:
      "Victim received a cold call from \"NovaTrade Capital\" promising 40% annual returns on crypto trading. " +
      "Funds were transferred to a wallet; contact then ceased. (Fictional seed report.)",
  },
  {
    key: "B",
    seedKey: "seed:report:B",
    analyst: "analyst1",
    title: "NovaTrade Investments",
    description:
      "Victim found an investment platform through an Instagram ad. Deposits were accepted; withdrawals were " +
      "blocked citing \"tax clearance fees\". (Fictional seed report.)",
  },
  {
    key: "C",
    seedKey: "seed:report:C",
    analyst: "analyst2",
    title: "Global Nova Investments",
    description:
      "Victim was introduced through a WhatsApp group to a \"Global Nova Investments\" scheme guaranteeing " +
      "returns. Losses followed the transfers. (Fictional seed report.)",
  },
];

export interface SeedEvidence {
  seedKey: string;
  report: SeedReportKey;
  fileName: string;
  content: string;
}

export const SEED_EVIDENCE: SeedEvidence[] = [
  {
    seedKey: "seed:evidence:A:1",
    report: "A",
    fileName: "evidence-a1.txt",
    content: [
      "[Fictional chat log — GSIN seed data]",
      "Caller: This is NovaTrade Capital LLC. Our crypto desk returns 40% a year.",
      "Caller: Register at https://novatrade-capital.com/invest and message @NovaTradeCapital on Telegram.",
      "Caller: Call me back on +1 202 555 0147.",
      "Caller: Send the deposit to bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh.",
      "",
    ].join("\n"),
  },
  {
    seedKey: "seed:evidence:B:1",
    report: "B",
    fileName: "evidence-b1.txt",
    content: [
      "[Fictional email thread — GSIN seed data]",
      "From: support desk, NovaTrade Capital LLC",
      "Welcome! Your dashboard: https://novatrade-capital.com/invest",
      "Questions? Telegram @NovaTradeCapital or +44 20 7946 0123.",
      "",
    ].join("\n"),
  },
  {
    seedKey: "seed:evidence:B:2",
    report: "B",
    fileName: "evidence-b2.txt",
    content: [
      "[Fictional withdrawal rejection notice — GSIN seed data]",
      "Your withdrawal is on hold pending a tax clearance fee.",
      "Pay through the client portal: https://novatrade-investments.net/portal",
      "",
    ].join("\n"),
  },
  {
    seedKey: "seed:evidence:C:1",
    report: "C",
    fileName: "evidence-c1.txt",
    content: [
      "[Fictional WhatsApp transcript — GSIN seed data]",
      "Admin (@GlobalNovaInvest): Global Nova Investments is a partner of NovaTrade Capital LLC.",
      "Admin: Guaranteed returns. Sign up at https://novatrade-investments.org/portal",
      "Admin: Questions? +1 202 555 0147",
      "Admin: Deposit address 0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
      "",
    ].join("\n"),
  },
];

export interface SeedIndicatorInput {
  seedKey: string;
  report: SeedReportKey;
  evidence: string; // evidence seed key
  type: IndicatorType;
  rawValue: string;
}

export const SEED_INDICATOR_INPUTS: SeedIndicatorInput[] = [
  { seedKey: "seed:indicator:A:url", report: "A", evidence: "seed:evidence:A:1", type: "url", rawValue: "https://novatrade-capital.com/invest" },
  { seedKey: "seed:indicator:A:phone", report: "A", evidence: "seed:evidence:A:1", type: "phone_number", rawValue: "+1 202 555 0147" },
  { seedKey: "seed:indicator:A:telegram", report: "A", evidence: "seed:evidence:A:1", type: "social_media_account", rawValue: "@NovaTradeCapital" },
  { seedKey: "seed:indicator:A:company", report: "A", evidence: "seed:evidence:A:1", type: "company_identity", rawValue: "NovaTrade Capital LLC" },
  { seedKey: "seed:indicator:A:wallet", report: "A", evidence: "seed:evidence:A:1", type: "crypto_wallet_address", rawValue: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh" },

  { seedKey: "seed:indicator:B:url", report: "B", evidence: "seed:evidence:B:1", type: "url", rawValue: "https://novatrade-capital.com/invest" },
  { seedKey: "seed:indicator:B:portal", report: "B", evidence: "seed:evidence:B:2", type: "url", rawValue: "https://novatrade-investments.net/portal" },
  { seedKey: "seed:indicator:B:telegram", report: "B", evidence: "seed:evidence:B:1", type: "social_media_account", rawValue: "@NovaTradeCapital" },
  { seedKey: "seed:indicator:B:company", report: "B", evidence: "seed:evidence:B:1", type: "company_identity", rawValue: "NovaTrade Capital LLC" },
  { seedKey: "seed:indicator:B:phone", report: "B", evidence: "seed:evidence:B:1", type: "phone_number", rawValue: "+44 20 7946 0123" },

  { seedKey: "seed:indicator:C:portal", report: "C", evidence: "seed:evidence:C:1", type: "url", rawValue: "https://novatrade-investments.org/portal" },
  { seedKey: "seed:indicator:C:phone", report: "C", evidence: "seed:evidence:C:1", type: "phone_number", rawValue: "+1 202 555 0147" },
  { seedKey: "seed:indicator:C:company", report: "C", evidence: "seed:evidence:C:1", type: "company_identity", rawValue: "NovaTrade Capital LLC" },
  { seedKey: "seed:indicator:C:whatsapp", report: "C", evidence: "seed:evidence:C:1", type: "social_media_account", rawValue: "@GlobalNovaInvest" },
  { seedKey: "seed:indicator:C:wallet", report: "C", evidence: "seed:evidence:C:1", type: "crypto_wallet_address", rawValue: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F" },
];

export interface SeedIndicator extends SeedIndicatorInput {
  normalizedValue: string;
  normalizationRule: string;
}

/** Normalizes every seed indicator with the production rules; fails if any is invalid. */
export function seedIndicators(): SeedIndicator[] {
  return SEED_INDICATOR_INPUTS.map((input) => {
    const outcome = normalizeIndicatorDetailed(input.type, input.rawValue);
    if (outcome.normalizedValue === null) {
      throw new Error(`seed indicator ${input.seedKey} does not pass ${outcome.normalizationRule}`);
    }
    return { ...input, normalizedValue: outcome.normalizedValue, normalizationRule: outcome.normalizationRule };
  });
}

export interface ExpectedRelationship {
  reports: [SeedReportKey, SeedReportKey];
  type: "exact_match" | "similarity_lead";
  /** Indicator seed keys on each side (same order as reports). */
  indicators: [string, string];
  description: string;
}

/** Task 11.2: the seven relationships matching must discover on a fresh environment. */
export const EXPECTED_RELATIONSHIPS: ExpectedRelationship[] = [
  { reports: ["A", "B"], type: "exact_match", indicators: ["seed:indicator:A:url", "seed:indicator:B:url"], description: "URL novatrade-capital.com/invest" },
  { reports: ["A", "B"], type: "exact_match", indicators: ["seed:indicator:A:telegram", "seed:indicator:B:telegram"], description: "Telegram @NovaTradeCapital" },
  { reports: ["A", "B"], type: "exact_match", indicators: ["seed:indicator:A:company", "seed:indicator:B:company"], description: "Company NovaTrade Capital LLC" },
  { reports: ["A", "C"], type: "exact_match", indicators: ["seed:indicator:A:phone", "seed:indicator:C:phone"], description: "Phone +12025550147" },
  { reports: ["A", "C"], type: "exact_match", indicators: ["seed:indicator:A:company", "seed:indicator:C:company"], description: "Company NovaTrade Capital LLC" },
  { reports: ["B", "C"], type: "exact_match", indicators: ["seed:indicator:B:company", "seed:indicator:C:company"], description: "Company NovaTrade Capital LLC" },
  { reports: ["B", "C"], type: "similarity_lead", indicators: ["seed:indicator:B:portal", "seed:indicator:C:portal"], description: "URL novatrade-investments.net/portal ≈ .org/portal" },
];

export function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/** Deterministic UUID-shaped name for a seed evidence object (no original filename in paths). */
export function seedObjectName(seedKey: string): string {
  const h = createHash("sha256").update(`gsin-seed-object:${seedKey}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
