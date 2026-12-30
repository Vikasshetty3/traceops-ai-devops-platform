import { Router } from "express";
import {
  getServiceMetrics,
  getSingleServiceMetric,
  triggerSpike,
  normalizeService,
  getPrometheusMetrics,
  evaluateCurrentMetrics,
  ingestTelemetry,
} from "../controllers/metricsController";

const router = Router();

router.get("/", getServiceMetrics);
router.get("/prometheus", getPrometheusMetrics);
router.post("/evaluate", evaluateCurrentMetrics);
router.post("/ingest", ingestTelemetry);
router.get("/:service", getSingleServiceMetric);
router.post("/spike", triggerSpike);
router.post("/normalize", normalizeService);

export default router;
