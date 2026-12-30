import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { CodeRepairService } from "../backend/src/services/codeRepairService";
import { ProjectStorageService } from "../backend/src/services/projectStorageService";

function runRepairSafetyTests(): void {
  const issue = { category: "SECURITY_VULNERABILITY", file: "config.js" } as any;
  const assignment = (CodeRepairService as any).applyPatchToContent(
    'const api_key = "hardcoded";', issue
  );
  assert.match(assignment.patchedContent, /const api_key = process\.env\.SERVICE_SECRET/);
  assert.doesNotMatch(assignment.patchedContent, /traceops_secured_token/);

  const property = (CodeRepairService as any).applyPatchToContent(
    'const config = { password: "hardcoded" };', issue
  );
  assert.match(property.patchedContent, /password: process\.env\.SERVICE_SECRET/);

  const unsupported = (CodeRepairService as any).applyPatchToContent(
    'password = "hardcoded"', { ...issue, file: "config.py" }
  );
  assert.equal(unsupported.patchedContent, 'password = "hardcoded"');

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "traceops-safe-path-"));
  const outside = `${base}-outside`;
  try {
    fs.mkdirSync(outside, { recursive: true });
    assert.equal(
      ProjectStorageService.safeResolvePath(base, "src/app.js"),
      path.join(base, "src", "app.js")
    );
    assert.throws(
      () => ProjectStorageService.safeResolvePath(base, "../outside/payload.js"),
      /Path traversal/
    );
    fs.symlinkSync(outside, path.join(base, "escape"), "dir");
    assert.throws(
      () => ProjectStorageService.safeResolvePath(base, "escape/payload.js"),
      /Symbolic links/
    );
    const maliciousArchive = new AdmZip();
    maliciousArchive.addFile("C:/escape.txt", Buffer.from("outside", "utf8"));
    assert.throws(
      () => ProjectStorageService.extractZipSafely(maliciousArchive.toBuffer(), base),
      /Absolute archive path rejected/
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }

  console.log("Repair safety tests passed: secret patching and workspace path containment.");
}

runRepairSafetyTests();
