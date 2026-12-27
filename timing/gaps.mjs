import { readFileSync } from "node:fs";
const { all } = JSON.parse(readFileSync(process.argv[2] ?? "mac-pipes.json", "utf8"));
for (const run of all) {
  const f = run.frames, top = f.reduce((a, b) => ((b.whole ?? 0) > (a.whole ?? 0) ? b : a)), from = f.indexOf(top), end = top.at + top.whole;
  const gaps = f.slice(1).map((x, k) => x.at - f[k].at), inside = f.filter((x) => x.at >= top.at && x.at < end);
  const script = inside.reduce((n, x) => n + x.script, 0);
  console.log(`round ${run.round} ${run.mode.padEnd(9)} longest ${top.whole.toFixed(0)} ms = frame ${from}; ${inside.length} frames start inside it, ${script.toFixed(0)} ms of script; starts ${inside.map((x) => (x.at - top.at).toFixed(0)).join(" ")}; ends ${inside.filter((x) => x.whole).map((x) => (x.at + x.whole - top.at).toFixed(0)).join(" ")} | longest gap between two frame starts in the whole zoom ${Math.max(...gaps.slice(0, f.length - 1)).toFixed(0)} ms`);
}
