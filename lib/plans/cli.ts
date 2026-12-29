import { readFileSync, writeFileSync } from "node:fs";
import { buildPlan, planJsonSchema } from "./index";

const [source, target] = process.argv.slice(2);

if (source === "--schema") {
  console.log(JSON.stringify(planJsonSchema(), null, 2));
} else if (!source || !target) {
  console.error("Usage: npm run plan -- <spec.json> <plan.html>\n       npm run plan -- --schema");
  process.exitCode = 2;
} else {
  const result = buildPlan(JSON.parse(readFileSync(source, "utf8")));
  if (result.ok) {
    writeFileSync(target, result.html);
    console.log(result.sha256);
  } else {
    for (const { path, message } of result.errors) console.error(path ? `${path}: ${message}` : message);
    process.exitCode = 1;
  }
}
