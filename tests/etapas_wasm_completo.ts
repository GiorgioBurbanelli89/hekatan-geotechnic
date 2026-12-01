// Construcción por etapas ENTERA en el WASM (C++), 1-dic-2026: cambio de material por etapa (emat), estado inicial K0 y
// K0 + paso nulo, u del peso propio de la fase inicial, excavación gradual y la SRM de la etapa `srm=1` (submodelo en el mismo
// WASM). Referencia = el motor TS (solver.ts), que es el que estaba verificado; se compara etapa por etapa y por punto de Gauss.
//   npx tsx tests/etapas_wasm_completo.ts
import { parseHgeo } from "../src/model/dsl";
import { hgeoPlantilla } from "../src/model/plantillas";
import { meshSlope } from "../src/mesh/mesher";
import { GeoFem, type StageResult } from "../src/geofem/solver";
import { GeoFemWasm } from "../src/geofem/geofemWasm";

let bad = 0;
const dif = (a?: ArrayLike<number>, b?: ArrayLike<number>) => { if (!a || !b) return a === b ? [0, 0] : [Infinity, 0]; let d = 0, m = 0; for (let i = 0; i < a.length; i++) { d = Math.max(d, Math.abs(a[i] - b[i])); m = Math.max(m, Math.abs(a[i])); } return [d, m]; };
const casos: [string, Record<string, number>][] = [["gravedad", { ini: 0 }], ["K0", { ini: 1 }], ["K0 + paso nulo", { ini: 2 }], ["sin muro (misma excavación)", { muro: 0 }], ["excavación 3.5 m", { dexc: 3.5 }]];
for (const [nom, p] of casos) {
  const { model, stats } = meshSlope(parseHgeo(hgeoPlantilla("excavacion_muro", p)));
  let t = performance.now(); const ts = new GeoFem(model, () => {}).run(model); const tTs = performance.now() - t;
  t = performance.now(); const w = await GeoFemWasm.create(model, () => {}); const wa = w.run(model); const tW = performance.now() - t; w.destroy();
  console.log(`\n== excavación + muro · ${nom}: ${stats.elements} T6 · TS ${tTs.toFixed(0)} ms · WASM ${tW.toFixed(0)} ms (×${(tTs / tW).toFixed(1)}) ==`);
  ts.forEach((r: StageResult, i) => {
    const q = wa[i];
    const [du, um] = dif(r.u, q.u), [ds, sm] = dif(r.sig1, q.sig1), [de] = dif(r.eps1, q.eps1), [dp] = dif(r.epl1, q.epl1), [di] = dif(r.uIni, q.uIni);
    const srm = Number.isFinite(r.fs);
    // lineal-elástico y no lineal: σ a 1e-9 relativo, u a 1e-9 relativo (el orden de las sumas de C++ y JS es el mismo; lo que queda es redondeo)
    const okU = du <= 1e-9 * Math.max(um, 1e-3), okS = ds <= 1e-9 * Math.max(sm, 1), okFs = !srm || r.fs.toFixed(4) === q.fs.toFixed(4);
    const okI = di <= 1e-12 + 1e-9 * Math.max(dif(r.uIni, r.uIni)[1], 1e-3), okD = !r.desequilibrio || Math.abs(r.desequilibrio.max - (q.desequilibrio?.max ?? NaN)) <= 1e-9 * Math.max(1, r.desequilibrio.max);
    const okA = (r.alcanzada ?? 1) === (q.alcanzada ?? 1) || srm;
    const ok = okU && okS && okFs && okI && okD && okA; if (!ok) bad++;
    console.log(`  ${r.name.padEnd(14)} ${srm ? `FS TS ${r.fs.toFixed(6)} WASM ${q.fs.toFixed(6)}` : `alcanzada ${r.alcanzada}/${q.alcanzada}`} · |Δu| ${du.toExponential(1)} m (máx ${(um * 1e3).toFixed(3)} mm) · |Δσ| ${ds.toExponential(1)} kPa · |Δε| ${de.toExponential(1)} · |Δε_pl| ${dp.toExponential(1)}${r.uIni ? ` · |Δu_ini| ${di.toExponential(1)}` : ""}${r.desequilibrio ? ` · desequilibrio ${r.desequilibrio.max.toFixed(6)}/${q.desequilibrio?.max.toFixed(6)}` : ""}  ${ok ? "OK" : "DISTINTO"}`);
  });
}
console.log(bad ? `\nETAPAS EN WASM: ${bad} etapa(s) distintas del TS` : "\nETAPAS EN WASM = TS (emat, K0, K0+nulo, u inicial, SRM de la etapa)");
if (bad) process.exit(1);
