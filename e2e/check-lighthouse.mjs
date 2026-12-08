import { readFile } from "node:fs/promises";

const report = JSON.parse(await readFile(process.argv[2], "utf8"));
if (report.runtimeError) throw new Error(report.runtimeError.message);
const categories = ["performance", "accessibility", "best-practices"];
const scores = Object.fromEntries(
  categories.map((id) => [id, Math.round(report.categories[id].score * 100)]),
);
const fcpMs = Math.round(report.audits["first-contentful-paint"].numericValue);
console.log(JSON.stringify({ ...scores, fcpMs }));
if (Object.values(scores).some((score) => score < 95) || fcpMs >= 1000)
  process.exitCode = 1;
