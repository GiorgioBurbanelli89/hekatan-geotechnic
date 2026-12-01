// Tiempos por etapa de cada camino de cálculo, TS contra WASM (C++), en Node (PC). El celular ≈ ×3–4.
//   npx tsx tests/bench_motores.ts [solo_wasm]
// Casos: Demo04 (SRM 3 etapas), plantilla «corte» (SRM), plantilla excavación + muro (etapas con cambio de material
// + SRM final) con estado inicial gravedad y K0, y el dinámico lineal de la misma malla (modos + Newmark).
import { readFileSync } from "node:fs";
import { parseHgeo } from "../src/model/dsl";
import { hgeoPlantilla } from "../src/model/plantillas";
import { meshSlope } from "../src/mesh/mesher";
import { GeoFem, type GeoModel, type StageResult } from "../src/geofem/solver";
import { GeoFemWasm } from "../src/geofem/geofemWasm";
import { subModeloSrm, resultadoCompleto } from "../src/geofem/submodelo";
import { correrDinamico, correrDinamicoWasm } from "../src/dyn/dinamico";

const ms = (t: number) => `${t.toFixed(0)} ms`;
const fila = (caso: string, motor: string, r: StageResult[], tot: number, extra = "") =>
  console.log(`${caso.padEnd(34)} ${motor.padEnd(26)} total ${ms(tot).padStart(8)} | ` + r.map((s) => `${s.name}: ${ms(s.seconds * 1000)}${Number.isFinite(s.fs) ? ` FS ${s.fs.toFixed(4)}` : ""}`).join(" · ") + extra);

async function srm(caso: string, model: GeoModel) {
  let t = performance.now(); const a = new GeoFem(model, () => {}).run(model); fila(caso, "TS", a, performance.now() - t);
  t = performance.now(); const w = await GeoFemWasm.create(model, () => {}); const b = w.run(model); fila(caso, "WASM", b, performance.now() - t); w.destroy();
}
/** el camino del Worker de hoy: motor TS para las etapas (emat/K0) y la SRM de la etapa `srm=1` en el WASM con el submodelo */
async function etapasActual(caso: string, model: GeoModel) {
  const t = performance.now(); const fem = new GeoFem(model, () => {}); const subs: GeoFemWasm[] = [];
  const mp = new Map<number, { w: GeoFemWasm; s: ReturnType<typeof subModeloSrm> }>();
  for (let si = 0; si < model.stages.length; si++) if (model.stages[si].srm) { const s = subModeloSrm(model, si); const w = await GeoFemWasm.create(s.model, () => {}); subs.push(w); mp.set(si, { w, s }); }
  fem.srmExterno = (si) => { const q = mp.get(si)!; return resultadoCompleto(q.w.run(q.s.model)[0], q.s, model, si); };
  const r = fem.run(model); fila(caso, "TS etapas + WASM SRM (hoy)", r, performance.now() - t); subs.forEach((w) => w.destroy());
  const t2 = performance.now(); const r2 = new GeoFem(model, () => {}).run(model); fila(caso, "TS todo", r2, performance.now() - t2);
  const t3 = performance.now(); const w = await GeoFemWasm.create(model, () => {}); const r3 = w.run(model); fila(caso, "WASM todo (1-dic-2026)", r3, performance.now() - t3); w.destroy();
}

const demo = JSON.parse(readFileSync(new URL("../public/models/demo04.json", import.meta.url), "utf-8")) as GeoModel;
await srm("Demo04 (287 T6)", demo);
const corte = meshSlope(parseHgeo(hgeoPlantilla("corte", {}))); await srm(`plantilla corte (${corte.stats.elements} T6)`, corte.model);
for (const ini of [0, 1, 2]) {
  const { model, stats } = meshSlope(parseHgeo(hgeoPlantilla("excavacion_muro", { ini })));
  await etapasActual(`excavación+muro ini=${ini} (${stats.elements} T6)`, model);
}
{
  const { model, stats } = meshSlope(parseHgeo(hgeoPlantilla("excavacion_muro", {})));
  const acc: number[] = []; for (let k = 0; k <= 500; k++) acc.push(k * 0.01, 2 * Math.sin(2 * Math.PI * 2 * k * 0.01));
  const o = { acc, dt: 0.01, tEnd: 5, alpha: 0, xi: 0.05, modosRayleigh: [1, 3] as [number, number], vs: model.MAT.map(() => null), nsnap: 20 };
  let t = performance.now(); const r = correrDinamico(model, o, () => {});
  console.log(`${`dinámico lineal (${stats.elements} T6)`.padEnd(34)} ${"TS".padEnd(26)} total ${ms(performance.now() - t).padStart(8)} | 500 pasos Δt 0.01, f1 ${r.f[0].toFixed(4)} Hz`);
  t = performance.now(); const r2 = await correrDinamicoWasm(model, o, () => {});
  console.log(`${`dinámico lineal (${stats.elements} T6)`.padEnd(34)} ${"WASM".padEnd(26)} total ${ms(performance.now() - t).padStart(8)} | 500 pasos Δt 0.01, f1 ${r2.f[0].toFixed(4)} Hz`);
}
