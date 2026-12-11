import { readFile } from "node:fs/promises";
import path from "node:path";

const file = path.join(process.cwd(), "data", "etf-flow.json");
const data = JSON.parse(await readFile(file, "utf8"));

if (data.status !== "Unavailable" && !data.sourceUrl) {
  throw new Error("ETF flow requires a verifiable source URL before publishing values.");
}
console.log(`ETF flow unchanged; last verified data date: ${data.lastUpdated}`);
