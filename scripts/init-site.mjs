import { readFile, writeFile } from "node:fs/promises";

const projectId = process.argv[2];
const replaceExisting = process.argv.includes("--replace");
if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log("Usage: npm run site:init -- <project_id> [--replace]");
  process.exit(0);
}
if (!projectId || !/^appgprj_[a-zA-Z0-9_-]+$/.test(projectId)) {
  console.error("Pass the project_id returned by ChatGPT Sites.");
  process.exit(2);
}

const path = ".openai/hosting.json";
const template = JSON.parse(await readFile(".openai/hosting.template.json", "utf8"));
let existing = {};
try {
  existing = JSON.parse(await readFile(path, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
if (existing.project_id && existing.project_id !== projectId && !replaceExisting) {
  console.error("This checkout is already linked to another Site. Add --replace to change its project_id.");
  process.exit(2);
}

const manifest = { ...existing, ...template, project_id: projectId };
manifest.d1 = "DB";
manifest.capabilities = [...new Set([...(manifest.capabilities ?? []), "mcp"])];
await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Configured Sites project ${projectId} with D1 and MCP.`);
