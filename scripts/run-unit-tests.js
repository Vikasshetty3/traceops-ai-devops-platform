/**
 * Runs the hermetic TraceOps unit tests without invoking a shell.
 * Run `npm run test:unit` from the repository root.
 */
const { spawnSync } = require("child_process");
const path = require("path");

const rootDir = path.resolve(__dirname, "..");
const tsConfigPath = path.join(rootDir, "backend", "tsconfig.json");
const tsNodeRegister = require.resolve("ts-node/register", {
  paths: [path.join(rootDir, "backend")],
});

const tests = [
  ["DevOps adapter", "tests/devops_adapter.test.ts"],
  ["Experiment engine", "tests/experiment_engine.test.ts"],
  ["ML service", "tests/ml_service.test.ts"],
  ["Monitoring-to-incident workflow", "tests/monitoring_evaluation.test.ts"],
  ["Project analyzer", "tests/project_analyzer.test.ts"],
  ["Repair safety", "tests/repair_safety.test.ts"],
];

for (const [title, relativeFile] of tests) {
  const file = path.join(rootDir, relativeFile);
  console.log(`\n▶ ${title}: ${relativeFile}`);
  const result = spawnSync(process.execPath, ["-r", tsNodeRegister, file], {
    cwd: rootDir,
    env: { ...process.env, TS_NODE_PROJECT: tsConfigPath },
    stdio: "inherit",
    shell: false,
  });

  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

console.log("\nAll TraceOps unit tests passed.");
