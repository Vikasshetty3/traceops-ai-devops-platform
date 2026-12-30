import fs from "fs";
import path from "path";
import os from "os";
import AdmZip from "adm-zip";
import { Project, IProjectService, IProjectTechStack, IProjectAnalysisSummary } from "../models/Project";
import { Requirement, IRequirement } from "../models/Requirement";
import { SLO, ISLO } from "../models/SLO";
import { Traceability } from "../models/Traceability";

export interface StaticAnalysisResult {
  projectId: string;
  projectName: string;
  techStack: IProjectTechStack;
  services: IProjectService[];
  summary: IProjectAnalysisSummary;
  requirements: Partial<IRequirement>[];
  slos: Partial<ISLO>[];
}

export class ProjectAnalyzerService {
  private static readonly MAX_FILES = 3000;
  private static readonly MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5MB per text file
  private static readonly IGNORED_DIRS = new Set([
    "node_modules",
    ".git",
    "dist",
    "build",
    ".next",
    ".venv",
    "venv",
    "__pycache__",
    "target",
    ".idea",
    ".vscode",
    "coverage",
    ".gemini"
  ]);

  /**
   * Safely unpack ZIP archive with zip-slip path traversal rejection
   */
  public static extractZipSafely(zipBuffer: Buffer, targetDir: string): string[] {
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const zip = new AdmZip(zipBuffer);
    const zipEntries = zip.getEntries();
    const extractedPaths: string[] = [];
    let totalUncompressedBytes = 0;

    if (zipEntries.length > this.MAX_FILES) {
      throw new Error(`Archive exceeds maximum file limit of ${this.MAX_FILES} entries.`);
    }

    const resolvedTarget = path.resolve(targetDir);

    for (const entry of zipEntries) {
      const entrySize = Number(entry.header.size || 0);
      if (entrySize > this.MAX_FILE_SIZE_BYTES * 5) {
        throw new Error(`Archive entry exceeds maximum uncompressed size: ${entry.entryName}`);
      }
      totalUncompressedBytes += entrySize;
      if (totalUncompressedBytes > 250 * 1024 * 1024) {
        throw new Error("Archive exceeds maximum total uncompressed size of 250MB.");
      }

      // Reject absolute paths and traversal using path-relative containment checks.
      const normalizedEntry = entry.entryName.replace(/\\/g, "/");
      if (path.posix.isAbsolute(normalizedEntry) || /^[a-zA-Z]:/.test(normalizedEntry)) {
        throw new Error(`Security Exception: Absolute archive path rejected: ${entry.entryName}`);
      }
      const fullPath = path.resolve(resolvedTarget, normalizedEntry);
      const relative = path.relative(resolvedTarget, fullPath);
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error(`Security Exception: Path traversal attempt detected in entry: ${entry.entryName}`);
      }

      if (entry.isDirectory) {
        fs.mkdirSync(fullPath, { recursive: true });
      } else {
        const parent = path.dirname(fullPath);
        if (!fs.existsSync(parent)) {
          fs.mkdirSync(parent, { recursive: true });
        }
        fs.writeFileSync(fullPath, entry.getData());
        extractedPaths.push(fullPath);
      }
    }

    return extractedPaths;
  }

  /**
   * Perform comprehensive static analysis on project directory
   */
  public static async analyzeDirectory(
    projectId: string,
    projectName: string,
    dirPath: string
  ): Promise<StaticAnalysisResult> {
    const techStack: IProjectTechStack = {
      languages: [],
      frameworks: [],
      buildTools: [],
      databases: [],
      containerization: [],
      cicd: [],
    };

    const detectedServices: IProjectService[] = [];
    const extractedReqs: Partial<IRequirement>[] = [];
    const generatedSlos: Partial<ISLO>[] = [];

    let totalFiles = 0;
    let totalLoc = 0;
    let dockerDetected = false;
    let k8sDetected = false;
    let cicdDetected = false;

    const filesList: string[] = [];

    // Helper: recursive file scanner
    const scanDir = (current: string) => {
      const entries = fs.readdirSync(current, { withFileTypes: true });
      for (const entry of entries) {
        if (this.IGNORED_DIRS.has(entry.name)) continue;
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          scanDir(full);
        } else if (entry.isFile()) {
          if (totalFiles >= this.MAX_FILES) {
            throw new Error(
              `Project exceeds maximum scan limit of ${this.MAX_FILES} files. ` +
              `Analysis was stopped to avoid an incomplete or unbounded scan.`
            );
          }
          totalFiles++;
          filesList.push(full);
        }
      }
    };

    scanDir(dirPath);

    const languagesSet = new Set<string>();
    const frameworksSet = new Set<string>();
    const buildToolsSet = new Set<string>();
    const databasesSet = new Set<string>();
    const containerSet = new Set<string>();
    const cicdSet = new Set<string>();

    // 1. Inspect package manifests, configurations & source files
    for (const filePath of filesList) {
      const fileStat = fs.statSync(filePath);
      if (fileStat.size > this.MAX_FILE_SIZE_BYTES) continue;
      const fileName = path.basename(filePath).toLowerCase();
      const relPath = path.relative(dirPath, filePath);

      // Node.js package.json
      if (fileName === "package.json") {
        try {
          const pkg = JSON.parse(fs.readFileSync(filePath, "utf8"));
          languagesSet.add("JavaScript");
          if (pkg.devDependencies?.typescript || pkg.dependencies?.typescript) {
            languagesSet.add("TypeScript");
          }
          buildToolsSet.add("npm");

          const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
          if (allDeps.react) frameworksSet.add("React");
          if (allDeps.express) frameworksSet.add("Express");
          if (allDeps.next) frameworksSet.add("Next.js");
          if (allDeps.vue) frameworksSet.add("Vue.js");
          if (allDeps["@nestjs/core"]) frameworksSet.add("NestJS");
          if (allDeps.vite) buildToolsSet.add("Vite");
          if (allDeps.webpack) buildToolsSet.add("Webpack");

          if (allDeps.mongoose || allDeps.mongodb) databasesSet.add("MongoDB");
          if (allDeps.pg || allDeps["pg-promise"]) databasesSet.add("PostgreSQL");
          if (allDeps.mysql || allDeps.mysql2) databasesSet.add("MySQL");
          if (allDeps.redis || allDeps.ioredis) databasesSet.add("Redis");
          if (allDeps["@prisma/client"]) databasesSet.add("Prisma ORM");

          // Discover service if in a subdirectory
          const serviceDir = path.dirname(relPath);
          const serviceName = serviceDir === "." ? (pkg.name || projectName) : path.basename(serviceDir);
          const serviceType = allDeps.react || allDeps.vue || allDeps.next ? "frontend" : "backend-service";
          
          if (!detectedServices.some((s) => this.normalizeServiceKey(s.name) === this.normalizeServiceKey(serviceName))) {
            detectedServices.push({
              name: this.formatServiceName(serviceName),
              type: serviceType,
              path: serviceDir === "." ? "/" : serviceDir,
              description: pkg.description || `${serviceType} component for ${projectName}`,
            });
          }
        } catch {
          // ignore malformed JSON
        }
      }

      // Python requirements
      if (fileName === "requirements.txt" || fileName === "pyproject.toml" || fileName === "pipfile") {
        languagesSet.add("Python");
        buildToolsSet.add("pip");
        try {
          const content = fs.readFileSync(filePath, "utf8");
          if (content.includes("fastapi")) frameworksSet.add("FastAPI");
          if (content.includes("django")) frameworksSet.add("Django");
          if (content.includes("flask")) frameworksSet.add("Flask");
          if (content.includes("sqlalchemy")) databasesSet.add("SQLAlchemy");
          if (content.includes("pymongo")) databasesSet.add("MongoDB");
          if (content.includes("redis")) databasesSet.add("Redis");
          if (content.includes("psycopg2")) databasesSet.add("PostgreSQL");
        } catch {}
      }

      // Go modules
      if (fileName === "go.mod") {
        languagesSet.add("Go");
        buildToolsSet.add("Go Modules");
        const serviceDir = path.dirname(relPath);
        if (serviceDir !== ".") {
          const serviceName = this.formatServiceName(path.basename(serviceDir));
          if (!detectedServices.some((service) => this.normalizeServiceKey(service.name) === this.normalizeServiceKey(serviceName))) {
            detectedServices.push({
              name: serviceName,
              type: "backend-service",
              path: serviceDir,
              description: `Go module service discovered from ${relPath}`,
            });
          }
        }
      }

      // Java Maven / Gradle
      if (fileName === "pom.xml") {
        languagesSet.add("Java");
        buildToolsSet.add("Maven");
        try {
          const pom = fs.readFileSync(filePath, "utf8");
          if (pom.includes("spring-boot")) frameworksSet.add("Spring Boot");
        } catch {}
      } else if (fileName === "build.gradle" || fileName === "build.gradle.kts") {
        languagesSet.add("Java");
        buildToolsSet.add("Gradle");
        try {
          const gradle = fs.readFileSync(filePath, "utf8");
          if (gradle.includes("spring-boot")) frameworksSet.add("Spring Boot");
        } catch {}
      }

      // Docker
      if (fileName.includes("dockerfile")) {
        dockerDetected = true;
        containerSet.add("Docker");
      }

      // Docker Compose
      if (fileName === "docker-compose.yml" || fileName === "docker-compose.yaml" || fileName === "compose.yml") {
        dockerDetected = true;
        containerSet.add("Docker Compose");
        try {
          const compose = fs.readFileSync(filePath, "utf8");
          // Extract only direct children of the top-level `services:` block.
          // A broad two-space regex also captures network and volume names as services.
          const composeLines = compose.split(/\r?\n/);
          let insideServices = false;
          for (const composeLine of composeLines) {
            if (/^services:\s*(?:#.*)?$/.test(composeLine)) {
              insideServices = true;
              continue;
            }
            if (insideServices && /^[^\s#][^:]*:\s*(?:#.*)?$/.test(composeLine)) {
              insideServices = false;
            }
            if (!insideServices) continue;

            const serviceMatch = composeLine.match(/^  ([a-zA-Z0-9_-]+):\s*(?:#.*)?$/);
            if (!serviceMatch) continue;
            const svcName = serviceMatch[1];
            if (!detectedServices.some((service) => this.normalizeServiceKey(service.name) === this.normalizeServiceKey(svcName))) {
              detectedServices.push({
                name: this.formatServiceName(svcName),
                type: "microservice",
                path: relPath,
                description: `Containerized service defined in ${fileName}`,
              });
            }
          }
        } catch {}
      }

      // Kubernetes: detect manifests and discover workload resources.
      if (
        relPath.toLowerCase().includes("k8s") ||
        relPath.toLowerCase().includes("kubernetes") ||
        relPath.toLowerCase().includes("helm") ||
        fileName.includes("deployment.yaml") ||
        fileName.includes("deployment.yml") ||
        fileName.includes("ingress.yaml") ||
        fileName.includes("ingress.yml") ||
        fileName.includes("service.yaml") ||
        fileName.includes("service.yml")
      ) {
        k8sDetected = true;
        containerSet.add("Kubernetes");

        if (fileName.endsWith(".yaml") || fileName.endsWith(".yml")) {
          try {
            const manifest = fs.readFileSync(filePath, "utf8");
            const documents = manifest.split(/^---\s*$/m);
            for (const document of documents) {
              const kindMatch = document.match(/^kind:\s*["']?(Deployment|StatefulSet|DaemonSet)["']?\s*$/mi);
              if (!kindMatch) continue;

              const metadataMatch = document.match(/^metadata:\s*\n((?:^[ \t]+.*(?:\n|$))*)/m);
              const nameMatch = metadataMatch?.[1].match(/^\s+name:\s*["']?([a-zA-Z0-9][a-zA-Z0-9._-]*)["']?\s*$/m);
              if (!nameMatch) continue;

              const resourceName = nameMatch[1];
              if (!detectedServices.some((service) => this.normalizeServiceKey(service.name) === this.normalizeServiceKey(resourceName))) {
                detectedServices.push({
                  name: this.formatServiceName(resourceName),
                  type: "microservice",
                  path: relPath,
                  description: `${kindMatch[1]} workload discovered in Kubernetes manifest`,
                });
              }
            }
          } catch {
            // Keep technology detection even when a manifest cannot be read.
          }
        }
      }

      // CI/CD
      if (relPath.includes(".github/workflows")) {
        cicdDetected = true;
        cicdSet.add("GitHub Actions");
      } else if (fileName === ".gitlab-ci.yml") {
        cicdDetected = true;
        cicdSet.add("GitLab CI");
      } else if (fileName === "jenkinsfile") {
        cicdDetected = true;
        cicdSet.add("Jenkins");
      }

      // Count LOC for common text/code extensions
      if (/\.(ts|tsx|js|jsx|py|java|go|rs|c|cpp|cs|html|css|json|yaml|yml|md)$/i.test(fileName)) {
        try {
          const stat = fs.statSync(filePath);
          if (stat.size < this.MAX_FILE_SIZE_BYTES) {
            const code = fs.readFileSync(filePath, "utf8");
            totalLoc += code.split("\n").length;
          }
        } catch {}
      }
    }

    // Default service discovery fallback if none detected
    if (detectedServices.length === 0) {
      detectedServices.push({
        name: this.formatServiceName(projectName || "CoreService"),
        type: "monolith",
        path: "/",
        description: `Primary application service for ${projectName}`,
      });
    }

    // 2. Requirement Extraction from documentation files (README, requirements.md, docs)
    const docFiles = filesList.filter((f) => {
      const name = path.basename(f).toLowerCase();
      return (
        name.includes("readme") ||
        name.includes("requirement") ||
        name.includes("architecture") ||
        name.includes("spec") ||
        name.includes("sla") ||
        name.includes("slo") ||
        name.endsWith(".md")
      );
    });

    let reqIndex = 1;
    const explicitReqsFound: Partial<IRequirement>[] = [];

    for (const docFile of docFiles) {
      try {
        const content = fs.readFileSync(docFile, "utf8");
        const relDocPath = path.relative(dirPath, docFile);
        const lines = content.split("\n");

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];

          // Check Latency / Response Time
          // e.g. "Checkout API must respond within 2.0 seconds" or "latency under 1.5s"
          const latencyMatch = line.match(
            /(?:latency|response time|respond within|p95|p99)[^\.\n]*(<=|<|under|within|below|less than)\s*([0-9\.]+)\s*(s|sec|seconds|ms|milliseconds)/i
          );
          if (latencyMatch) {
            const operator = this.normalizeRequirementOperator(latencyMatch[1]);
            let val = parseFloat(latencyMatch[2]);
            const unit = latencyMatch[3].toLowerCase();
            if (unit.startsWith("ms")) val = val / 1000;

            const serviceName = this.matchServiceForText(line, detectedServices);
            const reqId = `REQ-${projectId.substring(0, 8).toUpperCase()}-${String(reqIndex++).padStart(3, "0")}`;

            explicitReqsFound.push({
              requirementId: reqId,
              projectId,
              title: `${serviceName} Latency SLA`,
              description: line.trim() || `${serviceName} response latency p95 must remain under ${val} seconds.`,
              service: serviceName,
              category: "performance",
              metric: "p95_latency",
              operator,
              threshold: val,
              unit: "seconds",
              priority: val <= 1.0 ? "CRITICAL" : "HIGH",
              status: "ACTIVE",
              requirementType: "EXPLICIT",
              sourceFile: `${relDocPath}:L${i + 1}`,
              confidence: 0.98,
            });
          }

          // Check Error Rate
          // e.g. "error rate must stay below 0.1%"
          const errorMatch = line.match(
            /(?:error rate|errors|failure rate)[^\.\n]*(<=|<|under|below|less than)\s*([0-9\.]+)\s*%/i
          );
          if (errorMatch) {
            const operator = this.normalizeRequirementOperator(errorMatch[1]);
            const val = parseFloat(errorMatch[2]);
            const serviceName = this.matchServiceForText(line, detectedServices);
            const reqId = `REQ-${projectId.substring(0, 8).toUpperCase()}-${String(reqIndex++).padStart(3, "0")}`;

            explicitReqsFound.push({
              requirementId: reqId,
              projectId,
              title: `${serviceName} Error Rate Budget`,
              description: line.trim() || `${serviceName} error rate must not exceed ${val}%.`,
              service: serviceName,
              category: "reliability",
              metric: "error_rate",
              operator,
              threshold: val,
              unit: "%",
              priority: "CRITICAL",
              status: "ACTIVE",
              requirementType: "EXPLICIT",
              sourceFile: `${relDocPath}:L${i + 1}`,
              confidence: 0.96,
            });
          }

          // Check Availability / Uptime
          // e.g. "Availability must be at least 99.9%"
          const availMatch = line.match(
            /(?:availability|uptime)[^\.\n]*(>=|>|at least|above|minimum)\s*([0-9\.]+)\s*%/i
          );
          if (availMatch) {
            const operator = this.normalizeAvailabilityOperator(availMatch[1]);
            const val = parseFloat(availMatch[2]);
            const serviceName = this.matchServiceForText(line, detectedServices);
            const reqId = `REQ-${projectId.substring(0, 8).toUpperCase()}-${String(reqIndex++).padStart(3, "0")}`;

            explicitReqsFound.push({
              requirementId: reqId,
              projectId,
              title: `${serviceName} Availability Target`,
              description: line.trim() || `${serviceName} availability SLA must stay above ${val}%.`,
              service: serviceName,
              category: "availability",
              metric: "availability",
              operator,
              threshold: val,
              unit: "%",
              priority: "CRITICAL",
              status: "ACTIVE",
              requirementType: "EXPLICIT",
              sourceFile: `${relDocPath}:L${i + 1}`,
              confidence: 0.95,
            });
          }
        }
      } catch {}
    }

    extractedReqs.push(...explicitReqsFound);

    // 3. Inferred Operational Requirements for services without explicit docs
    // Ensures every discovered service has a baseline operational SLO contract with clear INFERRED label
    for (const svc of detectedServices) {
      const hasExplicitLatency = explicitReqsFound.some(
        (r) => r.service === svc.name && r.metric === "p95_latency"
      );
      if (!hasExplicitLatency) {
        const reqId = `REQ-${projectId.substring(0, 8).toUpperCase()}-${String(reqIndex++).padStart(3, "0")}`;
        extractedReqs.push({
          requirementId: reqId,
          projectId,
          title: `${svc.name} Standard Service Latency`,
          description: `Operational baseline: ${svc.name} p95 response time must remain within standard 2.0s boundary.`,
          service: svc.name,
          category: "performance",
          metric: "p95_latency",
          operator: "<",
          threshold: 2.0,
          unit: "seconds",
          priority: "HIGH",
          status: "ACTIVE",
          requirementType: "INFERRED",
          sourceFile: svc.path || "Architecture Discovery",
          confidence: 0.85,
        });
      }

      const hasExplicitError = explicitReqsFound.some(
        (r) => r.service === svc.name && r.metric === "error_rate"
      );
      if (!hasExplicitError) {
        const reqId = `REQ-${projectId.substring(0, 8).toUpperCase()}-${String(reqIndex++).padStart(3, "0")}`;
        extractedReqs.push({
          requirementId: reqId,
          projectId,
          title: `${svc.name} Error Rate Ceiling`,
          description: `Operational baseline: ${svc.name} error rate budget under 0.5% threshold.`,
          service: svc.name,
          category: "reliability",
          metric: "error_rate",
          operator: "<",
          threshold: 0.5,
          unit: "%",
          priority: "HIGH",
          status: "ACTIVE",
          requirementType: "INFERRED",
          sourceFile: svc.path || "Architecture Discovery",
          confidence: 0.85,
        });
      }
    }

    // 4. Connect Extracted Requirements to SLOs
    let sloIndex = 1;
    for (const req of extractedReqs) {
      const sloId = `SLO-${projectId.substring(0, 8).toUpperCase()}-${String(sloIndex++).padStart(3, "0")}`;
      generatedSlos.push({
        sloId,
        projectId,
        requirementId: req.requirementId!,
        service: req.service!,
        metric: req.metric || "p95_latency",
        operator: req.operator || "<",
        threshold: req.threshold ?? 2.0,
        target: req.threshold ?? 2.0,
        unit: req.unit || "seconds",
        window: "5m",
        severity: req.priority === "CRITICAL" ? "CRITICAL" : "HIGH",
        status: "ACTIVE",
        sloType: req.requirementType || "EXPLICIT",
        sourceFile: req.sourceFile,
        confidence: req.confidence ?? 1.0,
      });
    }

    // Compile Tech Stack object
    techStack.languages = Array.from(languagesSet);
    techStack.frameworks = Array.from(frameworksSet);
    techStack.buildTools = Array.from(buildToolsSet);
    techStack.databases = Array.from(databasesSet);
    techStack.containerization = Array.from(containerSet);
    techStack.cicd = Array.from(cicdSet);

    // Summary counts
    const explicitCount = extractedReqs.filter((r) => r.requirementType === "EXPLICIT").length;
    const inferredCount = extractedReqs.filter((r) => r.requirementType === "INFERRED").length;

    const architectureType =
      detectedServices.length > 2
        ? "MICROSERVICES"
        : detectedServices.length === 1 && detectedServices[0].type === "monolith"
        ? "MONOLITH"
        : "MODULAR_SERVICE";

    const summary: IProjectAnalysisSummary = {
      totalFiles,
      totalLinesOfCode: totalLoc,
      explicitRequirementsCount: explicitCount,
      inferredRequirementsCount: inferredCount,
      slosCount: generatedSlos.length,
      servicesCount: detectedServices.length,
      dockerDetected,
      k8sDetected,
      cicdDetected,
      architectureType,
    };

    return {
      projectId,
      projectName,
      techStack,
      services: detectedServices,
      summary,
      requirements: extractedReqs,
      slos: generatedSlos,
    };
  }

  /**
   * Persist full analysis into database and establish project-scoped Traceability
   */
  public static async persistProjectAnalysis(
    analysis: StaticAnalysisResult,
    sourceType: "ZIP_UPLOAD" | "LOCAL_DIRECTORY" | "GIT_REPO" | "GITHUB" = "ZIP_UPLOAD"
  ) {
    const { projectId, projectName, techStack, services, summary, requirements, slos } = analysis;

    // 1. Save or update Requirements
    const reqIds: string[] = [];
    for (const reqData of requirements) {
      await Requirement.findOneAndUpdate(
        { requirementId: reqData.requirementId },
        { ...reqData, projectId },
        { upsert: true, new: true }
      );
      reqIds.push(reqData.requirementId!);
    }

    // 2. Save or update SLOs
    const sloIds: string[] = [];
    for (const sloData of slos) {
      await SLO.findOneAndUpdate(
        { sloId: sloData.sloId },
        { ...sloData, projectId },
        { upsert: true, new: true }
      );
      sloIds.push(sloData.sloId!);
    }

    // 3. Create Project Traceability Links
    for (const sloData of slos) {
      const traceId = `TRACE-${sloData.sloId}`;
      await Traceability.findOneAndUpdate(
        { traceId },
        {
          traceId,
          projectId,
          requirementId: sloData.requirementId,
          sloId: sloData.sloId,
          service: sloData.service,
          metric: sloData.metric,
          prometheusMetric: `service_${sloData.metric}_seconds`,
          runtimeResource: `${(sloData.service || "core").toLowerCase()}-deployment`,
          kubernetesNamespace: "production",
          recoveryPolicy: "SCALE_OR_RESTART",
          status: "ACTIVE",
        },
        { upsert: true, new: true }
      );
    }

    // 4. Save or update Project
    const project = await Project.findOneAndUpdate(
      { projectId },
      {
        projectId,
        name: projectName,
        sourceType,
        status: "ANALYZED",
        techStack,
        services,
        analysisSummary: summary,
        extractedRequirements: reqIds,
        generatedSLOs: sloIds,
      },
      { upsert: true, new: true }
    );

    return project;
  }

  private static normalizeServiceKey(name: string): string {
    return name.toLowerCase().replace(/[-_]/g, "");
  }
  private static formatServiceName(name: string): string {
    return name
      .replace(/[-_]/g, " ")
      .split(" ")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join("");
  }

  private static normalizeRequirementOperator(rawOperator: string): "<" | "<=" {
    const normalized = rawOperator.trim().toLowerCase();
    return normalized === "<=" || normalized === "within" ? "<=" : "<";
  }

  private static normalizeAvailabilityOperator(rawOperator: string): ">" | ">=" {
    const normalized = rawOperator.trim().toLowerCase();
    return normalized === ">" || normalized === "above" ? ">" : ">=";
  }

  private static matchServiceForText(text: string, services: IProjectService[]): string {
    const lower = text.toLowerCase();
    for (const svc of services) {
      const candidates = new Set<string>();
      for (const rawValue of [svc.name, path.basename(svc.path || "")]) {
        const normalized = rawValue
          .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
          .replace(/[-_]/g, " ")
          .toLowerCase()
          .trim()
          .replace(/\s+/g, " ");
        if (normalized.length > 3) candidates.add(normalized);

        const stem = normalized.replace(/\s*(service|api|worker|app)$/i, "").trim();
        if (stem.length > 3) candidates.add(stem);
      }

      for (const candidate of candidates) {
        const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const matcher = new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, "i");
        if (matcher.test(lower)) return svc.name;
      }
    }

    // Never silently attach an unscoped requirement to an arbitrary first service.
    return "Unassigned";
  }
}
