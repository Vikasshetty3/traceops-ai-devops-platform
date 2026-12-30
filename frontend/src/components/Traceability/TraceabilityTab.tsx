import React, { useEffect, useMemo, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  MarkerType,
  type Node,
  type Edge,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import type { TraceGraphNode, Requirement } from "../../types";
import { StatusBadge } from "../common/StatusBadge";
import { SectionHeader, EmptyState } from "../common/FeedbackStates";

type TraceFlowData = {
  title: string;
  subtitle: string;
  status: string;
  tone: string;
};

type TraceFlowNode = Node<TraceFlowData>;

const TraceCard: React.FC<NodeProps<TraceFlowNode>> = ({ data }) => (
  <div
    style={{
      width: 230,
      minHeight: 92,
      padding: 14,
      borderRadius: 10,
      background: "#0f172a",
      border: `1px solid ${data.tone}`,
      boxShadow: "0 5px 18px rgba(0,0,0,0.25)",
      color: "#f8fafc",
    }}
  >
    <Handle type="target" position={Position.Left} style={{ background: data.tone }} />
    <div style={{ fontSize: 10, fontWeight: 800, color: data.tone, marginBottom: 7 }}>
      {data.title}
    </div>
    <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6, overflowWrap: "anywhere" }}>
      {data.subtitle}
    </div>
    <div
      style={{
        display: "inline-block",
        fontSize: 10,
        fontWeight: 700,
        color: data.tone,
        background: `${data.tone}18`,
        border: `1px solid ${data.tone}55`,
        borderRadius: 5,
        padding: "3px 7px",
      }}
    >
      {data.status}
    </div>
    <Handle type="source" position={Position.Right} style={{ background: data.tone }} />
  </div>
);

const nodeTypes = { traceCard: TraceCard };

interface TraceabilityTabProps {
  graph: TraceGraphNode[];
  requirements: Requirement[];
  selectedReqId?: string;
  onSelectRequirement: (reqId: string) => void;
}

export const TraceabilityTab: React.FC<TraceabilityTabProps> = ({
  graph,
  requirements,
  selectedReqId,
  onSelectRequirement,
}) => {
  const [activeReqId, setActiveReqId] = useState(
    selectedReqId || graph[0]?.requirement?.requirementId || requirements[0]?.requirementId || ""
  );

  useEffect(() => {
    if (selectedReqId) setActiveReqId(selectedReqId);
  }, [selectedReqId]);

  const activeNode =
    graph.find((item) => item.requirement?.requirementId === activeReqId) || graph[0];

  const { nodes, edges } = useMemo(() => {
    if (!activeNode) {
      return { nodes: [] as TraceFlowNode[], edges: [] as Edge[] };
    }

    type Item = {
      id: string;
      title: string;
      subtitle: string;
      status: string;
      tone: string;
      parentId?: string;
      requirementId?: string;
      sloId?: string;
      incidentId?: string;
      rcaId?: string;
      experimentId?: string;
    };

    const requirementItems: Item[] = activeNode.requirement
      ? [{
          id: activeNode.requirement.requirementId,
          title: "REQUIREMENT",
          subtitle: activeNode.requirement.requirementId + " · " + activeNode.requirement.title,
          status: activeNode.requirement.status || "ACTIVE",
          tone: "#38bdf8",
        }]
      : [];

    const sloItems: Item[] = (activeNode.slos || []).map((item) => ({
      id: item.sloId,
      title: "SLO TARGET",
      subtitle: `${item.sloId} · ${item.metric} ${item.operator} ${item.threshold} ${item.unit || ""}`,
      status: item.status,
      tone: "#f59e0b",
      requirementId: item.requirementId,
      sloId: item.sloId,
    }));

    const sortedIncidents = [...(activeNode.incidents || [])].sort(
      (a, b) =>
        new Date(b.createdAt || 0).getTime() -
        new Date(a.createdAt || 0).getTime()
    );

    const latestIncidentWithRca = sortedIncidents.find((incident) =>
      (activeNode.rcas || []).some(
        (rca) => rca.incidentId === incident.incidentId
      )
    );

    const graphIncidents = latestIncidentWithRca
      ? [latestIncidentWithRca]
      : sortedIncidents.slice(0, 1);

    const incidentItems: Item[] = graphIncidents.map((item) => ({
      id: item.incidentId,
      title: "INCIDENT",
      subtitle: `${item.incidentId} · ${item.service} · ${item.actualValue} vs ${item.threshold}`,
      status: item.status,
      tone: "#f87171",
      requirementId: item.requirementId,
      sloId: item.sloId,
      incidentId: item.incidentId,
    }));

    const graphRcas = (activeNode.rcas || []).filter((rca) =>
      graphIncidents.some(
        (incident) => incident.incidentId === rca.incidentId
      )
    );

    const rcaItems: Item[] = graphRcas.map((item) => ({
      id: item.rcaId,
      title: "ROOT CAUSE ANALYSIS",
      subtitle: `${item.rcaId} · ${item.rootCause}`,
      status: item.status,
      tone: "#c084fc",
      requirementId: item.requirementId,
      incidentId: item.incidentId,
      rcaId: item.rcaId,
    }));

    const experimentItems: Item[] = (activeNode.experiments || []).filter((item) => graphRcas.some((rca) => rca.rcaId === item.rcaId)).map((item) => ({
      id: item.experimentId,
      title: "EXPERIMENT SANDBOX",
      subtitle: `${item.experimentId} · ${item.hypothesis} · ${item.improvementPct}% improvement`,
      status: `${item.result} · ${item.status}`,
      tone: "#22d3ee",
      requirementId: item.requirementId,
      rcaId: item.rcaId,
      experimentId: item.experimentId,
    }));

    const actionItems: Item[] = (activeNode.devopsActions || []).filter((item) => (item.experimentId && experimentItems.some((experiment) => experiment.experimentId === item.experimentId)) || (item.rcaId && graphRcas.some((rca) => rca.rcaId === item.rcaId))).map((item) => ({
      id: item.actionId,
      title: "DEVOPS ACTION",
      subtitle: `${item.actionType} · ${item.actionId} · ${item.description}`,
      status: item.status,
      tone: "#34d399",
      requirementId: item.requirementId,
      rcaId: item.rcaId,
      experimentId: item.experimentId,
    }));

    const stages = [
      requirementItems,
      sloItems,
      incidentItems,
      rcaItems,
      experimentItems,
      actionItems,
    ];

    const colors = ["#38bdf8", "#f59e0b", "#f87171", "#c084fc", "#22d3ee", "#34d399"];

    const allNodes: TraceFlowNode[] = [];
    stages.forEach((stage, stageIndex) => {
      stage.forEach((item, itemIndex) => {
        allNodes.push({
          id: item.id,
          type: "traceCard",
          position: {
            x: stageIndex * 310,
            y: (itemIndex - (stage.length - 1) / 2) * 150 + 250,
          },
          data: {
            title: item.title,
            subtitle: item.subtitle,
            status: item.status,
            tone: colors[stageIndex],
          },
        });
      });
    });

    const allEdges: Edge[] = [];
    const connect = (
      sources: Item[],
      targets: Item[],
      matches: (source: Item, target: Item) => boolean
    ) => {
      targets.forEach((target) => {
        sources
          .filter((source) => matches(source, target))
          .forEach((source) => {
            allEdges.push({
              id: `${source.id}-${target.id}`,
              source: source.id,
              target: target.id,
              type: "smoothstep",
              animated: true,
              style: { stroke: "#64748b", strokeWidth: 2 },
              markerEnd: { type: MarkerType.ArrowClosed, color: "#94a3b8" },
            });
          });
      });
    };

    connect(requirementItems, sloItems, () => true);

    if (sloItems.length) {
      connect(
        sloItems,
        incidentItems,
        (source, target) =>
          target.sloId
            ? source.sloId === target.sloId
            : !!target.requirementId &&
              source.requirementId === target.requirementId
      );
    } else {
      connect(
        requirementItems,
        incidentItems,
        (source, target) =>
          !!target.requirementId &&
          source.id === target.requirementId
      );
    }

    connect(
      incidentItems,
      rcaItems,
      (source, target) =>
        !!target.incidentId && source.incidentId === target.incidentId
    );

    connect(
      rcaItems,
      experimentItems,
      (source, target) =>
        !!target.rcaId && source.rcaId === target.rcaId
    );

    connect(
      experimentItems,
      actionItems,
      (source, target) =>
        target.experimentId
          ? source.experimentId === target.experimentId
          : !!target.rcaId && source.rcaId === target.rcaId
    );

    return { nodes: allNodes, edges: allEdges };
  }, [activeNode]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <SectionHeader
        title="End-to-End Requirement Traceability Graph"
        subtitle="Interactive relationship graph linking requirements, SLOs, incidents, RCA, experiments and DevOps actions."
        action={
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 13, color: "#94a3b8" }}>Filter Requirement:</span>
            <select
              value={activeReqId}
              onChange={(event) => {
                setActiveReqId(event.target.value);
                onSelectRequirement(event.target.value);
              }}
              style={{
                padding: "6px 12px",
                backgroundColor: "#0f172a",
                border: "1px solid rgba(148,163,184,0.3)",
                borderRadius: 6,
                color: "#f8fafc",
                fontSize: 13,
              }}
            >
              {requirements.map((item) => (
                <option key={item.requirementId} value={item.requirementId}>
                  {item.requirementId} - {item.title}
                </option>
              ))}
            </select>
          </div>
        }
      />

      {!activeNode ? (
        <EmptyState
          title="No Traceability Records Found"
          description="Create requirements and trigger SLO evaluation to generate traceability records."
        />
      ) : (
        <>
          <div
            style={{
              height: 620,
              borderRadius: 10,
              overflow: "hidden",
              border: "1px solid rgba(148,163,184,0.2)",
              background: "#080f1e",
            }}
          >
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              fitView
              fitViewOptions={{ padding: 0.2 }}
              minZoom={0.2}
              maxZoom={1.5}
              nodesConnectable={false}
              elementsSelectable
              proOptions={{ hideAttribution: true }}
            >
              <Background color="#334155" gap={22} />
              <Controls />
              <MiniMap
                nodeColor="#64748b"
                maskColor="rgba(2,6,23,0.65)"
                style={{ background: "#0f172a" }}
              />
            </ReactFlow>
          </div>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 16,
              fontSize: 12,
              color: "#94a3b8",
            }}
          >
            {[
              ["#38bdf8", "Requirement"],
              ["#f59e0b", "SLO"],
              ["#f87171", "Incident"],
              ["#c084fc", "RCA"],
              ["#22d3ee", "Experiment"],
              ["#34d399", "DevOps Action"],
            ].map(([color, label]) => (
              <span key={label} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ width: 9, height: 9, borderRadius: 3, background: color }} />
                {label}
              </span>
            ))}
          </div>

          <div
            style={{
              borderRadius: 8,
              background: "rgba(15,23,42,0.65)",
              border: "1px solid rgba(148,163,184,0.2)",
              padding: 20,
            }}
          >
            <h3 style={{ margin: "0 0 16px", fontSize: 16, color: "#f8fafc" }}>
              Linked Stage Inventory for {activeNode.requirement?.requirementId}
            </h3>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 16,
                fontSize: 13,
              }}
            >
              <div>
                <div style={{ fontWeight: 600, color: "#f87171", marginBottom: 8 }}>
                  Associated Incidents
                </div>
                {(activeNode.incidents || []).length ? activeNode.incidents.map((item) => (
                  <div key={item.incidentId} style={{ padding: 9, background: "#0f172a", borderRadius: 5, marginBottom: 6 }}>
                    <strong>{item.incidentId}</strong>
                    <div>{item.message}</div>
                    <StatusBadge status={item.status} size="sm" />
                  </div>
                )) : <div style={{ color: "#64748b" }}>No incidents registered</div>}
              </div>

              <div>
                <div style={{ fontWeight: 600, color: "#34d399", marginBottom: 8 }}>
                  DevOps Remediations
                </div>
                {(activeNode.devopsActions || []).length ? activeNode.devopsActions.map((item) => (
                  <div key={item.actionId} style={{ padding: 9, background: "#0f172a", borderRadius: 5, marginBottom: 6 }}>
                    <strong>{item.actionId}</strong>
                    <div>{item.description}</div>
                    <StatusBadge status={item.status} size="sm" />
                  </div>
                )) : <div style={{ color: "#64748b" }}>No actions registered</div>}
              </div>

              <div>
                <div style={{ fontWeight: 600, color: "#22d3ee", marginBottom: 8 }}>
                  Experiment Sandbox
                </div>
                {(activeNode.experiments || []).length ? activeNode.experiments.map((item) => (
                  <div key={item.experimentId} style={{ padding: 9, background: "#0f172a", borderRadius: 5, marginBottom: 6 }}>
                    <strong>{item.experimentId}</strong>
                    <div>{item.hypothesis}</div>
                    <div style={{ color: "#22d3ee" }}>
                      {item.result} · {item.improvementPct}% improvement
                    </div>
                    <StatusBadge status={item.status} size="sm" />
                  </div>
                )) : <div style={{ color: "#64748b" }}>No experiments registered</div>}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};




