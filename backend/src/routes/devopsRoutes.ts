import { Router } from "express";
import {
  getDevOpsActions,
  proposeDevOpsAction,
  approveDevOpsAction,
  rejectDevOpsAction,
  executeDevOpsAction,
  getDevOpsProvider,
} from "../controllers/devopsController";

const router = Router();

router.route("/").get(getDevOpsActions).post(proposeDevOpsAction);
router.route("/propose").post(proposeDevOpsAction);
router.route("/approve/:id").post(approveDevOpsAction);
router.route("/reject/:id").post(rejectDevOpsAction);
router.route("/execute/:id").post(executeDevOpsAction);
router.route("/provider").get(getDevOpsProvider);

export default router;