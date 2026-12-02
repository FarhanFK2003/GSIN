// Cytoscape.js elements, stylesheet and interaction controller for the Investigation Graph
// (Task 10.2). Framework-free so the behaviour is testable with headless Cytoscape.
import type cytoscape from "cytoscape";
import {
  indicatorClasses,
  relationshipClasses,
  relationshipLabel,
  truncate,
  type GraphData,
  type IndicatorCategory,
} from "./buildGraph";

export const nodeId = {
  report: (id: string) => `report:${id}`,
  indicator: (id: string) => `indicator:${id}`,
  relationship: (id: string) => `rel:${id}`,
};

export type Selection =
  | { kind: "report"; id: string }
  | { kind: "indicator"; id: string }
  | { kind: "relationship"; id: string }
  | null;

/** Parses a Cytoscape element id back to the selected graph item. */
export function parseElementId(elementId: string): Selection {
  const [prefix, id] = [elementId.slice(0, elementId.indexOf(":")), elementId.slice(elementId.indexOf(":") + 1)];
  if (!id) return null;
  if (prefix === "report") return { kind: "report", id };
  if (prefix === "indicator") return { kind: "indicator", id };
  if (prefix === "rel") return { kind: "relationship", id };
  return null;
}

export function selectionElementId(selection: Selection): string | null {
  if (!selection) return null;
  if (selection.kind === "report") return nodeId.report(selection.id);
  if (selection.kind === "indicator") return nodeId.indicator(selection.id);
  return nodeId.relationship(selection.id);
}

export function toElements(graph: GraphData): cytoscape.ElementDefinition[] {
  const elements: cytoscape.ElementDefinition[] = [];
  for (const r of graph.reports) {
    elements.push({ group: "nodes", data: { id: nodeId.report(r.id), label: truncate(r.title, 28) }, classes: "report" });
  }
  for (const i of graph.indicators) {
    elements.push({
      group: "nodes",
      data: { id: nodeId.indicator(i.id), label: truncate(i.normalizedValue ?? i.rawValue) },
      classes: indicatorClasses(i).join(" "),
    });
    elements.push({
      group: "edges",
      data: { id: `has:${i.id}`, source: nodeId.report(i.reportId), target: nodeId.indicator(i.id) },
      classes: "membership",
      selectable: false,
    });
  }
  for (const r of graph.relationships) {
    elements.push({
      group: "edges",
      data: {
        id: nodeId.relationship(r.id),
        source: nodeId.indicator(r.indicatorAId),
        target: nodeId.indicator(r.indicatorBId),
        label: relationshipLabel(r),
      },
      classes: relationshipClasses(r).join(" "),
    });
  }
  return elements;
}

/** Category colours and shapes (shape differs too, so colour is not the only cue). */
export const CATEGORY_STYLE: Record<IndicatorCategory, { color: string; shape: cytoscape.Css.NodeShape; label: string }> = {
  url: { color: "#22d3ee", shape: "ellipse", label: "URL" },
  phone_number: { color: "#34d399", shape: "diamond", label: "Phone number" },
  social_media_account: { color: "#a78bfa", shape: "hexagon", label: "Social account" },
  company_identity: { color: "#fbbf24", shape: "tag", label: "Company" },
  crypto_wallet_address: { color: "#fb923c", shape: "triangle", label: "Crypto wallet" },
};

export const GRAPH_STYLE: cytoscape.StylesheetJson = [
  {
    selector: "node",
    style: {
      label: "data(label)",
      color: "#e2e8f0",
      "font-size": 9,
      "text-valign": "bottom",
      "text-margin-y": 4,
      "text-wrap": "ellipsis",
      "text-max-width": "120px",
      "border-width": 1,
      "border-color": "#0f172a",
    },
  },
  {
    selector: "node.report",
    style: { shape: "round-rectangle", width: 44, height: 30, "background-color": "#475569", "border-color": "#cbd5e1", "border-width": 2, "font-size": 10, "font-weight": "bold" },
  },
  ...(Object.entries(CATEGORY_STYLE).map(([category, s]) => ({
    selector: `node.cat-${category}`,
    style: { shape: s.shape, "background-color": s.color, width: 22, height: 22 },
  })) as cytoscape.StylesheetJson),
  // Automated corroboration / explicit human review: a ring, never shown on leads.
  { selector: "node.corroborated", style: { "border-width": 3, "border-color": "#10b981" } },
  { selector: "node.human-reviewed", style: { "border-width": 3, "border-color": "#f8fafc" } },
  // Flagged indicators: dashed border (design).
  { selector: "node.flagged", style: { "border-width": 3, "border-style": "dashed", "border-color": "#f59e0b" } },
  // Analyst decisions: disputed = red halo; invalidated = faded with a red halo.
  { selector: "node.disputed", style: { "underlay-color": "#f43f5e", "underlay-opacity": 0.55, "underlay-padding": 6, "underlay-shape": "ellipse" } },
  {
    selector: "node.invalidated",
    style: { opacity: 0.4, "background-color": "#64748b", "underlay-color": "#f43f5e", "underlay-opacity": 0.35, "underlay-padding": 6, "underlay-shape": "ellipse" },
  },
  {
    selector: "edge",
    style: { "curve-style": "bezier", width: 1, "line-color": "#334155", "font-size": 8, color: "#cbd5e1", "text-rotation": "autorotate", "text-background-color": "#020617", "text-background-opacity": 0.8, "text-background-padding": "1px" },
  },
  { selector: "edge.membership", style: { width: 1, "line-color": "#334155", opacity: 0.6 } },
  { selector: "edge.relationship", style: { label: "data(label)" } },
  { selector: "edge.exact", style: { width: 3, "line-color": "#10b981", "line-style": "solid" } },
  { selector: "edge.lead", style: { width: 2, "line-color": "#38bdf8", "line-style": "dashed", "line-dash-pattern": [6, 4] } },
  { selector: "edge.needs-review", style: { "line-color": "#f59e0b", "line-style": "dotted", width: 2 } },
  { selector: "edge.disputed", style: { "line-color": "#f43f5e", opacity: 0.7 } },
  { selector: "edge.invalidated", style: { "line-color": "#f43f5e", opacity: 0.35 } },
  {
    selector: ":selected",
    style: { "overlay-color": "#f8fafc", "overlay-opacity": 0.25, "overlay-padding": 6 },
  },
];

export const LAYOUTS = {
  cose: { name: "cose", label: "Force-directed" },
  concentric: { name: "concentric", label: "Concentric" },
  breadthfirst: { name: "breadthfirst", label: "Hierarchy" },
  circle: { name: "circle", label: "Circle" },
  grid: { name: "grid", label: "Grid" },
} as const;
export type LayoutName = keyof typeof LAYOUTS;

/**
 * Force-directed layout is O(n²) per iteration: fine for the MVP dataset (~20 nodes, well
 * under 500 ms with the iteration cap below), seconds for hundreds of nodes. Larger graphs
 * therefore open with the concentric layout; the Analyst can still choose force-directed.
 */
export const FORCE_LAYOUT_MAX_NODES = 150;
export function defaultLayout(nodeCount: number): LayoutName {
  return nodeCount <= FORCE_LAYOUT_MAX_NODES ? "cose" : "concentric";
}

export function layoutOptions(name: LayoutName): cytoscape.LayoutOptions {
  // No animation, capped iterations: a re-layout of the MVP dataset stays within budget.
  if (name === "cose") {
    return { name: "cose", animate: false, randomize: false, numIter: 250, nodeRepulsion: () => 8000, idealEdgeLength: () => 70, padding: 24 };
  }
  if (name === "concentric") {
    return { name: "concentric", animate: false, padding: 24, concentric: (n: cytoscape.NodeSingular) => (n.hasClass("report") ? 2 : 1), levelWidth: () => 1 };
  }
  return { name, animate: false, padding: 24 } as cytoscape.LayoutOptions;
}

/** Selects exactly one element by id (if present). Returns whether it exists. */
export function selectElement(cy: cytoscape.Core, elementId: string | null): boolean {
  cy.elements(":selected").unselect();
  if (!elementId) return false;
  const element = cy.getElementById(elementId);
  if (element.empty() || !element.selectable()) return false;
  element.select();
  return true;
}

/**
 * Re-layout that never loses the selection: the selected element is remembered before the
 * layout runs and re-selected when it stops (layouts must not change what the Analyst is
 * inspecting). Resolves when the layout has stopped.
 */
export function relayout(cy: cytoscape.Core, name: LayoutName): Promise<string | null> {
  const selected = cy.elements(":selected").first();
  const selectedId = selected.nonempty() ? selected.id() : null;
  return new Promise((resolve) => {
    const layout = cy.layout(layoutOptions(name));
    layout.one("layoutstop", () => {
      if (selectedId && !cy.getElementById(selectedId).selected()) selectElement(cy, selectedId);
      resolve(selectedId);
    });
    layout.run();
  });
}

/** Wires selection events to a callback. */
export function bindSelection(cy: cytoscape.Core, onSelect: (selection: Selection) => void): void {
  cy.on("select", "node, edge", (event) => onSelect(parseElementId(event.target.id())));
  cy.on("tap", (event) => {
    if (event.target === cy) onSelect(null); // background tap clears the selection
  });
}
