import "dotenv/config";

export interface GeminiRCAInput {
  requirementId: string;
  service: string;
  slo: string;
  metric: string;
  actualValue: number;
  threshold: number;
  logs?: string[];
  cpuUsage?: number;
  memoryUsage?: number;
  errorRate?: number;
  deploymentChanged?: boolean;
  incidentId?: string;
}

export interface GeminiRCAResult {
  rootCause: string;
  evidence: string[];
  confidence: number;
  recommendedAction: string;
}

export const analyzeWithGemini = async (
  input: GeminiRCAInput
): Promise<GeminiRCAResult> => {
  const apiKey = process.env.GEMINI_API_KEY;

  if (apiKey && apiKey !== "your_gemini_api_key_here") {
    try {
      const { GoogleGenAI } = await import("@google/genai");
      
      const ai = new GoogleGenAI({
        apiKey: apiKey,
      });

      const prompt = `
You are an SRE Root Cause Analysis assistant.

Analyze the following production incident using ALL the provided evidence.

Business Requirement:
${input.requirementId}

Service:
${input.service}

SLO:
${input.slo}

Metric:
${input.metric}

Actual Value:
${input.actualValue}

Threshold:
${input.threshold}

CPU Usage:
${input.cpuUsage != null ? `${input.cpuUsage}%` : "No measurement available"}

Memory Usage:
${input.memoryUsage != null ? `${input.memoryUsage}%` : "No measurement available"}

Error Rate:
${input.errorRate != null ? `${input.errorRate}%` : "No measurement available"}

Recent Deployment Changed:
${input.deploymentChanged ? "Yes" : "No"}

Application Logs:
${(input.logs || []).length > 0 ? (input.logs || []).join("\n") : "No logs recorded"}

Return ONLY valid JSON in exactly this structure:

{
  "rootCause": "most likely root cause",
  "evidence": [
    "evidence 1",
    "evidence 2",
    "evidence 3"
  ],
  "confidence": 0.0,
  "recommendedAction": "recommended recovery action"
}

Rules:
- confidence must be between 0 and 1.
- Do not invent evidence.
- Base the diagnosis only on the supplied information.
- If the evidence is insufficient, say so.
`;

      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: prompt,
      });

      const text = response.text?.trim();

      if (text) {
        const cleaned = text
          .replace(/^```json\s*/i, "")
          .replace(/^```\s*/i, "")
          .replace(/\s*```$/i, "")
          .trim();

        const parsed = JSON.parse(cleaned) as Partial<GeminiRCAResult>;
        if (
          typeof parsed.rootCause === "string" && parsed.rootCause.trim() &&
          Array.isArray(parsed.evidence) &&
          typeof parsed.recommendedAction === "string" && parsed.recommendedAction.trim() &&
          typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
        ) {
          return {
            rootCause: parsed.rootCause.trim(),
            evidence: parsed.evidence.filter((item): item is string => typeof item === "string").slice(0, 10),
            confidence: Math.max(0, Math.min(1, parsed.confidence)),
            recommendedAction: parsed.recommendedAction.trim(),
          };
        }
        throw new Error("Gemini returned an invalid RCA response structure");
      }
    } catch (err) {
      console.warn("Gemini API call failed, using intelligent SRE analyzer fallback:", err);
    }
  }

  // Evidence-based fallback for offline/development resilience.
  // Do not claim a specific root cause unless the supplied telemetry/logs support it.
  const evidence: string[] = [];
  let rootCause = "Insufficient evidence to determine the root cause";
  let recommendedAction = "Collect service logs, dependency health, and recent deployment events before selecting a remediation.";
  let confidence = 0.2;

  const operatorMatch = input.slo.match(/(<=|>=|<|>|=)/);
  const operator = operatorMatch?.[1] || ">";
  const isBreach = operator === "<" ? input.actualValue >= input.threshold
    : operator === "<=" ? input.actualValue > input.threshold
    : operator === ">" ? input.actualValue <= input.threshold
    : operator === ">=" ? input.actualValue < input.threshold
    : input.actualValue !== input.threshold;

  if (isBreach) {
    evidence.push(`${input.metric}=${input.actualValue} violates the SLO target ${input.slo} (${input.threshold}).`);
  }
  if (input.cpuUsage != null && input.cpuUsage > 90) {
    evidence.push(`High CPU utilization measured at ${input.cpuUsage}%.`);
  }
  if (input.memoryUsage != null && input.memoryUsage > 90) {
    evidence.push(`High memory utilization measured at ${input.memoryUsage}%.`);
  }
  if (input.errorRate != null && input.errorRate > 0) {
    evidence.push(`Observed error rate is ${input.errorRate}%.`);
  }
  if (input.deploymentChanged) {
    evidence.push("A recent deployment change was reported.");
  }

  const logs = input.logs || [];
  const hasDatabasePoolEvidence = logs.some((line) =>
    /database.{0,30}(pool|connection)|connection.{0,30}(pool|exhausted|timeout)/i.test(line)
  );
  const hasRedisEvidence = logs.some((line) => /redis.{0,40}(timeout|unavailable|connection)|(?:timeout|unavailable).{0,40}redis/i.test(line));

  if (hasDatabasePoolEvidence) {
    rootCause = "Database connection pool pressure is indicated by application logs";
    recommendedAction = "Inspect active and idle database connections, pool limits, and connection acquisition timeouts.";
    confidence = 0.75;
    evidence.push("Application logs explicitly reference database connection pool or acquisition pressure.");
  } else if (hasRedisEvidence) {
    rootCause = "Redis connectivity or timeout issue is indicated by application logs";
    recommendedAction = "Check Redis availability, connection saturation, network latency, and client timeout settings.";
    confidence = 0.75;
    evidence.push("Application logs explicitly reference Redis connectivity or timeout errors.");
  } else if (input.cpuUsage != null && input.cpuUsage > 90) {
    rootCause = "High CPU utilization is a plausible contributor to the observed degradation";
    recommendedAction = "Inspect CPU profiles and request load; scale only after confirming sustained saturation.";
    confidence = 0.6;
  } else if (input.memoryUsage != null && input.memoryUsage > 90) {
    rootCause = "High memory utilization is a plausible contributor to the observed degradation";
    recommendedAction = "Inspect heap usage, memory leaks, and container memory limits before resizing resources.";
    confidence = 0.6;
  } else if (input.deploymentChanged && isBreach) {
    rootCause = "A recent deployment is a possible contributor, but causality is not established";
    recommendedAction = "Compare the deployed version with the previous version and inspect post-deployment logs before rollback.";
    confidence = 0.45;
  }

  evidence.push(...logs.slice(0, 3));
  if (evidence.length === 0) {
    evidence.push("No supporting log or telemetry evidence was supplied beyond the RCA request fields.");
  }

  return {
    rootCause,
    evidence,
    confidence,
    recommendedAction,
  };
};