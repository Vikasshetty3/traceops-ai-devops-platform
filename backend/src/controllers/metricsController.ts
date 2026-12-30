import { Request, Response } from "express";
import { timingSafeEqual } from "crypto";
import { MetricsService } from "../services/metricsService";
import { MonitoringEvaluationService } from "../services/monitoringEvaluationService";

export const getLiveMetrics = async (
  _req: Request,
  res: Response
): Promise<void> => {
  try {
    const metrics = MetricsService.getMetrics();
    res.status(200).json({
      success: true,
      count: metrics.length,
      data: metrics,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to fetch runtime metrics",
      error: error instanceof Error ? error.message : error,
    });
  }
};

export const getServiceMetrics = getLiveMetrics;

export const ingestTelemetry = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const expectedToken = process.env.METRICS_INGEST_TOKEN;
    if (process.env.NODE_ENV === "production" && !expectedToken) {
      res.status(503).json({ success: false, message: "Telemetry ingestion is disabled until METRICS_INGEST_TOKEN is configured" });
      return;
    }
    if (expectedToken) {
      const providedToken = req.header("x-metrics-token") || "";
      const expectedBuffer = Buffer.from(expectedToken);
      const providedBuffer = Buffer.from(providedToken);
      const validToken = providedBuffer.length === expectedBuffer.length &&
        timingSafeEqual(providedBuffer, expectedBuffer);
      if (!validToken) {
        res.status(401).json({ success: false, message: "Invalid telemetry ingestion token" });
        return;
      }
    }

    const metric = MetricsService.ingestTelemetry(req.body);
    const evaluation = await MonitoringEvaluationService.evaluateCurrentMetrics();
    res.status(202).json({
      success: true,
      message: `Telemetry accepted for ${metric.service}`,
      data: metric,
      evaluation,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: "Invalid telemetry payload",
      error: error instanceof Error ? error.message : error,
    });
  }
};

export const evaluateCurrentMetrics = async (
  _req: Request,
  res: Response
): Promise<void> => {
  try {
    const result = await MonitoringEvaluationService.evaluateCurrentMetrics();
    res.status(200).json({
      success: true,
      message: "Current telemetry evaluated against active SLOs",
      data: result,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to evaluate current telemetry",
      error: error instanceof Error ? error.message : error,
    });
  }
};

export const getServiceMetric = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const serviceName = String(req.params.service);
    const metric = MetricsService.getServiceMetric(serviceName);

    if (!metric) {
      res.status(404).json({
        success: false,
        message: `Service '${serviceName}' not found in telemetry stream`,
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: metric,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to fetch service metric",
      error: error instanceof Error ? error.message : error,
    });
  }
};

export const getSingleServiceMetric = getServiceMetric;

export const triggerMetricSpike = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { service } = req.body;
    const targetService = service || "Checkout";
    const updated = MetricsService.simulateSpike(targetService);
    const evaluation = await MonitoringEvaluationService.evaluateCurrentMetrics();

    res.status(200).json({
      success: true,
      message: `Simulated high load and latency spike on ${targetService} service`,
      data: updated,
      evaluation,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to trigger metric spike",
      error: error instanceof Error ? error.message : error,
    });
  }
};

export const triggerSpike = triggerMetricSpike;

export const normalizeMetric = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { service } = req.body;
    const targetService = service || "Checkout";
    const updated = MetricsService.normalize(targetService);
    const evaluation = await MonitoringEvaluationService.evaluateCurrentMetrics();

    res.status(200).json({
      success: true,
      message: `Normalized metrics for ${targetService} service`,
      data: updated,
      evaluation,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to normalize metrics",
      error: error instanceof Error ? error.message : error,
    });
  }
};

export const normalizeService = normalizeMetric;

export const getPrometheusMetrics = async (
  _req: Request,
  res: Response
): Promise<void> => {
  try {
    const prometheusText = MetricsService.toPrometheusFormat();
    res.setHeader("Content-Type", "text/plain; version=0.0.4");
    res.status(200).send(prometheusText);
  } catch (error) {
    res.status(500).send("# Failed to generate Prometheus metrics export");
  }
};
