import { readFileSync, appendFileSync } from "node:fs"; import { join } from "node:path"; import { pathToFileURL } from "node:url"; import { EVAL, PLATFORM, chromium, runsFile, stackOf } from "./lib.mjs";
const { SCENARIOS } = await import(pathToFileURL(join(PLATFORM, "apps/desktop/src/lib/scenarios.ts")).href);
const [sn, tag, mat, as] = process.argv.slice(2); const w = stackOf(sn); const c = JSON.parse(readFileSync(join(EVAL, "cards/cards16.json"), "utf8")).find((x) => x.tag === tag); const s = SCENARIOS.find((x) => x.id === c.id);
const spec = { verb: s.verb, f: Object.fromEntries(s.fields.map((f) => [f.key, [f.label, f.kind, !!f.more]])) };
const b = await (await chromium()).launch({ headless: true }); const p = await (await b.newContext({ viewport: { width: 1360, height: 1200 } })).newPage(); await p.goto(`http://127.0.0.1:${w.web}/`); await p.waitForTimeout(2500);
const skip = p.getByRole("button", { name: "跳过", exact: true }); if (await skip.count()) await skip.first().click();
await p.addScriptTag({ url: `/kwl-testdocs/driver.js?${Date.now()}` });
const r = await p.evaluate(async ([c, mat]) => { try { return await window.kwl.start(c.id, mat, { docs: c.files.map((f) => f.split("/").pop()), fields: c.fields, extra: c.extra, spec: c.spec, minDocs: 4 }); } catch (e) { return ["ERR", String(e.message), (document.querySelector("[role=dialog]")?.innerText || "").slice(-400)]; } }, [{ ...c, spec }, mat]);
console.log(JSON.stringify(r).slice(0, 600)); const run = [].concat(r).find?.((x) => /^run_/.test(x)) ?? /run_[0-9a-f-]+/.exec(JSON.stringify(r))?.[0]; if (run) appendFileSync(runsFile(w), `${as} ${run} ${mat}\n`); await b.close();
