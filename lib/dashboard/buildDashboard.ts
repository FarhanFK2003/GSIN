// Investigation Dashboard model (Task 13). Pure: built from rows the signed-in Analyst may
// read (RLS). Independent of the graph rendering code (design: secondary features must not
// depend on it).

export interface DashboardReportRow {
  id: string;
  title: string;
  created_at: string;
  analyst_id: string;
  extraction_status: string;
  matching_status: string;
}
export interface DashboardIndicatorRow {
  id: string;
  report_id: string;
  indicator_type: string;
  raw_value: string;
  normalized_value: string | null;
  review_status: string;
  corroboration_level: string;
}
export interface DashboardRelationshipRow {
  id: string;
  report_a_id: string;
  report_b_id: string;
  relationship_type: "exact_match" | "similarity_lead";
  shared_normalized_value: string;
  similarity_score: number;
  discovery_timestamp: string;
  review_status: string;
  corroboration_level: string;
}

export const LEVEL_ORDER = ["corroborated", "human-reviewed", "unverified", "disputed", "invalidated"] as const;
export const SELECTION_LIMITS = { min: 2, max: 10 } as const;
export const RECENT_RELATIONSHIPS = 10;
export const INDICATORS_PER_LEVEL = 8;

export interface DashboardReport extends DashboardReportRow {
  connections: number;
}

export interface Dashboard {
  viewerId: string;
  reports: DashboardReport[];
  recentRelationships: DashboardRelationshipRow[];
  indicatorsByLevel: { level: string; count: number; items: DashboardIndicatorRow[] }[];
  /** Groups of ≥ 2 reports connected by linking relationships (selection suggestions). */
  relatedGroups: string[][];
  /** Relationships that count as links between reports (for selection validation). */
  links: [string, string][];
  truncated: boolean;
}

/**
 * A relationship links two reports for selection when it is currently valid
 * (review_status 'active', i.e. not needs_review) and no Analyst has disputed or
 * invalidated it. Exact matches and similarity leads both count.
 */
export function isLinking(r: Pick<DashboardRelationshipRow, "review_status" | "corroboration_level">): boolean {
  return r.review_status === "active" && r.corroboration_level !== "disputed" && r.corroboration_level !== "invalidated";
}

export function buildDashboard(input: {
  viewerId: string;
  reports: DashboardReportRow[];
  indicators: DashboardIndicatorRow[];
  relationships: DashboardRelationshipRow[];
  truncated?: boolean;
}): Dashboard {
  const reportIds = new Set(input.reports.map((r) => r.id));
  const relationships = input.relationships.filter((r) => reportIds.has(r.report_a_id) && reportIds.has(r.report_b_id));
  const links: [string, string][] = relationships.filter(isLinking).map((r) => [r.report_a_id, r.report_b_id]);

  const connections = new Map<string, Set<string>>();
  for (const [a, b] of links) {
    if (!connections.has(a)) connections.set(a, new Set());
    if (!connections.has(b)) connections.set(b, new Set());
    connections.get(a)!.add(b);
    connections.get(b)!.add(a);
  }

  const reports = [...input.reports]
    .sort((x, y) => (x.created_at < y.created_at ? 1 : x.created_at > y.created_at ? -1 : 0))
    .map((r) => ({ ...r, connections: connections.get(r.id)?.size ?? 0 }));

  const recentRelationships = [...relationships]
    .sort((x, y) => (x.discovery_timestamp < y.discovery_timestamp ? 1 : x.discovery_timestamp > y.discovery_timestamp ? -1 : 0))
    .slice(0, RECENT_RELATIONSHIPS);

  const indicators = input.indicators.filter((i) => reportIds.has(i.report_id));
  const indicatorsByLevel = LEVEL_ORDER.map((level) => {
    const all = indicators.filter((i) => i.corroboration_level === level);
    return { level, count: all.length, items: all.slice(0, INDICATORS_PER_LEVEL) };
  });

  return {
    viewerId: input.viewerId,
    reports,
    recentRelationships,
    indicatorsByLevel,
    relatedGroups: connectedGroups(reports.map((r) => r.id), links),
    links,
    truncated: Boolean(input.truncated),
  };
}

/** Connected components (size ≥ 2) of the report link graph, largest first, stable. */
export function connectedGroups(reportIds: string[], links: [string, string][]): string[][] {
  const parent = new Map(reportIds.map((id) => [id, id]));
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(x, root);
    return root;
  };
  for (const [a, b] of links) {
    if (!parent.has(a) || !parent.has(b)) continue;
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const groups = new Map<string, string[]>();
  for (const id of reportIds) {
    const root = find(id);
    groups.set(root, [...(groups.get(root) ?? []), id]);
  }
  return [...groups.values()].filter((g) => g.length >= 2).sort((x, y) => y.length - x.length);
}

export type SelectionCheck = { ok: true; reportIds: string[] } | { ok: false; error: string; unlinked?: string[] };

/**
 * Task 13.2 rule (approved): 2–10 distinct reports, every one of them readable and linked
 * to at least one OTHER selected report by a linking relationship.
 */
export function validateSelection(selected: string[], readableReportIds: Set<string>, links: [string, string][]): SelectionCheck {
  const ids = [...new Set(selected)];
  if (ids.length < SELECTION_LIMITS.min) return { ok: false, error: `Select at least ${SELECTION_LIMITS.min} related reports.` };
  if (ids.length > SELECTION_LIMITS.max) return { ok: false, error: `Select at most ${SELECTION_LIMITS.max} reports.` };
  if (ids.some((id) => !readableReportIds.has(id))) return { ok: false, error: "One or more selected reports are not available." };
  const chosen = new Set(ids);
  const linked = new Set<string>();
  for (const [a, b] of links) {
    if (chosen.has(a) && chosen.has(b) && a !== b) {
      linked.add(a);
      linked.add(b);
    }
  }
  const unlinked = ids.filter((id) => !linked.has(id));
  if (unlinked.length > 0) {
    return {
      ok: false,
      error: "Every selected report must be connected to another selected report by an active relationship.",
      unlinked,
    };
  }
  return { ok: true, reportIds: ids };
}

/** Task 13.2 → 14 seam: returned for a valid selection until generation exists. */
export const GENERATION_NOT_AVAILABLE = "Investigation report generation is not available yet.";
