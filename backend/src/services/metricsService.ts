export interface ServiceMetricSnapshot {
  service: string;
  status: "HEALTHY" | "DEGRADED" | "CRITICAL";
  p95Latency: number; // in seconds
  cpuUsage: number; // in %
  memoryUsage: number; // in %
  errorRate: number; // in %
  requestRate: number; // req/sec
  deploymentChanged: boolean;
  lastUpdated: Date;
}

const serviceTelemetry: Record<string, ServiceMetricSnapshot> = {
  Checkout: {
    service: "Checkout",
    status: "DEGRADED",
    p95Latency: 2.8,
    cpuUsage: 92,
    memoryUsage: 60,
    errorRate: 2.0,
    requestRate: 450,
    deploymentChanged: false,
    lastUpdated: new Date(),
  },
  Payments: {
    service: "Payments",
    status: "HEALTHY",
    p95Latency: 0.18,
    cpuUsage: 34,
    memoryUsage: 45,
    errorRate: 0.02,
    requestRate: 320,
    deploymentChanged: false,
    lastUpdated: new Date(),
  },
  Orders: {
    service: "Orders",
    status: "HEALTHY",
    p95Latency: 0.22,
    cpuUsage: 48,
    memoryUsage: 52,
    errorRate: 0.05,
    requestRate: 280,
    deploymentChanged: false,
    lastUpdated: new Date(),
  },
  Authentication: {
    service: "Authentication",
    status: "HEALTHY",
    p95Latency: 0.09,
    cpuUsage: 28,
    memoryUsage: 38,
    errorRate: 0.0,
    requestRate: 600,
    deploymentChanged: false,
    lastUpdated: new Date(),
  },
};

export class MetricsService {
  public static getAllServiceMetrics(): ServiceMetricSnapshot[] {
    return Object.values(serviceTelemetry);
  }

  public static getMetrics(): ServiceMetricSnapshot[] {
    return this.getAllServiceMetrics();
  }

  public static getServiceMetrics(service: string): ServiceMetricSnapshot | undefined {
    const key = Object.keys(serviceTelemetry).find((name) => name.toLowerCase() === service.trim().toLowerCase());
    return key ? serviceTelemetry[key] : undefined;
  }

  public static getServiceMetric(service: string): ServiceMetricSnapshot | undefined {
    return this.getServiceMetrics(service);
  }

  public static ingestTelemetry(payload: {
    service: string;
    p95Latency: number;
    cpuUsage: number;
    memoryUsage: number;
    errorRate: number;
    requestRate: number;
    deploymentChanged?: boolean;
  }): ServiceMetricSnapshot {
    const service = payload.service.trim();
    if (!service || service.length > 100) {
      throw new Error("service must be a non-empty name of at most 100 characters");
    }

    const numericFields: Array<keyof typeof payload> = [
      "p95Latency", "cpuUsage", "memoryUsage", "errorRate", "requestRate",
    ];
    for (const field of numericFields) {
      const value = payload[field];
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        throw new Error(`${field} must be a finite non-negative number`);
      }
    }
    if (payload.cpuUsage > 100 || payload.memoryUsage > 100 || payload.errorRate > 100) {
      throw new Error("cpuUsage, memoryUsage and errorRate must be between 0 and 100");
    }
    if (payload.deploymentChanged !== undefined && typeof payload.deploymentChanged !== "boolean") {
      throw new Error("deploymentChanged must be a boolean when supplied");
    }

    const status: ServiceMetricSnapshot["status"] =
      payload.p95Latency >= 5 || payload.errorRate >= 5 || payload.cpuUsage >= 95 || payload.memoryUsage >= 95
        ? "CRITICAL"
        : payload.p95Latency >= 2 || payload.errorRate >= 0.5 || payload.cpuUsage >= 85 || payload.memoryUsage >= 85
          ? "DEGRADED"
          : "HEALTHY";

    return this.updateServiceMetrics(service, {
      ...payload,
      status,
      deploymentChanged: payload.deploymentChanged ?? false,
    });
  }

  public static updateServiceMetrics(
    service: string,
    updates: Partial<ServiceMetricSnapshot>
  ): ServiceMetricSnapshot {
    const existingKey = Object.keys(serviceTelemetry).find(
      (name) => name.toLowerCase() === service.trim().toLowerCase()
    );
    const key = existingKey || service.trim();
    const existing = serviceTelemetry[key] || {
      service: key,
      status: "HEALTHY" as const,
      p95Latency: 0.5,
      cpuUsage: 50,
      memoryUsage: 50,
      errorRate: 0.1,
      requestRate: 100,
      deploymentChanged: false,
      lastUpdated: new Date(),
    };

    serviceTelemetry[key] = {
      ...existing,
      ...updates,
      service: key,
      lastUpdated: new Date(),
    };

    return serviceTelemetry[key];
  }

  public static triggerSpike(service = "Checkout"): ServiceMetricSnapshot {
    return this.updateServiceMetrics(service, {
      status: "DEGRADED",
      p95Latency: 2.85,
      cpuUsage: 94,
      memoryUsage: 65,
      errorRate: 2.4,
      deploymentChanged: false,
    });
  }

  public static simulateSpike(service = "Checkout"): ServiceMetricSnapshot {
    return this.triggerSpike(service);
  }

  public static normalizeService(service = "Checkout"): ServiceMetricSnapshot {
    return this.updateServiceMetrics(service, {
      status: "HEALTHY",
      p95Latency: 0.85,
      cpuUsage: 45,
      memoryUsage: 48,
      errorRate: 0.02,
      deploymentChanged: false,
    });
  }

  public static normalize(service = "Checkout"): ServiceMetricSnapshot {
    return this.normalizeService(service);
  }

  private static escapePrometheusLabel(value: string): string {
    return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
  }

  public static toPrometheusFormat(): string {
    const metrics = this.getAllServiceMetrics();
    const lines: string[] = [
      "# HELP http_request_duration_seconds p95 latency in seconds",
      "# TYPE http_request_duration_seconds gauge",
    ];

    for (const m of metrics) {
      lines.push(
        `http_request_duration_seconds{service="${this.escapePrometheusLabel(m.service)}"} ${m.p95Latency}`
      );
    }

    lines.push("# HELP service_cpu_utilization_percent CPU utilization percentage");
    lines.push("# TYPE service_cpu_utilization_percent gauge");
    for (const m of metrics) {
      lines.push(
        `service_cpu_utilization_percent{service="${this.escapePrometheusLabel(m.service)}"} ${m.cpuUsage}`
      );
    }

    lines.push("# HELP service_error_rate_percent Service error rate percentage");
    lines.push("# TYPE service_error_rate_percent gauge");
    for (const m of metrics) {
      lines.push(
        `service_error_rate_percent{service="${this.escapePrometheusLabel(m.service)}"} ${m.errorRate}`
      );
    }

    return lines.join("\n") + "\n";
  }
}
