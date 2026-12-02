// Interaction behaviour against real (headless) Cytoscape.js: element mapping, computed
// styles per node/edge type, selection retained across every re-layout and refresh.
import cytoscape from "cytoscape";
import { describe, expect, it, vi } from "vitest";
import { buildGraph } from "./buildGraph";
import {
  GRAPH_STYLE,
  LAYOUTS,
  bindSelection,
  defaultLayout,
  layoutOptions,
  parseElementId,
  relayout,
  selectElement,
  selectionElementId,
  toElements,
  type LayoutName,
} from "./cyGraph";
import { R1, VIEWER, evidenceRows, indicatorRows, relationshipRows, reportRows } from "./graphFixtures";

const data = buildGraph({ viewerId: VIEWER, reports: reportRows, evidence: evidenceRows, indicators: indicatorRows, relationships: relationshipRows });
const make = (elements = toElements(data)) =>
  cytoscape({ headless: true, styleEnabled: true, elements, style: GRAPH_STYLE, layout: layoutOptions("cose"), selectionType: "single" });

describe("elements", () => {
  it("one node per report and indicator, one edge per relationship plus membership edges", () => {
    const cy = make();
    expect(cy.nodes(".report")).toHaveLength(3);
    expect(cy.nodes(".indicator")).toHaveLength(6);
    expect(cy.edges(".relationship")).toHaveLength(3);
    expect(cy.edges(".membership")).toHaveLength(6);
    expect(cy.getElementById("rel:rel-exact").source().id()).toBe("indicator:i1");
    expect(cy.getElementById("rel:rel-exact").target().id()).toBe("indicator:i2");
    expect(cy.getElementById("has:i1").source().id()).toBe(`report:${R1}`);
  });

  it("membership edges cannot be selected; relationships and nodes can", () => {
    const cy = make();
    expect(cy.getElementById("has:i1").selectable()).toBe(false);
    expect(cy.getElementById("rel:rel-lead").selectable()).toBe(true);
    expect(selectElement(cy, "has:i1")).toBe(false);
    expect(selectElement(cy, "does-not-exist")).toBe(false);
  });

  it("parses element ids back to selections", () => {
    expect(parseElementId(`report:${R1}`)).toEqual({ kind: "report", id: R1 });
    expect(parseElementId("indicator:i1")).toEqual({ kind: "indicator", id: "i1" });
    expect(parseElementId("rel:rel-lead")).toEqual({ kind: "relationship", id: "rel-lead" });
    expect(parseElementId("has:i1")).toBeNull();
    expect(selectionElementId({ kind: "relationship", id: "x" })).toBe("rel:x");
  });
});

describe("computed styles", () => {
  const cy = make();
  const style = (id: string, prop: string) => cy.getElementById(id).style(prop);

  it("exact_match edges are solid; similarity leads dashed; needs_review dotted", () => {
    expect(style("rel:rel-exact", "line-style")).toBe("solid");
    expect(style("rel:rel-lead", "line-style")).toBe("dashed");
    expect(style("rel:rel-review", "line-style")).toBe("dotted");
  });

  it("report nodes and each indicator category look different", () => {
    const looks = ["report:" + R1, "indicator:i1", "indicator:i4", "indicator:i6"].map((id) => `${style(id, "shape")}|${style(id, "background-color")}`);
    expect(new Set(looks).size).toBe(4);
  });

  it("flagged indicators have a dashed border; disputed / invalidated are visibly marked", () => {
    expect(style("indicator:i3", "border-style")).toBe("dashed");
    expect(style("indicator:i1", "border-style")).toBe("solid");
    expect(Number(style("indicator:i4", "underlay-opacity"))).toBeGreaterThan(0); // disputed halo
    expect(Number(style("indicator:i5", "opacity"))).toBeLessThan(1); // invalidated: faded
    expect(Number(style("indicator:i1", "underlay-opacity"))).toBe(0);
  });

  it("labels similarity leads as potential leads on the edge", () => {
    expect(cy.getElementById("rel:rel-lead").data("label")).toBe("Potential lead 0.70");
  });
});

describe("selection", () => {
  it.each(Object.keys(LAYOUTS) as LayoutName[])("re-layout (%s) keeps the selected element", async (name) => {
    const cy = make();
    selectElement(cy, "rel:rel-lead");
    const kept = await relayout(cy, name);
    expect(kept).toBe("rel:rel-lead");
    expect(cy.elements(":selected").map((e) => e.id())).toEqual(["rel:rel-lead"]);
  });

  it("a layout that clears the selection still ends with it restored", async () => {
    const cy = make();
    selectElement(cy, "indicator:i3");
    cy.one("layoutstart", () => cy.elements().unselect());
    await relayout(cy, "grid");
    expect(cy.getElementById("indicator:i3").selected()).toBe(true);
  });

  it("pan and zoom do not change the selection", () => {
    const cy = make();
    selectElement(cy, `report:${R1}`);
    cy.zoom(2);
    cy.pan({ x: 120, y: -40 });
    cy.fit();
    expect(cy.elements(":selected").map((e) => e.id())).toEqual([`report:${R1}`]);
  });

  it("reports selections and background taps to the callback", () => {
    const cy = make();
    const onSelect = vi.fn();
    bindSelection(cy, onSelect);
    cy.getElementById("indicator:i1").select();
    cy.emit("tap");
    expect(onSelect.mock.calls).toEqual([[{ kind: "indicator", id: "i1" }], [null]]);
  });

  it("a refreshed graph (new instance) can re-select the previous item", () => {
    const cy = make();
    expect(selectElement(cy, selectionElementId({ kind: "relationship", id: "rel-exact" }))).toBe(true);
    expect(cy.$(":selected").id()).toBe("rel:rel-exact");
  });
});

describe("performance budget (headless sanity check in Node, not a browser measurement)", () => {
  function dataset(reportCount: number) {
    const reports = Array.from({ length: reportCount }, (_, n) => ({ ...reportRows[0], id: `r${n}` }));
    const indicators = reports.flatMap((r, n) =>
      Array.from({ length: 6 }, (_, k) => ({ ...indicatorRows[0], id: `i${n}-${k}`, report_id: r.id, normalized_value: `v${k}` })),
    );
    const relationships = reports.slice(1).map((_, n) => ({ ...relationshipRows[0], id: `rel${n}`, indicator_a_id: "i0-0", indicator_b_id: `i${n + 1}-0` }));
    return buildGraph({ viewerId: VIEWER, reports, evidence: [], indicators, relationships });
  }
  const build = (graph: ReturnType<typeof dataset>) => {
    const name = defaultLayout(graph.reports.length + graph.indicators.length);
    return { name, cy: cytoscape({ headless: true, styleEnabled: true, elements: toElements(graph), style: GRAPH_STYLE, layout: layoutOptions(name) }) };
  };

  it("MVP-scale graph (3 reports): initial render < 3 s, select / pan / zoom / re-layout < 500 ms", async () => {
    let started = performance.now();
    const { cy, name } = build(dataset(3));
    expect(name).toBe("cose");
    expect(performance.now() - started).toBeLessThan(3000);
    started = performance.now();
    selectElement(cy, "indicator:i1-0");
    cy.zoom(1.5);
    cy.pan({ x: 30, y: 30 });
    expect(performance.now() - started).toBeLessThan(500);
    started = performance.now();
    await relayout(cy, "cose");
    expect(performance.now() - started).toBeLessThan(500);
    expect(cy.getElementById("indicator:i1-0").selected()).toBe(true);
  });

  it("10× MVP (210 nodes) opens with the concentric layout within budget", async () => {
    const started = performance.now();
    const { cy, name } = build(dataset(30));
    expect(name).toBe("concentric");
    expect(cy.nodes()).toHaveLength(210);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
