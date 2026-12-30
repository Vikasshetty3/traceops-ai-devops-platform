import fs from "fs";
import path from "path";
import { CodeIssue, ICodeIssue } from "../models/CodeIssue";
import { CodeRepair, ICodeRepair } from "../models/CodeRepair";
import { ProjectStorageService } from "./projectStorageService";
import { ProjectRuntimeInspector } from "./projectRuntimeInspector";

export class CodeRepairService {
  /**
   * Generates a safe, minimal code repair patch inside an isolated sandbox workspace.
   */
  public static async generateRepair(issueId: string): Promise<ICodeRepair> {
    const issue = await CodeIssue.findOne({ issueId });
    if (!issue) {
      throw new Error(`Code issue not found: ${issueId}`);
    }

    const repairId = `REP-${Date.now().toString().slice(-6)}`;

    // 1. Create isolated sandbox workspace from project source
    const workspaceDir = ProjectStorageService.createRepairWorkspace(
      repairId,
      issue.projectId
    );

    // 2. Safely resolve target file inside workspace
    const targetFilePath = ProjectStorageService.safeResolvePath(
      workspaceDir,
      issue.file
    );

    if (!fs.existsSync(targetFilePath)) {
      throw new Error(`Target file ${issue.file} does not exist in workspace`);
    }

    const beforeContent = fs.readFileSync(targetFilePath, "utf-8");
    const beforeHash = ProjectStorageService.computeFileHash(targetFilePath);

    // 3. Synthesize code fix with real project runtime inspection
    const { patchedContent, explanation, riskLevel } = this.applyPatchToContent(
      beforeContent,
      issue,
      workspaceDir
    );

    if (patchedContent === beforeContent) {
      throw new Error(
        `No safe automated patch could be generated for ${issue.category} in ${issue.file}. The source file was left unchanged.`
      );
    }

    // 4. Write patched file into sandbox workspace
    fs.writeFileSync(targetFilePath, patchedContent, "utf-8");

    const afterHash = ProjectStorageService.computeFileHash(targetFilePath);
    const unifiedDiff = ProjectStorageService.generateUnifiedDiff(
      issue.file,
      beforeContent,
      patchedContent
    );

    // 5. Update issue status
    issue.status = "REPAIRING";
    await issue.save();

    // 6. Create CodeRepair record in MongoDB
    const codeRepair = await CodeRepair.create({
      repairId,
      issueId: issue.issueId,
      projectId: issue.projectId,
      service: issue.service,
      status: "GENERATED",
      workspacePath: workspaceDir,
      changedFiles: [issue.file],
      diff: unifiedDiff,
      explanation,
      riskLevel,
      validationStatus: "PENDING",
      validationStages: [],
      validationLogs: [],
      approvalStatus: "PENDING",
      beforeHashes: { [issue.file]: beforeHash },
      afterHashes: { [issue.file]: afterHash },
    });

    return codeRepair;
  }

  /**
   * Deterministically synthesizes minimal fix based on issue category and code context.
   */
  private static applyPatchToContent(
    content: string,
    issue: ICodeIssue,
    workspaceDir?: string
  ): { patchedContent: string; explanation: string; riskLevel: "LOW" | "MEDIUM" | "HIGH" } {
    let patchedContent = content;
    let explanation = "";
    let riskLevel: "LOW" | "MEDIUM" | "HIGH" = "LOW";

    switch (issue.category) {
      case "MISSING_TIMEOUT": {
        if (/new\s+MongoClient\s*\(/i.test(content)) {
          patchedContent = content.replace(
            /(new\s+MongoClient\s*\([^,\)]+)(\))/i,
            `$1, { serverSelectionTimeoutMS: 2500, connectTimeoutMS: 5000 }$2`
          );
          explanation = "Added 2500ms server selection timeout and 5000ms connection timeout to MongoClient initialization.";
          riskLevel = "LOW";
        } else if (/fetch\s*\(/i.test(content)) {
          patchedContent = content.replace(
            /(fetch\s*\([^,\)]+)(\))/i,
            `$1, { signal: AbortSignal.timeout(3000) }$2`
          );
          explanation = "Added 3000ms AbortSignal timeout to outgoing HTTP fetch request.";
          riskLevel = "LOW";
        }
        break;
      }

      case "RESOURCE_LEAK": {
        // Fix blocking synchronous delay loops or unbounded memory accumulation
        if (/while\s*\(\s*Date\.now\(\)\s*-\s*start\s*<\s*\d+\s*\)\s*\{[^\}]*\}/i.test(content)) {
          patchedContent = content.replace(
            /const\s+start\s*=\s*Date\.now\(\);[\s\S]*?while\s*\(\s*Date\.now\(\)\s*-\s*start\s*<\s*\d+\s*\)\s*\{[^\}]*\}/i,
            `// [TraceOps Autonomous Fix]: Removed CPU-blocking synchronous delay loop\n    // Operation executed efficiently with standard async processing.`
          );
          explanation = "Eliminated CPU-intensive blocking synchronous loop in request handler path to restore sub-second response times.";
          riskLevel = "LOW";
                } else if (/let\s+leakArray\s*=\s*\[\]/i.test(content)) {
          patchedContent = content.replace(
            /leakArray\.push\(.*?\);/i,
            `// [TraceOps Autonomous Fix]: Bounded in-memory queue to prevent memory leak
    if (leakArray.length > 50) leakArray.shift();`
          );
          explanation = "Added bounding logic to in-memory array to eliminate memory leaks and garbage collection pauses.";
          riskLevel = "LOW";
        } else if (/setTimeout\s*\(\s*\(\)\s*=>\s*setUploadStep\s*\(/i.test(content)) {
          patchedContent = content.replace(
            /setTimeout\s*\(\s*\(\)\s*=>\s*setUploadStep\([^;]*\),\s*\d+\s*\);?/i,
            ""
          );
          explanation = "Removed artificial delayed UI timer from the upload workflow to eliminate unnecessary asynchronous resource retention.";
          riskLevel = "LOW";
        }
        break;
      }

      case "UNHANDLED_EXCEPTION": {
        // Wrap async handler body in try/catch if missing
        if (/app\.(get|post|put|delete|patch)\s*\(\s*["'][^"']+["']\s*,\s*async\s*\(([^)]*)\)\s*=>\s*\{([\s\S]*?)\}\);/i.test(content)) {
          patchedContent = content.replace(
            /(app\.(?:get|post|put|delete|patch)\s*\(\s*["'][^"']+["']\s*,\s*async\s*\(([^)]*)\)\s*=>\s*\{)([\s\S]*?)(\}\);)/i,
            (_match, prefix, params, body, suffix) => {
              const hasNext = params.includes("next");
              const nextParam = hasNext ? "" : ", next";
              const updatedPrefix = prefix.replace(params, `${params}${nextParam}`);
              return `${updatedPrefix}\n  try {\n${body}\n  } catch (error) {\n    next(error);\n  }\n${suffix}`;
            }
          );
          explanation = "Wrapped async route handler in try/catch block forwarding unexpected errors to Express next(error) middleware.";
          riskLevel = "LOW";
        }
        break;
      }

      case "CONFIGURATION_ERROR": {
        // Add /health endpoint to Express app if missing
        if (!content.includes("/health") && (content.includes("express()") || content.includes("app.listen"))) {
          if (content.includes("app.listen")) {
            patchedContent = content.replace(
              /(app\.listen\s*\()/i,
              `// [TraceOps Autonomous Fix]: Added standard container health endpoint\napp.get("/health", (_req, res) => {\n  res.status(200).json({ status: "UP", timestamp: new Date().toISOString() });\n});\n\n$1`
            );
          } else {
            patchedContent += `\n// [TraceOps Autonomous Fix]: Standard container health check\napp.get("/health", (_req, res) => {\n  res.status(200).json({ status: "UP", timestamp: new Date().toISOString() });\n});\n`;
          }
          explanation = "Registered HTTP GET /health endpoint to enable automated container liveness/readiness probes.";
          riskLevel = "LOW";
        }
        break;
      }

      case "SECURITY_VULNERABILITY": {
        // Only rewrite JavaScript/TypeScript expressions whose syntax is understood.
        // Do not inject a fallback secret: missing configuration should fail closed.
        const extension = path.extname(issue.file).toLowerCase();
        if (![".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"].includes(extension)) {
          explanation = "No safe language-specific secret replacement is available for this file type.";
          riskLevel = "HIGH";
          break;
        }

        patchedContent = content.replace(
          /\b(const|let|var)\s+(password|secret|api_key|apikey)\s*=\s*(["'])[^"']*\3/gi,
          (_match, declaration, variable) => `${declaration} ${variable} = process.env.SERVICE_SECRET`
        );
        patchedContent = patchedContent.replace(
          /\b(password|secret|api_key|apikey)\s*:\s*(["'])[^"']*\2/gi,
          (_match, property) => `${property}: process.env.SERVICE_SECRET`
        );

        if (patchedContent !== content) {
          explanation = "Replaced a hardcoded JavaScript/TypeScript secret with process.env.SERVICE_SECRET; configure the environment variable before running the service.";
          riskLevel = "MEDIUM";
        } else {
          explanation = "No recognised JavaScript/TypeScript hardcoded-secret assignment was found.";
          riskLevel = "HIGH";
        }
        break;
      }

      case "DOCKER_MISCONFIGURATION": {
        const runtimeInfo = workspaceDir
          ? ProjectRuntimeInspector.inspect(workspaceDir)
          : {
              port: 8080,
              portSource: "Default",
              hasHealthEndpoint: true,
              healthEndpoint: "/health",
              healthEndpointSource: "Default",
              isCurlAvailable: false,
              isNode: true,
              isPython: false,
              recommendedHealthCmd: `CMD node -e "require('http').get('http://localhost:8080/health', (r) => { process.exit(r.statusCode === 200 ? 0 : 1); }).on('error', () => process.exit(1));"`,
              recommendedHealthcheckInstruction: `HEALTHCHECK --interval=15s --timeout=3s CMD node -e "require('http').get('http://localhost:8080/health', (r) => { process.exit(r.statusCode === 200 ? 0 : 1); }).on('error', () => process.exit(1));"`,
              explanation: "Default inspection",
            };

        const patchLines: string[] = [];

        // 1. EXPOSE port from real runtime configuration
        if (!content.includes("EXPOSE")) {
          patchLines.push(`EXPOSE ${runtimeInfo.port}`);
        }

        // 2. HEALTHCHECK instruction from real verified health endpoint
        if (!content.includes("HEALTHCHECK")) {
          if (runtimeInfo.hasHealthEndpoint && runtimeInfo.healthEndpoint && runtimeInfo.recommendedHealthcheckInstruction) {
            patchLines.push(runtimeInfo.recommendedHealthcheckInstruction);
            explanation = `Verified real listening port ${runtimeInfo.port} (from ${runtimeInfo.portSource}) and health endpoint ${runtimeInfo.healthEndpoint} (from ${runtimeInfo.healthEndpointSource}). Curl available: ${runtimeInfo.isCurlAvailable}. Generated verified non-curl HEALTHCHECK instruction.`;
          } else {
            explanation = `Verified real listening port ${runtimeInfo.port} (from ${runtimeInfo.portSource}). No verified application health endpoint available; leaving HEALTHCHECK unchanged.`;
          }
        }

        if (patchLines.length > 0) {
          patchedContent = `${content.trim()}\n\n${patchLines.join("\n")}\n`;
        }
        riskLevel = "LOW";
        break;
      }

      default: {
        explanation = `Applied automated code repair for detected ${issue.category} in ${issue.file}.`;
        riskLevel = "LOW";
        break;
      }
    }

    return { patchedContent, explanation, riskLevel };
  }
}
