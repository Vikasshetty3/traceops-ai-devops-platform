import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProjectAnalyzerService } from "../backend/src/services/projectAnalyzerService";

async function runProjectAnalyzerTests(): Promise<void> {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "traceops-analyzer-test-"));
  try {
    fs.mkdirSync(path.join(fixture, "k8s"), { recursive: true });
    fs.mkdirSync(path.join(fixture, "services", "catalog"), { recursive: true });
    fs.writeFileSync(path.join(fixture, "docker-compose.yml"), [
      "services:",
      "  web:",
      "    image: nginx",
      "  api:",
      "    image: node",
      "networks:",
      "  private:",
      "    driver: bridge",
      "volumes:",
      "  cache:",
    ].join("\n"));
    fs.writeFileSync(path.join(fixture, "services", "catalog", "go.mod"), "module example.com/catalog\n\ngo 1.22\n");
    fs.writeFileSync(path.join(fixture, "k8s", "catalog-deployment.yaml"), [
      "apiVersion: apps/v1",
      "kind: Deployment",
      "metadata:",
      "  name: catalog-api",
      "spec:",
      "  replicas: 2",
    ].join("\n"));
    fs.writeFileSync(path.join(fixture, "README.md"), [
      "Checkout p95 latency <= 2 seconds",
      "Payments error rate <= 0.5%",
      "Availability above 99.9%",
    ].join("\n"));

    const result = await ProjectAnalyzerService.analyzeDirectory("PROJ-ANALYZER-TEST", "Fixture", fixture);
    const serviceNames = result.services.map((service) => service.name);

    assert(serviceNames.includes("Web"));
    assert(serviceNames.includes("Api"));
    assert(serviceNames.includes("CatalogApi"));
    assert(!serviceNames.includes("Private"));
    assert(!serviceNames.includes("Cache"));
    assert(result.techStack.languages.includes("Go"));
    assert.equal(result.requirements.find((item) => item.metric === "p95_latency")?.operator, "<=");
    assert.equal(result.requirements.find((item) => item.metric === "error_rate")?.operator, "<=");
    assert.equal(result.requirements.find((item) => item.metric === "availability")?.operator, ">");
    assert.equal(result.requirements[0].service, "Unassigned");

    console.log("Project analyzer tests passed: Compose, Go, Kubernetes, operator and unassigned-service handling.");
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}

runProjectAnalyzerTests().catch((error) => {
  console.error(error);
  process.exit(1);
});
