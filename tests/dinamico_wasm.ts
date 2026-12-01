// Dinámico LINEAL en C++ (WASM) contra el motor TS (validado con Abaqus a 4 decimales): mismos modos, masa, historias,
// empuje, envolvente y fotos. Lineal → se exige 1e-12 relativo.
//   npx tsx tests/dinamico_wasm.ts
import { parseHgeo } from "../src/model/dsl";
import { hgeoPlantilla } from "../src/model/plantillas";
import { meshSlope } from "../src/mesh/mesher";
import { correrDinamico, correrDinamicoWasm, type DynIn } from "../src/dyn/dinamico";

let bad = 0;
const rel = (a: ArrayLike<number>, b: ArrayLike<number>) => { let d = 0, m = 0; for (let i = 0; i < a.length; i++) { d = Math.max(d, Math.abs(a[i] - b[i])); m = Math.max(m, Math.abs(a[i])); } return m > 0 ? d / m : d; };
const casos: [string, string, Record<string, number>, Partial<DynIn>][] = [
  ["excavación + muro de hormigón elástico", "excavacion_muro", {}, {}],
  ["talud con muro rígido al pie (con empuje sobre el trasdós)", "muro", {}, {}],
  ["corte simple (sin muro, HHT α = −0.1)", "corte", {}, { alpha: -0.1 }],
];
for (const [nom, id, p, extra] of casos) {
  const { model, stats } = meshSlope(parseHgeo(hgeoPlantilla(id, p)));
  const acc: number[] = []; for (let k = 0; k <= 500; k++) acc.push(k * 0.01, 2 * Math.sin(2 * Math.PI * 2 * k * 0.01) + (k === 0 ? 0.3 : 0));
  const o: DynIn = { acc, dt: 0.01, tEnd: 5, alpha: 0, xi: 0.05, modosRayleigh: [1, 3], vs: model.MAT.map(() => null), nsnap: 40, ...extra };
  let t = performance.now(); const a = correrDinamico(model, o); const tTs = performance.now() - t;
  t = performance.now(); const b = await correrDinamicoWasm(model, o); const tW = performance.now() - t;
  console.log(`\n== ${nom}: ${stats.elements} T6, ${a.gdl} gdl, banda ${a.banda}, 500 pasos · TS ${tTs.toFixed(0)} ms · WASM ${tW.toFixed(0)} ms (×${(tTs / tW).toFixed(1)}) ==`);
  const filas: [string, number][] = [
    ["masa total", rel([a.masa], [b.masa])], ["f1..f3", rel(a.f, b.f)], ["masa efectiva", rel(a.mefx, b.mefx)],
    ...a.watch.map((w, j) => [`u_x ${w.nombre}`, rel(w.ux, b.watch[j].ux)] as [string, number]),
    ...a.watch.map((w, j) => [`a_abs ${w.nombre}`, rel(w.aabs, b.watch[j].aabs)] as [string, number]),
    ["envolvente |u|", rel(a.envU, b.envU)], ["fotos u (Float32)", Math.max(...a.snapU.map((s, k) => rel(s, b.snapU[k])))], ["instantes de las fotos", rel(a.snapT, b.snapT)],
    ...(a.empuje ? [["empuje: peso", rel([a.empuje.peso], [b.empuje!.peso])], ["empuje(t)", rel(a.empuje.din, b.empuje!.din)]] as [string, number][] : []),
  ];
  for (const [k, d] of filas) { const ok = d <= 1e-12; if (!ok) bad++; console.log(`  ${k.padEnd(34)} dif. relativa ${d.toExponential(2)}  ${ok ? "OK" : "DISTINTO"}`); }
  console.log(`  f = ${a.f.map((x) => x.toFixed(6)).join(" / ")} Hz (TS) · ${b.f.map((x) => x.toFixed(6)).join(" / ")} Hz (WASM)`);
}
console.log(bad ? `\nDINÁMICO WASM ≠ TS (${bad})` : "\nDINÁMICO LINEAL: WASM = TS a 1e-12"); if (bad) process.exit(1);
