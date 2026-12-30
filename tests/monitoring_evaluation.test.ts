import assert from "node:assert/strict";
import { SLO } from "../backend/src/models/SLO";
import { Incident } from "../backend/src/models/Incident";
import { MetricsService } from "../backend/src/services/metricsService";
import { MonitoringEvaluationService } from "../backend/src/services/monitoringEvaluationService";

async function runMonitoringEvaluationTests(): Promise<void> {
  const originalMetrics = MetricsService.getServiceMetric("Checkout");
  const originalSloFind = SLO.find;
  const originalIncidentFind = Incident.findOne;
  const originalIncidentCreate = Incident.create;
  const originalIncidentUpdate = Incident.updateOne;

  const createdIncidents: any[] = [];
  const updatedIncidents: any[] = [];
  let openCheckoutIncident: any = null;

  try {
    const ingested = MetricsService.ingestTelemetry({
      service: "Checkout",
      p95Latency: 2.8,
      cpuUsage: 92,
      memoryUsage: 60,
      errorRate: 2,
      requestRate: 450,
      deploymentChanged: false,
    });
    assert.equal(ingested.status, "DEGRADED");
    assert.equal(
      (MetricsService as any).escapePrometheusLabel('service"\\name\n'),
      'service\\"\\\\name\\n'
    );
    assert.throws(() => MetricsService.ingestTelemetry({
      service: "Invalid",
      p95Latency: 1,
      cpuUsage: 101,
      memoryUsage: 50,
      errorRate: 0,
      requestRate: 100,
    }));

    SLO.find = (async () => [
      {
        sloId: "SLO-CHECKOUT-TEST",
        projectId: "PROJ-CHECKOUT-TEST",
        requirementId: "REQ-CHECKOUT-TEST",
        service: "Checkout",
        metric: "p95_latency",
        operator: "<",
        threshold: 2,
        unit: "seconds",
        severity: "CRITICAL",
      },
      {
        sloId: "SLO-PAYMENTS-TEST",
        projectId: "PROJ-PAYMENTS-TEST",
        requirementId: "REQ-PAYMENTS-TEST",
        service: "Payments",
        metric: "p95_latency",
        operator: "<",
        threshold: 2,
        unit: "seconds",
        severity: "HIGH",
      },
    ] as any) as typeof SLO.find;

    Incident.findOne = (async (query: any) =>
      query.sloId === "SLO-CHECKOUT-TEST" ? openCheckoutIncident : null
    ) as typeof Incident.findOne;

    Incident.create = (async (data: any) => {
      createdIncidents.push(data);
      openCheckoutIncident = { _id: "mock-checkout-incident" };
      return data;
    }) as typeof Incident.create;

    Incident.updateOne = (async (...args: any[]) => {
      updatedIncidents.push(args);
      return {} as any;
    }) as typeof Incident.updateOne;

    const breached = await MonitoringEvaluationService.evaluateCurrentMetrics();
    assert.equal(breached.evaluated, 2);
    assert.equal(breached.breached, 1);
    assert.equal(breached.incidentsCreated, 1);
    assert.equal(createdIncidents[0].projectId, "PROJ-CHECKOUT-TEST");
    assert.equal(createdIncidents[0].requirementId, "REQ-CHECKOUT-TEST");
    assert.equal(createdIncidents[0].sloId, "SLO-CHECKOUT-TEST");

    MetricsService.normalize("Checkout");
    const recovered = await MonitoringEvaluationService.evaluateCurrentMetrics();
    assert.equal(recovered.breached, 0);
    assert.equal(recovered.incidentsResolved, 1);
    assert.equal(updatedIncidents.length, 1);

    console.log("Monitoring evaluation tests passed: breach creates one linked incident; recovery resolves it.");
  } finally {
    SLO.find = originalSloFind;
    Incident.findOne = originalIncidentFind;
    Incident.create = originalIncidentCreate;
    Incident.updateOne = originalIncidentUpdate;
    if (originalMetrics) MetricsService.updateServiceMetrics("Checkout", originalMetrics);
  }
}

runMonitoringEvaluationTests().catch((error) => {
  console.error(error);
  process.exit(1);
});
