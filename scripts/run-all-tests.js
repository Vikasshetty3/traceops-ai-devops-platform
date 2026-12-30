/** Runs unit tests followed by the API end-to-end suite. */
const { spawnSync } = require("child_process");
const path = require("path");

const rootDir = path.resolve(__dirname, "..");

for (const script of ["scripts/run-unit-tests.js", "tests/run-e2e.js"]) {
  console.log(`\n▶ Running ${script}`);
  const result = spawnSync(process.execPath, [path.join(rootDir, script)], {
    cwd: rootDir,
    stdio: "inherit",
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

console.log("\nAll TraceOps unit and end-to-end tests passed.");
