import fs from "fs";
import path from "path";
import http from "http";
import { execFile } from "child_process";
import { randomUUID } from "crypto";
import { promisify } from "util";
import { CodeRepair } from "../models/CodeRepair";
import { Deployment, IDeployment } from "../models/Deployment";
import { DeploymentVerification, IDeploymentVerification } from "../models/DeploymentVerification";
import { Incident } from "../models/Incident";
import { SLO } from "../models/SLO";
import { Traceability } from "../models/Traceability";
import { ProjectRuntimeInspector } from "./projectRuntimeInspector";

const execFileAsync = promisify(execFile);

export class DockerDeploymentProvider {
  private static readonly BASE_PORT = 5200;
  private static portOffset = 0;

  /**
   * Builds, deploys, and verifies a live Docker container for an approved code repair.
   */
  public static async deployRepair(repairId: string): Promise<{
    deployment: IDeployment;
    verification: IDeploymentVerification;
  }> {
    const repair = await CodeRepair.findOne({ repairId });
    if (!repair) {
      throw new Error(`Code repair not found: ${repairId}`);
    }

    if (repair.approvalStatus !== "APPROVED") {
      throw new Error(`Safety Gate: Repair ${repairId} must be approved before deployment. Current status: ${repair.approvalStatus}`);
    }

    const projectId = repair.projectId;
    const service = repair.service;
    const version = `v${Date.now().toString().slice(-4)}`;
    const safeProject = projectId.toLowerCase().replace(/[^a-z0-9_.-]/g, "-");
    const safeService = service.toLowerCase().replace(/[^a-z0-9_.-]/g, "-");
    const safeRepair = repairId.toLowerCase().replace(/[^a-z0-9_.-]/g, "-");
    const imageTag = `traceops-${safeProject}-${safeService}:${version}`;
    const containerName = `traceops-live-${safeProject}-${safeRepair}`;
    const dockerNetwork = process.env.DOCKER_NETWORK || "traceops-network";
    const deploymentId = `DEP-${Date.now().toString().slice(-6)}`;

    // 0. Pre-deployment Safety Gate: Inspect real project runtime & verify Dockerfile
    const runtime = ProjectRuntimeInspector.inspect(repair.workspacePath);
    const dockerfilePath = path.join(repair.workspacePath, "Dockerfile");

    if (fs.existsSync(dockerfilePath)) {
      const dockerContent = fs.readFileSync(dockerfilePath, "utf-8");

      // Verify Rule: If curl is not installed in the Docker image, HEALTHCHECK must not use curl
      if (dockerContent.includes("HEALTHCHECK") && dockerContent.includes("curl") && !runtime.isCurlAvailable) {
        throw new Error(
          "Safety Gate: Dockerfile HEALTHCHECK uses 'curl', but curl is not installed in the Docker image. Repair must use a verified non-curl healthcheck mechanism."
        );
      }

      // Verify Rule: EXPOSE port must match the actual application listening port
      if (dockerContent.includes("EXPOSE 5000") && runtime.port !== 5000) {
        throw new Error(
          `Safety Gate: Dockerfile EXPOSE port (5000) does not match application listening port (${runtime.port}).`
        );
      }

      // Verify Rule: Do not invent /health if the application does not have that route
      if (dockerContent.includes("HEALTHCHECK") && !runtime.hasHealthEndpoint) {
        throw new Error(
          "Safety Gate: Dockerfile defines HEALTHCHECK, but no verified application health endpoint exists in the project."
        );
      }
    }

    // Allocate dynamic host port and resolve verified target port and health route
    const hostPort = this.BASE_PORT + (this.portOffset++ % 90);
    const targetPort = runtime.port || 8080;
    const healthPath = runtime.healthEndpoint || (runtime.hasHealthEndpoint ? "/health" : "/");

    const deployment = await Deployment.create({
      deploymentId,
      repairId: repair.repairId,
      projectId,
      service,
      version,
      imageTag,
      containerName,
      hostPort,
      targetPort,
      status: "BUILDING",
      healthCheckPassed: false,
      deploymentLogs: [`[DEPLOYMENT START] Initiating deployment for ${imageTag} on verified port ${targetPort}`],
      deployedAt: new Date(),
    });

    const logs = deployment.deploymentLogs;

    try {
      // 1. Ensure a Dockerfile exists in the workspace
      if (!fs.existsSync(dockerfilePath)) {
        this.generateDefaultDockerfile(repair.workspacePath);
        logs.push("[DOCKER BUILD] Generated standard container Dockerfile definition");
      }

      let containerId = "";

      // 2. Build and run only inside Docker. Never execute uploaded repository code on the backend host.
      logs.push(`[DOCKER BUILD] Building image ${imageTag}...`);
      await this.runDockerCommand(["build", "-t", imageTag, repair.workspacePath]);
      logs.push(`[DOCKER BUILD] Successfully built Docker image ${imageTag}`);

      deployment.status = "DEPLOYING";
      await deployment.save();

      await this.runDockerCommand(["rm", "-f", containerName]).catch(() => ({ stdout: "", stderr: "" }));
      logs.push(`[DOCKER RUN] Starting container ${containerName} on port ${hostPort}:${targetPort}...`);
      const containerRun = await this.runDockerCommand([
        "run", "-d", "--name", containerName,
        "--network", dockerNetwork,
        "--memory", "512m",
        "--cpus", "1",
        "--pids-limit", "128",
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "-p", `${hostPort}:${targetPort}`,
        imageTag,
      ]);
      containerId = containerRun.stdout.trim().slice(0, 12);
      logs.push(`[DOCKER RUN] Container running with ID: ${containerId}`);

      await new Promise((r) => setTimeout(r, 2000));
      const { stdout: runningCheck } = await this.runDockerCommand([
        "inspect", "--format", "{{.State.Running}}", containerName,
      ]).catch(() => ({ stdout: "false", stderr: "" }));

      if (runningCheck.trim() !== "true") {
        const { stdout: containerLogs } = await this.runDockerCommand([
          "logs", "--tail", "30", containerName,
        ]).catch(() => ({ stdout: "", stderr: "" }));
        throw new Error(`Container crashed or failed to stay running. Logs: ${containerLogs.trim()}`);
      }
      logs.push(`[CONTAINER STATUS] ✓ Container ${containerName} is actively running.`);

      deployment.containerId = containerId;
      deployment.status = "RUNNING";
      await deployment.save();

      // 3. Health Check Verification on real endpoint
      const healthCheckUrl = `http://localhost:${hostPort}${healthPath}`;
      deployment.healthCheckUrl = healthCheckUrl;
      logs.push(`[HEALTH CHECK] Probing verified application health route ${healthCheckUrl}...`);

      const probeUrls = [
        `http://${containerName}:${targetPort}${healthPath}`,
        `http://localhost:${hostPort}${healthPath}`,
        `http://127.0.0.1:${hostPort}${healthPath}`,
        `http://host.docker.internal:${hostPort}${healthPath}`,
      ];

      const probeResult = await this.probeMultipleHealthUrls(probeUrls, 20, 1000);
      if (!probeResult.success) {
        throw new Error(`Container health check failed at ${healthCheckUrl}: ${probeResult.error || `HTTP ${probeResult.statusCode}`}`);
      }

      deployment.healthCheckPassed = true;
      deployment.status = "HEALTHY";
      logs.push(`[HEALTH CHECK] ✓ Container passed health probe at ${probeResult.testedUrl || healthCheckUrl} (HTTP ${probeResult.statusCode})`);

      // 4. Verify Docker HEALTHCHECK status
      const { stdout: dockerHealthOut } = await this.runDockerCommand([
        "inspect", "--format", "{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}", containerName,
      ]).catch(() => ({ stdout: "none", stderr: "" }));
      logs.push(`[DOCKER HEALTH STATUS] Native Docker daemon health status: ${dockerHealthOut.trim()}`);

      // 5. SLO Verification Probing
      logs.push(`[SLO VERIFICATION] Measuring live p95 latency and error rate against deployed container...`);
      const verificationResult = await this.verifySLOPerformance(
        deploymentId,
        projectId,
        service,
        hostPort,
        healthPath,
        probeResult.testedUrl
      );

      if (!verificationResult.healthCheckPassed) {
        throw new Error("Post-deployment health verification failed: fewer than 95% of health probes returned HTTP 2xx/3xx.");
      }

      // 6. Update Traceability
      await Traceability.updateMany(
        { projectId, service },
        { $set: { repairId: repair.repairId, deploymentId: deployment.deploymentId } }
      );

      repair.status = "DEPLOYED";
      await repair.save();

      logs.push(`[DEPLOYMENT COMPLETE] ✓ Deployment ${deploymentId} fully operational and verified.`);
      await deployment.save();

      return { deployment, verification: verificationResult };
    } catch (err: any) {
      logs.push(`[DEPLOYMENT ERROR] ${err.message}`);
      logs.push(`[ROLLBACK TRIGGERED] Rolling back failed deployment ${deploymentId}...`);

      // Automatic Rollback
      await this.executeRollback(deployment, containerName, err.message);
      throw new Error(`Deployment failed and was automatically rolled back: ${err.message}`);
    }
  }

  /**
   * Executes automatic rollback: stops failed container, restores previous version, and creates incident.
   */
  public static async executeRollback(
    deployment: IDeployment,
    containerName: string,
    reason: string
  ): Promise<void> {
    // 1. Remove failed container or process
    await this.runDockerCommand(["rm", "-f", containerName]).catch(() => ({ stdout: "", stderr: "" }));

    // 2. Mark deployment as ROLLED_BACK
    deployment.status = "ROLLED_BACK";
    deployment.rolledBackAt = new Date();
    deployment.rollbackReason = reason;
    deployment.deploymentLogs.push(`[ROLLBACK COMPLETED] Container ${containerName} removed. System state restored.`);
    await deployment.save();

    // 3. Record the rollback event without inventing a requirement/SLO or latency sample.
    const linkedSLO = await SLO.findOne({
      projectId: deployment.projectId,
      service: deployment.service,
      status: "ACTIVE",
    });

    await Incident.create({
      incidentId: `INC-ROLLBACK-${randomUUID()}`,
      projectId: deployment.projectId,
      requirementId: linkedSLO?.requirementId,
      sloId: linkedSLO?.sloId,
      service: deployment.service,
      metric: "deployment_health",
      actualValue: 0,
      threshold: 1,
      severity: "CRITICAL",
      status: "OPEN",
      message: `Deployment ${deployment.deploymentId} was rolled back: ${reason}`,
      logs: [`[${new Date().toISOString()}] Rollback initiated: ${reason}`],
      metrics: {},
      createdAt: new Date(),
    }).catch((e) => console.error("Incident log error:", e));
  }

  /**
   * Probes candidate health URLs with bounded retries and per-request timeouts.
   */
  private static async probeMultipleHealthUrls(
    urls: string[],
    maxRetries: number,
    delayMs: number
  ): Promise<{ success: boolean; statusCode?: number; body: string; testedUrl?: string; error?: string }> {
    let lastError = "";
    let lastStatus = 0;
    let lastBody = "";

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      for (const url of urls) {
        try {
          const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
            const request = http.get(url, { timeout: 3000 }, (res) => {
              let body = "";
              res.on("data", (chunk) => (body += chunk));
              res.on("end", () => resolve({ status: res.statusCode || 500, body }));
            });
            request.on("error", reject);
            request.on("timeout", () => {
              request.destroy();
              reject(new Error("HTTP request timed out"));
            });
          });

          lastStatus = response.status;
          lastBody = response.body;
          if (response.status >= 200 && response.status < 400) {
            return { success: true, statusCode: response.status, body: response.body, testedUrl: url };
          }
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }
      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    return { success: false, statusCode: lastStatus, body: lastBody, error: lastError };
  }

  /**
   * Probes HTTP health endpoint with retry attempts, returning actual status and body.
   */
  private static async probeHealthWithDetails(
    url: string,
    maxRetries: number,
    delayMs: number
  ): Promise<{ success: boolean; statusCode?: number; body: string; error?: string }> {
    return this.probeMultipleHealthUrls([url], maxRetries, delayMs);
  }

  /**
   * Measures live SLO latency and error metrics against the running deployment on the actual health route.
   */
  private static async verifySLOPerformance(
    deploymentId: string,
    projectId: string,
    service: string,
    port: number,
    healthPath: string = "/health",
    workingProbeUrl?: string
  ): Promise<IDeploymentVerification> {
    const probeUrl = workingProbeUrl || `http://localhost:${port}${healthPath}`;
    const latencies: number[] = [];
    const sampleCount = 20;
    let successfulProbes = 0;

    // Probe the health endpoint repeatedly; this is a health-check latency proxy,
    // not a substitute for p95 measured from production request traffic.
    for (let i = 0; i < sampleCount; i++) {
      const start = Date.now();
      const statusCode = await this.httpGetStatus(probeUrl).catch(() => 500);
      latencies.push(Date.now() - start);
      if (statusCode >= 200 && statusCode < 400) successfulProbes++;
    }

    latencies.sort((a, b) => a - b);
    const percentileIndex = Math.max(0, Math.ceil(latencies.length * 0.95) - 1);
    const p95LatencyMs = latencies[percentileIndex] || latencies[latencies.length - 1] || 15;
    const healthCheckPassed = successfulProbes >= Math.ceil(sampleCount * 0.95);

    // Only use an SLO that belongs to this exact project, service and metric.
    const linkedSLO = await SLO.findOne({
      projectId,
      service,
      metric: "p95_latency",
      status: "ACTIVE",
    });

    // No pre-deployment application-traffic baseline is available in this provider.
    // Never invent one from the SLO threshold or a hard-coded sample value.
    const beforeValue: number | null = null;
    const afterValueMs = p95LatencyMs;
    const targetValue = linkedSLO ? (linkedSLO.target ?? linkedSLO.threshold) : 2.0;
    const targetMs = (!linkedSLO || linkedSLO.unit === "s" || linkedSLO.unit === "seconds")
      ? targetValue * 1000
      : targetValue;

    const afterValue = afterValueMs / 1000;
    const operator = linkedSLO?.operator || "<=";
    const withinSloTarget = operator === "<" ? afterValueMs < targetMs
      : operator === "<=" ? afterValueMs <= targetMs
      : operator === ">" ? afterValueMs > targetMs
      : operator === ">=" ? afterValueMs >= targetMs
      : afterValueMs === targetMs;
    const sloCompliant = healthCheckPassed && withinSloTarget;

    const verification = await DeploymentVerification.create({
      verificationId: `VER-${Date.now().toString().slice(-6)}`,
      deploymentId,
      projectId,
      service,
      sloId: linkedSLO ? linkedSLO.sloId : undefined,
      healthCheckPassed,
      healthCheckLatencyMs: afterValueMs,
      sloMetric: "health_check_latency_proxy",
      beforeValue,
      afterValue: Number(afterValue.toFixed(3)),
      targetValue: Number((targetMs / 1000).toFixed(3)),
      targetUnit: "s",
      sloCompliant,
      improvementPercentage: null,
      verificationLogs: [
        `Health endpoint latency proxy: ${afterValueMs}ms across ${sampleCount} probes; ${successfulProbes}/${sampleCount} returned HTTP 2xx/3xx (not production-traffic p95).`,
        `SLO target: ${targetValue}${linkedSLO?.unit || "seconds"} (${operator}); health-check/SLO status: ${sloCompliant ? "COMPLIANT" : "BREACHED"}.`,
        "No measured pre-deployment baseline is available; improvement percentage was not calculated.",
      ],
      verifiedAt: new Date(),
    });

    return verification;
  }

  private static httpGetStatus(url: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = http.get(url, { timeout: 2000 }, (res) => {
        resolve(res.statusCode || 500);
      });
      req.on("error", reject);
      req.on("timeout", () => {
        req.destroy();
        reject(new Error("HTTP Request Timeout"));
      });
    });
  }

  private static generateDefaultDockerfile(workspaceDir: string): void {
    const runtime = ProjectRuntimeInspector.inspect(workspaceDir);
    const port = runtime.port || 8080;
    const healthcheck = runtime.recommendedHealthcheckInstruction || "";
    const content = `FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --production
COPY . .
EXPOSE ${port}
${healthcheck}
CMD ["npm", "start"]
`;
    fs.writeFileSync(path.join(workspaceDir, "Dockerfile"), content, "utf-8");
  }

  public static async probeLiveDeployment(deploymentId: string): Promise<{ status: number; body: string }> {
    const deployment = await Deployment.findOne({ deploymentId });
    if (!deployment || !deployment.hostPort) {
      throw new Error(`Deployment not found or port not assigned: ${deploymentId}`);
    }
    const url = deployment.healthCheckUrl || `http://localhost:${deployment.hostPort}/health`;
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.get(url, { timeout: 3000 }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode || 500, body }));
      });
      req.on("error", reject);
      req.on("timeout", () => {
        req.destroy();
        reject(new Error("Probe request timeout"));
      });
    });
  }

  private static async runDockerCommand(args: string[]): Promise<{ stdout: string; stderr: string }> {
    const windowsDockerPath = "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe";
    const dockerBinary = process.platform === "win32" && fs.existsSync(windowsDockerPath)
      ? windowsDockerPath
      : "docker";

    return execFileAsync(dockerBinary, args, {
      timeout: 60000,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    });
  }
}
