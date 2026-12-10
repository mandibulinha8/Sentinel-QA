import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Background,
  Controls,
  ReactFlow,
  type Edge,
  type Node,
  type NodeMouseHandler,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { api, type KbNode } from "../api";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "../components/States";

/**
 * Knowledge Graph section (ADR-0005, instructions §4): the real persisted
 * graph rendered with React Flow over the actual API data. Nodes are colored
 * by kind; clicking one shows its provenance/metadata/neighborhood.
 */

const KIND_COLORS: Record<string, string> = {
  application: "#6366f1",
  module: "#8b5cf6",
  page: "#0ea5e9",
  state: "#14b8a6",
  component: "#84cc16",
  element: "#a3e635",
  form: "#f59e0b",
  action: "#fb923c",
  endpoint: "#f43f5e",
  role: "#a855f7",
  precondition: "#c084fc",
  rule: "#e879f9",
  requirement: "#f0abfc",
  test_case: "#22d3ee",
  test: "#2dd4bf",
  bug: "#ef4444",
  evidence: "#94a3b8",
  change: "#64748b",
};

const COLUMN_BY_KIND: Record<string, number> = {
  application: 0,
  module: 1,
  page: 2,
  state: 3,
  component: 3,
  form: 4,
  action: 4,
  element: 5,
  endpoint: 5,
  role: 1,
  precondition: 2,
  rule: 2,
  requirement: 2,
  test_case: 5,
  test: 6,
  bug: 6,
  evidence: 6,
  change: 6,
};

const COLUMN_WIDTH = 300;
const ROW_HEIGHT = 96;

interface GraphLayout {
  nodes: Node[];
  edges: Edge[];
}

function layoutGraph(nodes: KbNode[], edges: Array<{ id: string; fromId: string; toId: string; kind: string }>): GraphLayout {
  const byColumn = new Map<number, KbNode[]>();
  for (const node of nodes) {
    const column = COLUMN_BY_KIND[node.kind] ?? 3;
    const list = byColumn.get(column) ?? [];
    list.push(node);
    byColumn.set(column, list);
  }
  const positioned: Node[] = [];
  for (const [column, columnNodes] of byColumn) {
    columnNodes.sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id));
    columnNodes.forEach((node, index) => {
      positioned.push({
        id: node.id,
        position: { x: column * COLUMN_WIDTH, y: index * ROW_HEIGHT },
        data: { label: `${node.name ?? node.kind}\n(${node.kind})` },
        style: {
          background: KIND_COLORS[node.kind] ?? "#334155",
          color: "#fff",
          border: node.stale ? "2px dashed #facc15" : "1px solid rgba(255,255,255,0.25)",
          borderRadius: 8,
          fontSize: 12,
          width: 220,
          opacity: node.stale ? 0.65 : 1,
        },
      });
    });
  }
  const flowEdges: Edge[] = edges.map((edge) => ({
    id: edge.id,
    source: edge.fromId,
    target: edge.toId,
    label: edge.kind,
    type: "smoothstep",
    style: { stroke: edge.kind === "transitions_to" ? "#14b8a6" : "#475569", strokeWidth: edge.kind === "transitions_to" ? 2 : 1 },
    labelStyle: { fontSize: 9, fill: "#94a3b8" },
  }));
  return { nodes: positioned, edges: flowEdges };
}

export function KnowledgeGraphPage() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects.list() });
  const [projectId, setProjectId] = useState("");
  const [includeStale, setIncludeStale] = useState(false);
  const [selected, setSelected] = useState<KbNode | null>(null);

  const selectedProjectId = projectId === "" ? (projects.data?.items[0]?.id ?? "") : projectId;

  const graph = useQuery({
    queryKey: ["kb-graph", selectedProjectId, includeStale],
    queryFn: () => api.kb.graph(selectedProjectId, { includeStale, limit: 500 }),
    enabled: selectedProjectId !== "",
    // Exploration jobs mutate the graph; SSE job-events invalidate ["jobs"],
    // so poll gently while a graph is open.
    refetchInterval: 15_000,
  });

  const summary = useQuery({
    queryKey: ["kb-summary", selectedProjectId],
    queryFn: () => api.kb.summary(selectedProjectId),
    enabled: selectedProjectId !== "",
    refetchInterval: 15_000,
  });

  const detail = useQuery({
    queryKey: ["kb-node", selected?.id ?? ""],
    queryFn: () => api.kb.node(selected!.id),
    enabled: selected !== null,
  });

  const layout = useMemo<GraphLayout>(
    () => (graph.isSuccess ? layoutGraph(graph.data.items, graph.data.edges) : { nodes: [], edges: [] }),
    [graph.isSuccess, graph.data],
  );

  const onNodeClick = useCallback<NodeMouseHandler>((_event, node) => {
    if (graph.isSuccess) {
      const kbNode = graph.data.items.find((item) => item.id === node.id);
      setSelected(kbNode ?? null);
    }
  }, [graph]);

  return (
    <>
      <PageHeader
        title="Knowledge Graph"
        subtitle="Persisted application knowledge: pages, states, forms, actions, endpoints — with provenance"
      />

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="form-row">
          <div>
            <label htmlFor="graph-project">Project</label>
            <select
              id="graph-project"
              data-testid="graph-project-select"
              value={selectedProjectId}
              onChange={(event) => setProjectId(event.target.value)}
            >
              {(projects.data?.items ?? []).map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </div>
          <div style={{ alignSelf: "flex-end" }}>
            <label>
              <input
                type="checkbox"
                data-testid="graph-include-stale"
                checked={includeStale}
                onChange={(event) => setIncludeStale(event.target.checked)}
              />{" "}
              include stale
            </label>
          </div>
        </div>
        {summary.isSuccess && (
          <p className="muted" data-testid="graph-summary">
            {summary.data.totalNodes} nodes · {summary.data.staleNodes} stale ·{" "}
            {summary.data.byKind.map((entry) => `${entry.kind}: ${entry.count}`).join(", ")}
          </p>
        )}
      </div>

      <div className="card" style={{ padding: 0, height: 560, position: "relative" }}>
        {graph.isPending && selectedProjectId !== "" && <LoadingState />}
        {graph.isError && <ErrorState error={graph.error} />}
        {graph.isSuccess && graph.data.items.length === 0 && (
          <div style={{ padding: 24 }}>
            <EmptyState>
              Empty graph. Launch an exploration (Explorer section) to populate the knowledge base.
            </EmptyState>
          </div>
        )}
        {graph.isSuccess && graph.data.items.length > 0 && (
          <ReactFlow
            nodes={layout.nodes}
            edges={layout.edges}
            onNodeClick={onNodeClick}
            fitView
            proOptions={{ hideAttribution: true }}
            data-testid="graph-canvas"
          >
            <Background />
            <Controls />
          </ReactFlow>
        )}
      </div>

      {selected !== null && (
        <div className="card" data-testid="graph-node-detail" style={{ marginTop: 16 }}>
          <h2 style={{ marginTop: 0 }}>
            {selected.name ?? selected.id} <span className="muted">({selected.kind})</span>
          </h2>
          <dl className="detail-grid">
            <dt>Provenance</dt>
            <dd>
              <span className={`badge badge-${selected.provenance}`}>{selected.provenance}</span>
            </dd>
            <dt>Stale</dt>
            <dd>{selected.stale ? "yes (superseded)" : "no"}</dd>
            <dt>Fingerprint</dt>
            <dd>{selected.fingerprint === null ? "—" : <code>{selected.fingerprint.slice(0, 16)}…</code>}</dd>
            <dt>URL pattern</dt>
            <dd>{selected.urlPattern ?? "—"}</dd>
            <dt>Verified at</dt>
            <dd>{selected.verifiedAt ?? "—"}</dd>
            {selected.metadata !== null && (
              <>
                <dt>Metadata</dt>
                <dd>
                  <code className="metadata-code">{JSON.stringify(selected.metadata, null, 2)}</code>
                </dd>
              </>
            )}
          </dl>
          {detail.isPending && <LoadingState label="Loading neighborhood…" />}
          {detail.isSuccess && detail.data.edges.length > 0 && (
            <p className="muted">
              {detail.data.edges.length} relation(s) · {detail.data.neighbors.length} neighbor node(s)
            </p>
          )}
        </div>
      )}
    </>
  );
}
