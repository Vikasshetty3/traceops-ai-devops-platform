import { Request, Response } from "express";
import { randomUUID } from "crypto";
import { Incident } from "../models/Incident";

export const getIncidents = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { status, service, severity } = req.query;
    const filter: Record<string, any> = {};

    if (status) filter.status = String(status);
    if (service) filter.service = String(service);
    if (severity) filter.severity = String(severity);

    const incidents = await Incident.find(filter).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: incidents.length,
      data: incidents,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to fetch incidents",
      error: error instanceof Error ? error.message : error,
    });
  }
};

export const getIncidentById = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const id = String(req.params.id);

    const incident = await Incident.findOne({
      $or: [{ incidentId: id }, { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : undefined }],
    });

    if (!incident) {
      res.status(404).json({
        success: false,
        message: "Incident not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: incident,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to fetch incident",
      error: error instanceof Error ? error.message : error,
    });
  }
};

export const createIncident = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const {
      incidentId,
      projectId,
      requirementId,
      sloId,
      service,
      metric,
      actualValue,
      threshold,
      severity,
      message,
      logs,
      metrics,
    } = req.body;

    if (
      !requirementId ||
      !sloId ||
      !service ||
      !metric ||
      actualValue === undefined ||
      threshold === undefined
    ) {
      res.status(400).json({
        success: false,
        message: "Missing required incident fields",
      });
      return;
    }

    const incId = incidentId || `INC-${randomUUID()}`;

    const incident = await Incident.create({
      incidentId: incId,
      projectId,
      requirementId,
      sloId,
      service,
      metric,
      actualValue,
      threshold,
      severity: severity || "CRITICAL",
      status: "OPEN",
      message:
        message ||
        `SLO breach on ${service} (${metric}: ${actualValue} vs target ${threshold})`,
      logs: Array.isArray(logs) ? logs : [],
      metrics: metrics && typeof metrics === "object" ? metrics : {},
    });

    res.status(201).json({
      success: true,
      message: "Incident created successfully",
      data: incident,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: "Failed to create incident",
      error: error instanceof Error ? error.message : error,
    });
  }
};

export const updateIncident = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const id = String(req.params.id);

    const updates: Record<string, unknown> = {};
    const allowedStatuses = ["OPEN", "INVESTIGATING", "RESOLVED"];
    const allowedSeverities = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];

    if (req.body.status !== undefined) {
      if (!allowedStatuses.includes(String(req.body.status))) {
        res.status(400).json({ success: false, message: "Invalid incident status" });
        return;
      }
      updates.status = req.body.status;
      if (req.body.status === "RESOLVED") updates.resolvedAt = new Date();
    }
    if (req.body.severity !== undefined) {
      if (!allowedSeverities.includes(String(req.body.severity))) {
        res.status(400).json({ success: false, message: "Invalid incident severity" });
        return;
      }
      updates.severity = req.body.severity;
    }
    if (typeof req.body.message === "string") updates.message = req.body.message;
    if (Array.isArray(req.body.logs) && req.body.logs.every((line: unknown) => typeof line === "string")) {
      updates.logs = req.body.logs;
    }
    if (req.body.metrics && typeof req.body.metrics === "object" && !Array.isArray(req.body.metrics)) {
      updates.metrics = req.body.metrics;
    }

    if (Object.keys(updates).length === 0) {
      res.status(400).json({ success: false, message: "No valid incident fields supplied for update" });
      return;
    }

    const incident = await Incident.findOneAndUpdate(
      {
        $or: [{ incidentId: id }, { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : undefined }],
      },
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (!incident) {
      res.status(404).json({
        success: false,
        message: "Incident not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: "Incident updated successfully",
      data: incident,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: "Failed to update incident",
      error: error instanceof Error ? error.message : error,
    });
  }
};

export const deleteIncident = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const id = String(req.params.id);

    const incident = await Incident.findOneAndDelete({
      $or: [{ incidentId: id }, { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : undefined }],
    });

    if (!incident) {
      res.status(404).json({
        success: false,
        message: "Incident not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: "Incident deleted successfully",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to delete incident",
      error: error instanceof Error ? error.message : error,
    });
  }
};