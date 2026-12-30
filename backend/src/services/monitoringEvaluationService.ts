import { randomUUID } from "crypto";
import { Incident } from "../models/Incident";
import { SLO } from "../models/SLO";
import { MetricsService, ServiceMetricSnapshot } from "./metricsService";
import { SLOEvaluationResult, SLOEvaluationService } from "./sloEvaluationService";

export interface MonitoringEvaluationResult {
  evaluated: number;
  skipped: number;
  breached: number;
  compliant: number;
  incidentsCreated: number;
  incidentsUpdated: number;
  incidentsResolved: number;
  evaluations: SLOEvaluationResult[];
}

const normalize = (value: string): string => value.trim().toLowerCase();

const getActualValue = (
  snapshot: ServiceMetricSnapshot,
  metric: string
): number | undefined => {
  switch (metric.trim().toLowerCase()) {
    case "p95_latency":
    case "latency":
    case "http_request_duration_seconds":
      return snapshot.p95Latency;
    case "error_rate":
    case "service_error_rate_percent":
      return snapshot.errorRate;
    case "cpu_usage":
    case "cpu_utilization":
    case "service_cpu_utilization_percent":
      return snapshot.cpuUsage;
    case "memory_usage":
    case "memory_utilization":
      return snapshot.memoryUsage;
    case "request_rate":
      return snapshot.requestRate;
    default:
      return undefined;
  }
};

export class MonitoringEvaluationService {
  /**
   * Evaluates active SLOs against the current telemetry snapshot and records
   * one open incident per breached SLO/service. Repeated evaluations update
   * the existing open incident instead of creating duplicates.
   */
  public static async evaluateCurrentMetrics(): Promise<MonitoringEvaluationResult> {
    const snapshots = MetricsService.getAllServiceMetrics();
    const snapshotByService = new Map(
      snapshots.map((snapshot) => [normalize(snapshot.service), snapshot])
    );
    const activeSLOs = await SLO.find({ status: "ACTIVE" });

    const result: MonitoringEvaluationResult = {
      evaluated: 0,
      skipped: 0,
      breached: 0,
      compliant: 0,
      incidentsCreated: 0,
      incidentsUpdated: 0,
      incidentsResolved: 0,
      evaluations: [],
    };

    for (const slo of activeSLOs) {
      const snapshot = snapshotByService.get(normalize(slo.service));
      const actualValue = snapshot
        ? getActualValue(snapshot, slo.metric)
        : undefined;

      if (actualValue === undefined || !Number.isFinite(actualValue)) {
        result.skipped++;
        continue;
      }

      const evaluation = SLOEvaluationService.evaluateSLODirect(slo, actualValue);
      result.evaluated++;
      result.evaluations.push(evaluation);

      if (evaluation.compliant) {
        result.compliant++;
        const openIncident = await Incident.findOne({
          sloId: slo.sloId,
          service: slo.service,
          status: { $in: ["OPEN", "INVESTIGATING"] },
        });
        if (openIncident) {
          const resolvedAt = new Date();
          await Incident.updateOne(
            { _id: openIncident._id },
            {
              $set: { status: "RESOLVED", resolvedAt },
              $push: { logs: `[${resolvedAt.toISOString()}] SLO returned to compliance; incident automatically resolved.` },
            }
          );
          result.incidentsResolved++;
        }
        continue;
      }

      result.breached++;
      const now = new Date();
      const message = `SLO breach for ${slo.service}: ${slo.metric} ${slo.operator} ${slo.threshold} ${slo.unit}; observed ${actualValue} ${slo.unit}.`;
      const incidentFields = {
        projectId: slo.projectId,
        requirementId: slo.requirementId,
        sloId: slo.sloId,
        service: slo.service,
        metric: slo.metric,
        actualValue,
        threshold: slo.threshold,
        severity: slo.severity,
        message,
        logs: [
          `[${now.toISOString()}] Automated SLO evaluation detected a breach.`,
          `[${now.toISOString()}] Observed ${slo.metric}=${actualValue}; target ${slo.operator} ${slo.threshold} ${slo.unit}.`,
        ],
        metrics: {
          cpuUsage: snapshot!.cpuUsage,
          memoryUsage: snapshot!.memoryUsage,
          errorRate: snapshot!.errorRate,
          latency: snapshot!.p95Latency,
          deploymentChanged: snapshot!.deploymentChanged,
        },
      };

      const existingIncident = await Incident.findOne({
        sloId: slo.sloId,
        service: slo.service,
        status: { $in: ["OPEN", "INVESTIGATING"] },
      });

      if (existingIncident) {
        const { logs: evaluationLogs, ...fieldsToUpdate } = incidentFields;
        await Incident.updateOne(
          { _id: existingIncident._id },
          {
            $set: fieldsToUpdate,
            $push: { logs: { $each: evaluationLogs } },
          }
        );
        result.incidentsUpdated++;
      } else {
        await Incident.create({
          incidentId: `INC-${randomUUID()}`,
          ...incidentFields,
          status: "OPEN",
        });
        result.incidentsCreated++;
      }
    }

    return result;
  }
}
