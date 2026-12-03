"use client";

// Interactive Investigation Graph (Task 10.2). Cytoscape is created once per data set;
// selection lives in React state and is re-applied after re-layouts and data refreshes.
import cytoscape from "cytoscape";
import { useEffect, useMemo, useRef, useState } from "react";
import type { GraphData } from "@/lib/graph/buildGraph";
import {
  CATEGORY_STYLE,
  GRAPH_STYLE,
  LAYOUTS,
  bindSelection,
  defaultLayout,
  layoutOptions,
  relayout,
  selectElement,
  selectionElementId,
  toElements,
  type LayoutName,
  type Selection,
} from "@/lib/graph/cyGraph";
import { DetailPanel } from "./detail-panel";

export function InvestigationGraph({ graph }: { graph: GraphData }) {
  const container = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const selectionRef = useRef<Selection>(null);
  selectionRef.current = selection;
  const [layout, setLayout] = useState<LayoutName>(() => defaultLayout(graph.reports.length + graph.indicators.length));
  const layoutRef = useRef<LayoutName>(layout);
  const [busy, setBusy] = useState(false);
  const elements = useMemo(() => toElements(graph), [graph]);

  useEffect(() => {
    if (!container.current) return;
    const cy = cytoscape({
      container: container.current,
      elements,
      style: GRAPH_STYLE,
      layout: layoutOptions(layoutRef.current),
      minZoom: 0.2,
      maxZoom: 3,
      wheelSensitivity: 0.3,
      selectionType: "single",
      boxSelectionEnabled: false,
    });
    bindSelection(cy, setSelection);
    // A data refresh keeps the item being inspected, if it still exists.
    const previous = selectionElementId(selectionRef.current);
    if (previous && !selectElement(cy, previous)) setSelection(null);
    cyRef.current = cy;
    return () => {
      cy.destroy();
      cyRef.current = null;
    };
  }, [elements]);

  /** Keyboard / list selection of a relationship: same effect as clicking its edge. */
  function select(relationshipId: string) {
    if (cyRef.current) selectElement(cyRef.current, `rel:${relationshipId}`);
    setSelection({ kind: "relationship", id: relationshipId });
  }

  async function changeLayout(name: LayoutName) {
    setLayout(name);
    layoutRef.current = name;
    if (!cyRef.current) return;
    setBusy(true);
    await relayout(cyRef.current, name);
    setBusy(false);
  }

  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-2 text-slate-400">
            Layout
            <select
              value={layout}
              onChange={(e) => void changeLayout(e.target.value as LayoutName)}
              disabled={busy}
              className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200"
            >
              {Object.entries(LAYOUTS).map(([key, l]) => (
                <option key={key} value={key}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => cyRef.current?.fit(undefined, 24)}
            className="rounded-md border border-slate-700 px-2 py-1 text-slate-200 hover:bg-slate-800"
          >
            Fit to screen
          </button>
          <span className="text-slate-500">
            {graph.reports.length} reports · {graph.indicators.length} indicators · {graph.relationships.length} relationships
          </span>
        </div>
        {graph.truncated || graph.omittedRelationships > 0 ? (
          <p className="mt-2 text-xs text-amber-300">
            Showing a subset of the data (MVP display limits). Some relationships may not be drawn.
          </p>
        ) : null}
        <div
          ref={container}
          role="application"
          aria-label="Investigation graph: drag to pan, scroll or pinch to zoom, select a node or edge for details"
          className="mt-3 h-[60vh] min-h-[360px] w-full rounded-lg border border-slate-800 bg-slate-900/60 lg:h-[calc(100vh-14rem)]"
        />
        <Legend />
        <RelationshipList graph={graph} selectedId={selection?.kind === "relationship" ? selection.id : null} onSelect={select} />
      </div>
      <DetailPanel graph={graph} selection={selection} />
    </div>
  );
}

/**
 * Text alternative to the canvas (Task 15): the canvas is not keyboard- or screen-reader-
 * accessible, so every relationship is also listed as a button that selects its edge.
 */
function RelationshipList({ graph, selectedId, onSelect }: { graph: GraphData; selectedId: string | null; onSelect: (id: string) => void }) {
  const titles = new Map(graph.reports.map((r) => [r.id, r.title]));
  return (
    <details className="mt-3 rounded-lg border border-slate-800 bg-slate-900/40 p-3 text-xs">
      <summary className="cursor-pointer text-slate-300">Relationships list ({graph.relationships.length}) — keyboard access</summary>
      <ul className="mt-2 space-y-1">
        {graph.relationships.map((r) => {
          const kind = r.reviewStatus === "needs_review" ? "Needs review" : r.type === "similarity_lead" ? "Potential lead" : "Exact match";
          return (
            <li key={r.id}>
              <button
                type="button"
                aria-pressed={selectedId === r.id}
                onClick={() => onSelect(r.id)}
                className={`w-full rounded px-2 py-1 text-left hover:bg-slate-800 ${selectedId === r.id ? "bg-slate-800" : ""}`}
              >
                {kind} · <span className="font-mono">{r.sharedNormalizedValue}</span> · {titles.get(r.reportAId)} ↔ {titles.get(r.reportBId)}
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function Legend() {
  return (
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400" aria-label="Legend">
      <li>▭ Report</li>
      {Object.values(CATEGORY_STYLE).map((s) => (
        <li key={s.label}>
          <span style={{ color: s.color }}>●</span> {s.label} ({s.shape})
        </li>
      ))}
      <li>
        <span className="text-emerald-400">━</span> Exact match
      </li>
      <li>
        <span className="text-sky-400">╍</span> Potential lead (not confirmed)
      </li>
      <li>
        <span className="text-amber-400">┈</span> Needs review
      </li>
      <li>Dashed border: flagged</li>
      <li>
        <span className="text-rose-400">◎</span> Disputed · faded = invalidated
      </li>
      <li>
        <span className="text-emerald-400">○</span> Corroborated · white ring = human-reviewed
      </li>
    </ul>
  );
}
