// Hekatan Geotechnic · página principal. Como Hekatan Struct: calcula AL ABRIR y al mover cualquier slider,
// sin botón. Dos fuentes de modelo: la Demo04 con la MALLA EXACTA de GEO5 (referencia) y el editor .hgeo
// (márgenes + interfaces + asignación por punto, paradigma GEO5) con herramientas de dibujo sobre el
// lienzo (draw.ts) que reescriben el texto y remallan. Cada etapa es independiente (arranca de cero con
// su carga total, como GEO5): un slider recalcula solo la etapa visible.
import { montarMenus } from "./ui/menus";
import { analitico as calcAnalitico } from "./analitico/panel";
import { PLANTILLAS } from "./model/plantillas";
import { GP, t6, type GeoModel } from "./geofem/solver";
import type { WorkerOut } from "./geofem/worker";
import { SlopePlot } from "./viewer/plot";
import { FieldKind, FIELD_LABEL, FIELD_UNIT, nodalField, stressField, isStressField } from "./viewer/geo5scale";
import MANABI_ETAPAS_HGEO from "../examples/muro_manabi_etapas_mc.hgeo?raw";
import MANABI_ETAPAS_E_HGEO from "../examples/muro_manabi_etapas_mc_ebowles.hgeo?raw";
import TALUD_GWT_HGEO from "../examples/talud_gwt.hgeo?raw";
import TALUD_RU_HGEO from "../examples/talud_ru.hgeo?raw";
import TALUD_POROS_HGEO from "../examples/talud_poros_paralelo_gwt.hgeo?raw";
import MANABI_MURO_HGEO from "../examples/muro_manabi.hgeo?raw";
import { parseHgeo, serializeHgeo, terrainFromParam, remapearAlTerreno, DEMO04_HGEO, MURO_HGEO, MANABI_HGEO, SlopeDef, interfaceY, spanInterface, clampLayersToTerrain, autoAssign, wallDims, effectiveTerrain } from "./model/dsl";
import { VARIANTES, ORDEN_VARIANTES, terrenoTalud, baseGeom, paramsVariante, paramsVisibles, tramosDeTexto, tramosATexto, varianteATexto } from "./model/taludes";
import { meshSlope } from "./mesh/mesher";
import { DrawTools, Tool, regionOf } from "./viewer/draw";
import { criticalCircle, LemMethod } from "./lem/slices";
import { Pasos } from "./pasos";
import { hgeoToDxf, recetaGeo5 } from "./model/dxf";
import { parseDxf, capasDeDxf, dxfADef, type Rol, type CapaInfo, type Ent } from "./model/dxfImport";
import { actualizarMuro, engancharMuro } from "./wall/panel";
import { engancharDinamico, actualizarDinamico, dinActivo, dibujar as dibujarDinamico } from "./dyn/panel";
import { montarImportadorGeo5 } from "./import_geo5/visor";
import { montarZapata, mostrarZapata } from "./footing/panel";
import { montarMuro, mostrarMuro } from "./wall/cantilever";
import { montarTipos, elegir as elegirTipo, tipoFem, tipoLemOpts, ponerParamTipo } from "./tipos/panel";

type Stage = { name: string; fs: number; alcanzada?: number; uIni?: Float64Array; falla?: { srf: number; sig: Float64Array; epl: Float64Array; eps: Float64Array; plas: Float64Array }; desequilibrio?: { max: number; suma: number; nulo?: boolean }; geo5?: number; u: Float64Array; uel: Float64Array; steps: { srf: number; u: Float64Array }[]; seconds: number; stale?: boolean; u1?: Float64Array; sig1?: Float64Array; eps1?: Float64Array; epl1?: Float64Array; ngp?: number };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const selModel = $<HTMLSelectElement>("model"), selN = $<HTMLSelectElement>("nstages"), btn = $<HTMLButtonElement>("run");
const selStage = $<HTMLSelectElement>("stage"), selField = $<HTMLSelectElement>("field"), selStep = $<HTMLSelectElement>("step");
const inpRu = $<HTMLInputElement>("aguaRu"), txtAguaEd = $<HTMLTextAreaElement>("aguaTxtEd"), msgAgua = $("aguaMsg"), inpDef = $<HTMLInputElement>("defscale"), chkMesh = $<HTMLInputElement>("mesh"), selSurf = $<HTMLSelectElement>("surf"), selMeshMode = $<HTMLSelectElement>("meshmode"), selDefMode = $<HTMLSelectElement>("defmode"), chkAuto = $<HTMLInputElement>("auto"), chkAgua = $<HTMLInputElement>("agua");
const logEl = $<HTMLDivElement>("log"), fsEl = $<HTMLDivElement>("fs"), matsEl = $<HTMLDivElement>("mats"), hoverEl = $<HTMLDivElement>("hover");
const slidersEl = $<HTMLDivElement>("sliders");
const canvas = $<HTMLCanvasElement>("plot"), drawCanvas = $<HTMLCanvasElement>("draw");
const edWrap = $<HTMLDivElement>("editor"), edText = $<HTMLTextAreaElement>("hgeo"), edApply = $<HTMLButtonElement>("apply"), edMsg = $<HTMLDivElement>("edmsg");
const dStatus = $<HTMLDivElement>("dstatus"), dSoil = $<HTMLSelectElement>("dsoil"), dStage = $<HTMLSelectElement>("dstage");
const cmdIn = $<HTMLInputElement>("cmdin"), cmdHist = $<HTMLDivElement>("cmdhist"), cmdPrompt = $<HTMLSpanElement>("cmdprompt");

let base: GeoModel | null = null;      // modelo tal cual (fixture GEO5 o malla del DSL)
let model: GeoModel | null = null;     // base + sliders
let def: SlopeDef | null = null;       // definición del DSL (null si es la fixture)
let plot: SlopePlot | null = null;
let stages: (Stage | undefined)[] = [];
let worker: Worker | null = null;
let timer: number | undefined;
let busy = false;
const draw = new DrawTools(drawCanvas);
const pasos = new Pasos(document.querySelector("aside.panel")!, {
  apply: (d) => applyDef(d, false), tool: (t) => setTool(t as Tool), run: () => $<HTMLButtonElement>("run").click(),
  usar: (cmd) => { const i = $<HTMLInputElement>("cmdin"); i.value = cmd; i.focus(); i.select(); },
  state: draw.state, syncBar: () => draw.prompt(), info: () => edMsg.textContent ?? "",
});

// ---- sliders ----
type Slider = { id: string; label: string; min: number; max: number; step: number; value: number };
let sliders: Slider[] = [];
const sliderEl: Record<string, HTMLInputElement> = {};
// 20-nov-2026 (Jorge: «las cotas y valores deben ser editables»): el número de CADA deslizador se edita a mano. Clic en el
// número → se escribe el valor exacto → Enter (o salir del campo). El deslizador toma ESE valor sin redondearlo a su paso
// (step = any) y, si hace falta, ensancha su rango; luego avisa con input + change, igual que si se hubiera arrastrado.
document.addEventListener("click", (ev) => {
  const sp = (ev.target as HTMLElement)?.closest?.(".sl .v") as HTMLSpanElement | null;
  if (!sp || sp.isContentEditable) return;
  const rng = sp.previousElementSibling as HTMLInputElement | null; if (!rng || rng.type !== "range") return;
  const antes = sp.textContent ?? ""; sp.contentEditable = "true"; sp.focus();
  const sel = getSelection(); const rg = document.createRange(); rg.selectNodeContents(sp); sel?.removeAllRanges(); sel?.addRange(rg);
  const fin = (ok: boolean) => {
    sp.removeEventListener("keydown", tecla); sp.removeEventListener("blur", sale); sp.contentEditable = "false";
    const v = parseFloat((sp.textContent ?? "").replace(",", ".").trim());
    if (!ok || !Number.isFinite(v)) { sp.textContent = antes; return; }
    rng.step = "any"; if (v < parseFloat(rng.min)) rng.min = String(v); if (v > parseFloat(rng.max)) rng.max = String(v);
    rng.value = String(v); sp.textContent = String(v);
    rng.dispatchEvent(new Event("input", { bubbles: true })); rng.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const tecla = (e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); fin(true); } else if (e.key === "Escape") { e.preventDefault(); fin(false); } };
  const sale = () => fin(true);
  sp.addEventListener("keydown", tecla); sp.addEventListener("blur", sale);
});
const Q0 = 35, A0 = 72;   // sobrecarga y ancla de la Demo04 (kPa, kN): en la fixture las cargas nodales se escalan

function buildSliders(m: GeoModel) {
  const names = m.MATNAMES ?? m.MAT.map((_, i) => `SOIL_${i + 1}`);
  sliders = [];
  m.MAT.forEach((M, i) => {
    const sub = "₁₂₃₄₅₆₇₈₉"[i] ?? String(i + 1);
    sliders.push({ id: `phi${i}`, label: `φ${sub} [°]`, min: 0, max: 45, step: 0.1, value: M[2] });
    sliders.push({ id: `c${i}`, label: `c${sub} [kPa]`, min: 0, max: Math.max(60, 2 * M[3]), step: 0.5, value: M[3] });
    sliders.push({ id: `g${i}`, label: `γ${sub} [kN/m³]`, min: 14, max: 24, step: 0.1, value: M[4] });
  });
  if (!def) {   // solo la fixture: q y ancla escalan Fs/Fa. En el DSL las cargas se dibujan/escriben.
    sliders.push({ id: "q", label: "q [kPa]", min: 0, max: 100, step: 1, value: Q0 });
    sliders.push({ id: "A", label: "ancla [kN]", min: 0, max: 200, step: 1, value: A0 });
  }
  slidersEl.innerHTML = "";
  for (const s of sliders) {
    const row = document.createElement("div"); row.className = "sl";
    row.innerHTML = `<span class="n">${s.label}</span><input type="range" id="sl_${s.id}" min="${s.min}" max="${s.max}" step="${s.step}" value="${s.value}"><span class="v" id="sv_${s.id}">${s.value}</span>`;
    slidersEl.appendChild(row);
    const inp = row.querySelector("input") as HTMLInputElement; sliderEl[s.id] = inp;
    inp.addEventListener("input", () => {
      $<HTMLSpanElement>("sv_" + s.id).textContent = inp.value;
      inp.dataset.movido = "1";
      for (const st of stages) if (st) st.stale = true;          // todo lo calculado ya no vale
      if (chkAuto.checked) { clearTimeout(timer); timer = window.setTimeout(() => run([visibleStage()]), 250); }
    });
  }
  matsEl.innerHTML = names.map((n, i) => `<b>${n}</b>: E=${m.MAT[i][0]} kPa · ν=${m.MAT[i][1]}`).join(" · ")
    + `<br>${m.X.length} nudos · ${m.ELE.length} T6 · ${m.FIXED.length} gdl fijos`;
  buildGeomSliders();
}

// ---- sliders GEOMÉTRICOS (terreno paramétrico `talud …`): cambian la geometría → remallan → recalculan ----
let gtimer: number | undefined;
let geomSliding = false;
let analitico = false;   // método analítico activo: la gráfica muestra el talud (sin color map de FEM) y el círculo de falla   // mientras se arrastra un slider geométrico no se reconstruye el panel (el elemento bajo el ratón no se sustituye)
function buildGeomSliders() {
  const g = $<HTMLDivElement>("gsliders");
  if (geomSliding && g.children.length) return;
  g.innerHTML = "";
  if (!def) {   // malla importada de GEO5 (fija): se enseñan YA los sliders de su gemelo .hgeo; al mover uno se pasa al .hgeo (malla propia)
    if (selModel.value === "hgeo") return;
    const twin = parseHgeo(DEMO04_HGEO, { draft: true });
    if (twin.param) buildParamSliders(g, twin.param, () => { if (!def) { geomSliding = true; selModel.value = "hgeo"; edWrap.hidden = false; edText.value = DEMO04_HGEO; applyHgeo(); } return def; });
    const nota = document.createElement("div"); nota.className = "mats"; nota.textContent = "malla exacta de GEO5: al mover un slider de geometría se pasa al mismo talud con malla propia (.hgeo)"; g.appendChild(nota);
    return;
  }
  if (!def.param) { buildDrawnSliders(g); buildLayerSliders(g); buildWallSliders(g); buildLoadSliders(g); return; }
  buildTipoSelector(g);
  buildVarianteSliders(g, def);
  cabecera(g, "talud base (por ángulo y altura)");
  buildParamSliders(g, def.param, () => def);
  buildLayerSliders(g);
  buildWallSliders(g);
  buildLoadSliders(g);
}
const cabecera = (g: HTMLElement, t: string) => { const h = document.createElement("div"); h.className = "sl"; h.style.display = "block"; h.style.color = "var(--oro)"; h.style.fontWeight = "600"; h.style.marginTop = "6px"; h.textContent = t; g.appendChild(h); };
/** terreno = talud base (`param`) + variante; se redibuja en vivo (fantasma del base en gris) y se remalla al soltar */
function rehacerTerreno(d: SlopeDef) { d.interfaces[0] = terrenoTalud(d.param!, d.variante, d.margins!.xmin, d.margins!.xmax); }
function fantasma(d: SlopeDef | null) { draw.ghost = d?.param && d.variante && d.variante.id !== "clasico" && d.margins ? terrainFromParam(d.param, d.margins.xmin, d.margins.xmax) : null; }
// FS por talud: firma de la línea `talud …` (+ estratos y suelos) → FS por etapa. La tabla compara la variante con SU talud base.
const fsMemo = new Map<string, number[]>();
const firmaBase = (d: SlopeDef) => { const q = d.param!; return [q.xpie, q.zpie, q.H, q.beta, q.corona, q.zfin, q.beta2, q.bermas ?? 0, q.berma ?? 0].map((v) => +v.toFixed(3)).join(",") + "|" + d.interfaces.slice(1).map((it) => it.map((p) => p.join(",")).join(" ")).join("|") + "|" + d.soils.map((s) => [s.phi, s.c, s.gamma].join(",")).join(";") + "|" + d.stages.map((st) => st.surcharges.map((q) => q.q).join(",") + "/" + st.anchors.map((a) => a.F).join(",")).join(";"); };
const firma = (d: SlopeDef) => firmaBase(d) + "#" + varianteATexto(d.variante);
/** TIPOS = VARIANTES DEL MISMO TALUD (src/model/taludes.ts): el talud base no cambia; cada tipo lo modifica (berma insertada, dos
 *  pendientes, cara curva, relleno, cuneta, por tramos, por puntos). Pie, cresta, H, estratos, agua y cargas se conservan. */
function buildTipoSelector(g: HTMLDivElement) {
  const d = def; if (!d?.param) return;
  const actual = d.variante?.id ?? "clasico";
  const row = document.createElement("div"); row.className = "sl";
  row.innerHTML = `<span class="n">tipo (variante del talud)</span><select id="tipoTalud" style="flex:1;min-width:0">` +
    ORDEN_VARIANTES.map((id) => `<option value="${id}" title="${VARIANTES[id].descripcion}">${VARIANTES[id].nombre}</option>`).join("") + `</select>`;
  g.appendChild(row);
  const sel = row.querySelector("select") as HTMLSelectElement; sel.value = actual;
  sel.addEventListener("change", () => cambiarTipoTalud(sel.value));
  const nota = document.createElement("div"); nota.className = "mats"; nota.id = "tipoNota";
  nota.textContent = `${VARIANTES[actual].descripcion} · conserva: ${VARIANTES[actual].conserva}`;
  g.appendChild(nota);
  const tab = document.createElement("div"); tab.id = "varTabla"; tab.className = "mats"; g.appendChild(tab); tablaVariante();
  const fila = document.createElement("div"); fila.className = "sl";
  fila.innerHTML = `<button id="varDxf" class="tb" style="width:100%" title="toma SOLO la capa del terreno del DXF; estratos, suelos, agua y cargas quedan">perfil desde DXF…</button><input type="file" id="varDxfFile" accept=".dxf" hidden>`;
  g.appendChild(fila);
  const fi = fila.querySelector<HTMLInputElement>("#varDxfFile")!;
  fila.querySelector<HTMLButtonElement>("#varDxf")!.onclick = () => fi.click();
  fi.onchange = async () => { const f = fi.files?.[0]; if (f) perfilDesdeDxf(await f.text(), f.name); fi.value = ""; };
}
/** IMPORTAR DXF como REEMPLAZO DEL PERFIL: solo la capa del terreno (rol «terreno» propuesto por capasDeDxf) pasa a la variante «por
 *  puntos»; estratos, suelos, asignación, agua, cargas y márgenes del modelo se quedan (las asignaciones se re-mapean). */
function perfilDesdeDxf(texto: string, nombre: string) {
  const d = def; if (!d?.param || !d.margins) { dStatus.textContent = "el perfil DXF se aplica sobre un talud paramétrico (`talud …`)"; return; }
  try {
    const ents = parseDxf(texto), capas = capasDeDxf(ents); if (!capas.some((c) => c.rol === "terreno")) throw new Error("el DXF no tiene una capa de terreno reconocible");
    const terr = dxfADef(ents, capas, nombre).def.interfaces[0];
    const antes = d.interfaces[0].map((p) => [p[0], p[1]] as [number, number]);
    d.variante = { id: "puntos", p: {}, pts: spanInterface(terr, d.margins.xmin, d.margins.xmax), origen: "DXF " + nombre };
    rehacerTerreno(d); const av = remapearAlTerreno(d, antes);
    for (const st of d.stages) delete st.geo5;
    dStatus.textContent = `perfil del DXF «${nombre}» (${terr.length} puntos) sobre el mismo modelo` + (av.length ? " · " + av.join(" · ") : "");
    applyDef(d, false, [visibleStage()]);
  } catch (e) { dStatus.textContent = "✖ " + (e as Error).message; }
}
(window as unknown as { __perfilDxf: (t: string, n?: string) => void }).__perfilDxf = (t, n = "perfil") => perfilDesdeDxf(t, n);
(window as unknown as { __talud: () => unknown }).__talud = () => (def?.param ? { param: { ...def.param }, variante: def.variante ? JSON.parse(JSON.stringify(def.variante)) : null, terreno: def.interfaces[0].map((p) => [p[0], p[1]]), interfaces: def.interfaces.slice(1), assign: def.assign.map((a) => ({ soil: a.soil, p: [...a.p] })), base: def.margins ? terrainFromParam(def.param, def.margins.xmin, def.margins.xmax) : null, ghost: draw.ghost } : null);
/** tabla: lo que se conserva del base (H, x pie, x cresta) + parámetros de la variante + FS base vs variante (etapa visible) */
function tablaVariante() {
  const el = document.getElementById("varTabla"), d = def; if (!el || !d?.param || !d.margins) return;
  const b = baseGeom(d.param, d.margins.xmin, d.margins.xmax), v = d.variante, f = (x: number) => (Math.round(x * 100) / 100).toString();
  const si = visibleStage(), fb = fsMemo.get(firmaBase(d) + "#")?.[si], hayVar = !!v && v.id !== "clasico", fv = hayVar ? fsMemo.get(firma(d))?.[si] : fb;
  const pv = v && hayVar ? (v.id === "puntos" ? `${v.pts?.length ?? 0} puntos${v.origen ? " (" + v.origen + ")" : ""}` : v.id === "tramos" ? tramosATexto(v.tramos ?? []) : paramsVisibles(v.id, v.p).map((q) => `${q.key}=${f(v.p[q.key])}`).join(" · ")) : "—";
  el.innerHTML = `<table style="width:100%;border-collapse:collapse"><tr><th style="text-align:left;padding-right:6px">base</th><td>H=${f(b.H)} m · x pie=${f(b.pie[0])} · x cresta=${f(b.cresta[0])} · β=${f(d.param.beta)}°</td></tr>` +
    `<tr><th style="text-align:left">variante</th><td>${VARIANTES[v?.id ?? "clasico"].nombre}: ${pv}</td></tr>` +
    `<tr><th style="text-align:left">FS et. ${si + 1}</th><td id="varFs">base ${fb !== undefined ? fb.toFixed(4) : "—"} · variante ${fv !== undefined ? fv.toFixed(4) : "—"}${fb !== undefined && fv !== undefined && hayVar ? ` · Δ ${(100 * (fv / fb - 1)).toFixed(1)} %` : ""}</td></tr></table>`;
}
function cambiarTipoTalud(id: string) {
  const d = def; if (!d?.margins || !d.param) return;
  const m = d.margins, antes = d.interfaces[0].map((p) => [p[0], p[1]] as [number, number]), b = baseGeom(d.param, m.xmin, m.xmax);
  if (id === "clasico") delete d.variante;
  else if (id === "puntos") d.variante = { id, p: {}, pts: antes.map((p) => [p[0], p[1]] as [number, number]) };
  else if (id === "tramos") d.variante = { id, p: {}, tramos: [{ ang: Math.min(d.param.beta + 12, 80), dz: Math.round(b.H * 50) / 100 }, { ang: Math.max(d.param.beta - 8, 10), dz: Math.round(b.H * 50) / 100 }] };
  else d.variante = { id, p: paramsVariante(id, b) };
  rehacerTerreno(d);
  const av = remapearAlTerreno(d, antes); dStatus.textContent = av.join(" · ");
  for (const st of d.stages) delete st.geo5;   // la referencia GEO5 es del talud escrito
  applyDef(d, false, [visibleStage()]);
}
/** Parámetros de la variante elegida (sliders con vista previa en vivo sobre el fantasma del base) o, en «puntos» y «tramos», su tabla */
function buildVarianteSliders(g: HTMLDivElement, d: SlopeDef) {
  const v = d.variante; if (!v || v.id === "clasico") return;
  cabecera(g, `variante: ${VARIANTES[v.id].nombre}`);
  const vivo = () => {
    const antes = d.interfaces[0].map((p) => [p[0], p[1]] as [number, number]);
    rehacerTerreno(d); remapearAlTerreno(d, antes);
    for (const st of d.stages) delete st.geo5;
    fantasma(d); draw.showGeom = true; draw.setDef(d); draw.render(); tablaVariante();
    clearTimeout(gtimer); gtimer = window.setTimeout(() => applyDef(d, false, [visibleStage()]), 300);
  };
  const texto = (idTa: string, val: string, ayuda: string, leer: (t: string) => void) => {
    const row = document.createElement("div"); row.className = "sl"; row.style.display = "block";
    row.innerHTML = `<textarea id="${idTa}" rows="6" spellcheck="false" style="width:100%;font:12px Consolas,monospace;background:#151517;color:#e8e8e8;border:1px solid #444;border-radius:4px">${val}</textarea><div class="mats">${ayuda}</div><button id="${idTa}Ok" class="tb">aplicar</button> <span id="${idTa}Msg" class="mats"></span>`;
    g.appendChild(row);
    row.querySelector<HTMLButtonElement>(`#${idTa}Ok`)!.onclick = () => {
      const msg = row.querySelector<HTMLSpanElement>(`#${idTa}Msg`)!;
      try { leer(row.querySelector<HTMLTextAreaElement>("textarea")!.value); vivo(); draw.showGeom = false; msg.textContent = "✓"; } catch (e) { msg.textContent = "✖ " + (e as Error).message; }
    };
  };
  if (v.id === "puntos") {
    texto("varPts", (v.pts ?? []).map((p) => `${+p[0].toFixed(3)},${+p[1].toFixed(3)}`).join("\n"), "un punto x,z por línea (de margen a margen). También: herramienta «mover» y arrastrar los vértices del terreno.", (t) => {
      const pts = t.split(/[\n;]/).map((l) => l.trim()).filter(Boolean).map((l) => { const [x, z] = l.split(/[,\s]+/).map(Number); if (!Number.isFinite(x) || !Number.isFinite(z)) throw new Error(`punto inválido «${l}»`); return [x, z] as [number, number]; });
      if (pts.length < 2) throw new Error("hacen falta 2 puntos o más"); v.pts = pts; delete v.origen;
    });
  } else if (v.id === "tramos") {
    texto("varTr", (v.tramos ?? []).map((t) => (t.hv !== undefined ? `${t.hv}h/${t.dz}` : `${t.ang}/${t.dz}`)).join("\n"), "un tramo por línea desde el pie: ángulo°/Δz (40/2) o pendiente H:V como nh/Δz (1.5h/2). Lo que falte hasta H cierra recto a la cresta.", (t) => { v.tramos = tramosDeTexto(t); });
  }
  const b = baseGeom(d.param!, d.margins!.xmin, d.margins!.xmax);
  for (const r of paramsVisibles(v.id, v.p)) {
    const row = document.createElement("div"); row.className = "sl";
    const v0 = v.p[r.key], mx = r.maxBase ? Math.min(r.max, r.maxBase(b)) : r.max;
    row.innerHTML = `<span class="n">${r.label}${r.unit ? ` [${r.unit}]` : ""}</span><input type="range" id="gs_${r.key}" min="${r.min}" max="${mx}" step="${r.step}" value="${v0}"><span class="v" id="gv_${r.key}">${v0}</span>`;
    g.appendChild(row);
    const inp = row.querySelector("input") as HTMLInputElement;
    inp.addEventListener("input", () => {
      $<HTMLSpanElement>("gv_" + r.key).textContent = inp.value; geomSliding = true;
      v.p[r.key] = parseFloat(inp.value); VARIANTES[v.id].ajustar?.(b, v.p, r.key);
      vivo();
    });
    inp.addEventListener("change", () => { geomSliding = false; draw.showGeom = false; draw.render(); window.setTimeout(buildGeomSliders, 350); });
  }
}
/** Sliders del talud PARAMÉTRICO (`talud H= beta= corona= xpie=`). `ensure()` devuelve el def a modificar (en la fixture Demo04
 *  primero cambia al gemelo .hgeo). Mientras se arrastra, las líneas se mueven en vivo (draw.showGeom); al soltar, remalla y recalcula. */
function buildParamSliders(g: HTMLDivElement, pm: NonNullable<SlopeDef["param"]>, ensure: () => SlopeDef | null) {
  const rows: { key: keyof typeof pm; label: string; min: number; max: number; step: number }[] = [
    { key: "H", label: "altura H [m]", min: 1, max: 30, step: 0.1 },
    { key: "beta", label: "talud β [°]", min: 10, max: 75, step: 0.5 },
    { key: "bermas", label: "n.º de bermas", min: 0, max: 4, step: 1 },
    { key: "berma", label: "ancho de berma [m]", min: 0, max: 8, step: 0.25 },
    { key: "corona", label: "corona [m]", min: 0, max: 20, step: 0.5 },
    { key: "beta2", label: "contratalud β₂ [°]", min: 5, max: 75, step: 0.5 },
    { key: "zfin", label: "cota tras el contratalud [m]", min: pm.zpie - 5, max: pm.zpie + 30, step: 0.1 },
    { key: "xpie", label: "x pie [m]", min: 2, max: 25, step: 0.5 },
  ];
  for (const r of rows) {
    const row = document.createElement("div"); row.className = "sl";
    const v0 = pm[r.key] ?? 0;
    row.innerHTML = `<span class="n">${r.label}</span><input type="range" id="gs_${r.key}" min="${r.min}" max="${r.max}" step="${r.step}" value="${v0}"><span class="v" id="gv_${r.key}">${v0}</span>`;
    g.appendChild(row);
    const inp = row.querySelector("input") as HTMLInputElement;
    inp.addEventListener("input", () => {
      $<HTMLSpanElement>("gv_" + r.key).textContent = inp.value;
      const d = ensure(); if (!d?.param) return;
      geomSliding = true;
      d.param[r.key] = parseFloat(inp.value);
      rehacerTerreno(d); fantasma(d); tablaVariante();
      for (const st of d.stages) delete st.geo5;   // geometría distinta de la escrita: la referencia GEO5 ya no vale
      draw.showGeom = true; draw.setDef(d); draw.render();
      clearTimeout(gtimer); gtimer = window.setTimeout(() => applyDef(d, false, [visibleStage()]), 300);
    });
    inp.addEventListener("change", () => { geomSliding = false; draw.showGeom = false; draw.render(); window.setTimeout(buildGeomSliders, 350); });
  }
}
/** ESTRATOS: un slider por interfaz de suelo (no el terreno) que la sube o la baja ENTERA. El recorrido se limita para que
 *  no cruce el terreno, las otras interfaces ni los puntos de `asignar` (si cruzara uno, cambiaría el número de región
 *  del punto y el suelo de las regiones se intercambiaría: la asignación de GEO5 va por «interfaces por encima»). */
function buildLayerSliders(g: HTMLDivElement) {
  const d = def; if (!d || d.interfaces.length < 2 || !d.margins) return;
  const h = document.createElement("div"); h.className = "sl"; h.style.display = "block"; h.style.color = "var(--oro)"; h.style.fontWeight = "600"; h.style.marginTop = "6px";
  h.textContent = "estratos (subir / bajar la interfaz)"; g.appendChild(h);
  for (let k = 1; k < d.interfaces.length; k++) {
    const it0 = d.interfaces[k].map((p) => [p[0], p[1]] as [number, number]);
    // cuánto puede subir (lim+) o bajar (lim−) sin tocar otra línea ni un punto de asignación (margen 0.10 m)
    let up = 50, dn = 50;
    const xs = [...new Set(d.interfaces.flat().map((p) => p[0]).concat(d.assign.map((a) => a.p[0])))].filter((x) => x >= it0[0][0] && x <= it0[it0.length - 1][0]);
    for (const x of xs) {
      const y0 = interfaceY(it0, x);
      d.interfaces.forEach((o, j) => { if (j === k || x < o[0][0] || x > o[o.length - 1][0]) return; const yo = interfaceY(o, x); if (yo > y0) up = Math.min(up, yo - y0 - 0.1); else dn = Math.min(dn, y0 - yo - 0.1); });
    }
    for (const a of d.assign) { if (a.p[0] < it0[0][0] || a.p[0] > it0[it0.length - 1][0]) continue; const y0 = interfaceY(it0, a.p[0]); if (a.p[1] > y0) up = Math.min(up, a.p[1] - y0 - 0.1); else dn = Math.min(dn, y0 - a.p[1] - 0.1); }
    dn = Math.min(dn, Math.max(0, it0.reduce((m, p) => Math.min(m, p[1]), 1e9) - d.margins.bottom - 0.5));
    up = Math.max(0, up); dn = Math.max(0, dn);
    const key = `estrato${k}`;
    const row = document.createElement("div"); row.className = "sl";
    row.innerHTML = `<span class="n">interfaz ${k + 1}: desplazar [m]</span><input type="range" id="gs_${key}" min="${(-dn).toFixed(2)}" max="${up.toFixed(2)}" step="0.05" value="0"><span class="v" id="gv_${key}">0</span>`;
    g.appendChild(row);
    const inp = row.querySelector("input") as HTMLInputElement;
    inp.addEventListener("input", () => {
      const dz = parseFloat(inp.value); geomSliding = true; $<HTMLSpanElement>("gv_" + key).textContent = dz.toFixed(2);
      d.interfaces[k] = it0.map((p) => [p[0], p[1] + dz] as [number, number]);
      for (const st of d.stages) delete st.geo5;
      draw.showGeom = true; draw.setDef(d); draw.render();
      clearTimeout(gtimer); gtimer = window.setTimeout(() => applyDef(d, false, [visibleStage()]), 300);
    });
    inp.addEventListener("change", () => { geomSliding = false; draw.showGeom = false; draw.render(); window.setTimeout(buildGeomSliders, 350); });
  }
}
/** MUROS del modelo (Rigid body): x del fuste, altura vista H y las dimensiones de la sección (fuste, zapata,
 *  dedo, talón). Mover uno rehace el terreno efectivo (cara vista + relleno retenido), remalla y recalcula. */
function buildWallSliders(g: HTMLDivElement) {
  const d = def; if (!d?.walls?.length || !d.margins) return;
  const m = d.margins;
  d.walls.forEach((w, i) => {
    const h = document.createElement("div"); h.className = "sl"; h.style.display = "block"; h.style.color = "var(--oro)"; h.style.fontWeight = "600"; h.style.marginTop = "6px";
    h.textContent = `muro ${i + 1} · ${w.soil} (rígido)`; g.appendChild(h);
    const rows: { key: keyof typeof w.pm; label: string; min: number; max: number; step: number }[] = [
      { key: "x", label: "x cara vista [m]", min: m.xmin + 1, max: m.xmax - 1, step: 0.1 },
      { key: "H", label: "altura H [m]", min: 1, max: 12, step: 0.1 },
      { key: "fuste", label: "fuste [m]", min: 0.2, max: 1.5, step: 0.05 },
      { key: "zapata", label: "zapata [m]", min: 0.2, max: 1.5, step: 0.05 },
      { key: "dedo", label: "dedo (puntera) [m]", min: 0, max: 4, step: 0.1 },
      { key: "talon", label: "talón [m]", min: 0, max: 6, step: 0.1 },
      { key: "emp", label: "base bajo el terreno [m]", min: 0.3, max: 4, step: 0.1 },
    ];
    for (const r of rows) {
      const key = `w${i}_${r.key}`;
      const row = document.createElement("div"); row.className = "sl";
      row.innerHTML = `<span class="n">${r.label}</span><input type="range" id="gs_${key}" min="${r.min}" max="${r.max}" step="${r.step}" value="${w.pm[r.key]}"><span class="v" id="gv_${key}">${w.pm[r.key]}</span>`;
      g.appendChild(row);
      const inp = row.querySelector("input") as HTMLInputElement;
      inp.addEventListener("input", () => {
        geomSliding = true; $<HTMLSpanElement>("gv_" + key).textContent = inp.value; w.pm[r.key] = parseFloat(inp.value);
        for (const st of d.stages) delete st.geo5;
        draw.showGeom = true; draw.setDef(d); draw.render();
        clearTimeout(gtimer); gtimer = window.setTimeout(() => applyDef(d, false, [visibleStage()]), 300);
      });
      inp.addEventListener("change", () => { geomSliding = false; draw.showGeom = false; draw.render(); window.setTimeout(buildGeomSliders, 350); });
    }
  });
}
/** CARGAS de cada etapa del modelo .hgeo: q de cada sobrecarga, F y ángulo de cada ancla. Reescriben el .hgeo y recalculan
 *  la etapa visible (Jorge: "¿y los parámetros de valor de carga?"). En la fixture Demo04 esas cargas ya tienen sus sliders q/ancla. */
function buildLoadSliders(g: HTMLDivElement) {
  const d = def; if (!d) return;
  const rows: { key: string; label: string; min: number; max: number; step: number; val: number; set: (v: number) => void }[] = [];
  d.stages.forEach((st, i) => {
    st.surcharges.forEach((sc, j) => rows.push({ key: `q${i}_${j}`, label: `q etapa ${i + 1}${st.surcharges.length > 1 ? "." + (j + 1) : ""} [kPa]`, min: 0, max: Math.max(100, 2 * sc.q), step: 1, val: sc.q, set: (v) => { sc.q = v; } }));
    st.anchors.forEach((an, j) => {
      rows.push({ key: `F${i}_${j}`, label: `F ancla ${i + 1}${st.anchors.length > 1 ? "." + (j + 1) : ""} [kN]`, min: 0, max: Math.max(200, 2 * an.F), step: 1, val: an.F, set: (v) => { an.F = v; } });
      rows.push({ key: `ang${i}_${j}`, label: `áng. ancla ${i + 1}${st.anchors.length > 1 ? "." + (j + 1) : ""} [°]`, min: -60, max: 60, step: 1, val: an.ang, set: (v) => { an.ang = v; } });
    });
  });
  if (!rows.length) return;
  const h = document.createElement("div"); h.className = "sl"; h.style.display = "block"; h.style.color = "var(--oro)"; h.style.fontWeight = "600"; h.style.marginTop = "6px"; h.textContent = "cargas (por etapa)"; g.appendChild(h);
  for (const r of rows) {
    const row = document.createElement("div"); row.className = "sl";
    row.innerHTML = `<span class="n">${r.label}</span><input type="range" id="gs_${r.key}" min="${r.min}" max="${r.max}" step="${r.step}" value="${r.val}"><span class="v" id="gv_${r.key}">${r.val}</span>`;
    g.appendChild(row);
    const inp = row.querySelector("input") as HTMLInputElement;
    inp.addEventListener("input", () => {
      geomSliding = true; $<HTMLSpanElement>("gv_" + r.key).textContent = inp.value; r.set(parseFloat(inp.value));
      for (const st of d.stages) delete st.geo5;
      clearTimeout(gtimer); gtimer = window.setTimeout(() => applyDef(d, false, [visibleStage()]), 300);
    });
    inp.addEventListener("change", () => { geomSliding = false; window.setTimeout(buildGeomSliders, 350); });
  }
}
/** Talud DIBUJADO (sin `talud …`): también tiene parámetros. Un slider por coordenada de cada vértice del terreno
 *  (x acotada entre sus vecinos, z entre el fondo y el techo) y uno de subir/bajar cada capa. Mueven la geometría
 *  → reescriben el .hgeo → remallan → recalculan la etapa visible, igual que los sliders del talud paramétrico. */
function buildDrawnSliders(g: HTMLDivElement) {
  if (!def?.margins || !def.interfaces[0]?.length) return;
  const d = def, m = def.margins, ter = d.interfaces[0];
  const zTop = Math.max(...ter.map((p) => p[1])) + 6, zBot = m.bottom + 0.5;
  const head = (t: string) => { const h = document.createElement("div"); h.className = "sl"; h.style.display = "block"; h.style.color = "var(--oro)"; h.style.fontWeight = "600"; h.style.marginTop = "6px"; h.textContent = t; g.appendChild(h); };
  const push = (key: string, label: string, min: number, max: number, step: number, val: number, onInput: (v: number) => void) => {
    const row = document.createElement("div"); row.className = "sl";
    row.innerHTML = `<span class="n">${label}</span><input type="range" id="gs_${key}" min="${min}" max="${max}" step="${step}" value="${val}"><span class="v" id="gv_${key}">${val}</span>`;
    g.appendChild(row);
    const inp = row.querySelector("input") as HTMLInputElement;
    inp.addEventListener("input", () => {
      geomSliding = true; $<HTMLSpanElement>("gv_" + key).textContent = inp.value; onInput(parseFloat(inp.value));
      for (const st of d.stages) delete st.geo5;
      draw.showGeom = true; draw.render();
      clearTimeout(gtimer); gtimer = window.setTimeout(() => applyDef(d, false, [visibleStage()]), 300);
    });
    inp.addEventListener("change", () => { geomSliding = false; draw.showGeom = false; draw.render(); window.setTimeout(buildGeomSliders, 350); });   // suelto el ratón: cotas nuevas
  };
  head("terreno (puntos)");
  ter.forEach((p, k) => {
    if (k > 0 && k < ter.length - 1) push(`x${k}`, `P${k + 1} x [m]`, ter[k - 1][0], ter[k + 1][0], 0.1, p[0], (v) => { ter[k][0] = v; });
    push(`z${k}`, `P${k + 1} z [m]`, zBot, zTop, 0.1, p[1], (v) => { ter[k][1] = v; });
  });
  // caras inclinadas del terreno: ángulo β y altura H (lo que se parametriza en un talud). β mueve en x el vértice alto de la
  // cara (H/tanβ desde el pie); H sube o baja ese vértice y todos los que siguen (la corona entera), como en `talud H=…`.
  const caras = ter.slice(0, -1).map((p, k) => ({ k, dx: ter[k + 1][0] - p[0], dz: ter[k + 1][1] - p[1] })).filter((c) => c.dx > 0.05 && Math.abs(c.dz) > 0.3);
  if (caras.length) head("talud (caras inclinadas)");
  caras.forEach(({ k, dx, dz }, n) => {
    const sub = "₁₂₃₄₅₆₇₈₉"[n] ?? String(n + 1), H = Math.abs(dz), beta = Math.atan2(H, dx) * 180 / Math.PI;
    const xmin = ter[k][0] + 0.3, xmax = k + 2 < ter.length ? ter[k + 2][0] - 0.3 : m.xmax;
    push(`beta${n}`, `β${sub} [°]`, 5, 85, 0.5, Math.round(beta * 10) / 10, (v) => { ter[k + 1][0] = Math.min(xmax, Math.max(xmin, ter[k][0] + H / Math.tan(v * Math.PI / 180))); });
    const z0 = ter.slice(k + 1).map((p) => p[1]);
    push(`H${n}`, `H${sub} [m]`, 0.5, zTop - zBot - 1, 0.1, Math.round(H * 10) / 10, (v) => { const dzn = Math.sign(dz) * (v - H); for (let j = k + 1; j < ter.length; j++) ter[j][1] = Math.min(zTop, Math.max(zBot, z0[j - k - 1] + dzn)); });
  });
  if (d.interfaces.length > 1) head("capas (cota del techo en el centro)");
  const xmid = (m.xmin + m.xmax) / 2;
  const yAt = (it: number, x: number) => interfaceY(spanInterface(d.interfaces[it], m.xmin, m.xmax), x);
  for (let i = 1; i < d.interfaces.length; i++) {
    const base = d.interfaces[i].map((p) => [p[0], p[1]] as [number, number]);
    const z0 = yAt(i, xmid);
    // los puntos de asignación que están en la región de ESTA capa (bajo la interfaz i y sobre la i+1) la acompañan
    // los puntos de asignación de ESTA capa guardan su posición RELATIVA (fracción del espesor): así acompañan a la capa,
    // nunca salen de ella y al devolver el slider vuelven exactos (antes se recortaba el valor y la vuelta quedaba desplazada)
    const botAt = (x: number) => (i + 1 < d.interfaces.length ? yAt(i + 1, x) : m.bottom);
    const mine = d.assign.filter((a) => regionOf(d, a.p) === i + 1).map((a) => {
      const top = yAt(i, a.p[0]), bot = botAt(a.p[0]);
      return { a, t: top > bot ? (a.p[1] - bot) / (top - bot) : 0.5, z: a.p[1] };
    });
    push(`dz${i}`, `${d.soils[i]?.name ?? "capa " + (i + 1)} techo z [m]`, zBot, zTop, 0.1, Math.round(z0 * 10) / 10, (v) => {
      const dz = v - z0;
      d.interfaces[i].forEach((p, k) => { p[1] = base[k][1] + dz; });
      for (const { a, t, z } of mine) {
        const top = yAt(i, a.p[0]), bot = botAt(a.p[0]);
        a.p[1] = dz === 0 ? z : bot + t * (top - bot);   // sin redondear aquí: el .hgeo ya redondea a mm al escribirse
      }
    });
  }
}

const visibleStage = () => Math.min(parseInt(selStage.value || "0"), parseInt(selN.value) - 1, (base?.stages.length ?? 1) - 1);

/** Modelo con los sliders aplicados. Con todo en el valor base es el modelo exacto (gravedad de GEO5 en la fixture). */
function currentModel(): GeoModel {
  // 25-nov-2026: el valor EXACTO del modelo mientras no se mueva el slider (antes el slider recortaba φ=0 a su mínimo 5° y
  // redondeaba c al paso 0.5: la arcilla de Serquén φ=0 se calculaba con φ=5° y «aguantaba» por encima de Prandtl).
  const v = (id: string) => { const s = sliders.find((x) => x.id === id); return s && !sliderEl[id].dataset.movido ? s.value : parseFloat(sliderEl[id].value); };
  const b = base!;
  const MAT = b.MAT.map((r, i) => { const r2 = r.slice(); r2[2] = v(`phi${i}`); r2[3] = v(`c${i}`); r2[4] = v(`g${i}`); return r2; });
  const gammaChanged = MAT.some((r, i) => r[4] !== b.MAT[i][4]);
  const isBase = sliders.every((s) => v(s.id) === s.value);
  const st = b.stages.map((x) => ({ ...x, geo5: isBase ? x.geo5 : undefined }));   // la referencia GEO5 solo vale con los valores del modelo
  const out: GeoModel = { ...b, MAT, stages: st, recomputeGravity: b.recomputeGravity || gammaChanged, ...(b.agua && !chkAgua.checked ? { agua: undefined } : b.agua?.ru !== undefined ? { agua: { ...b.agua, ru: parseFloat(inpRu.value) } } : {}) };
  if (!def) { const q = v("q") / Q0, A = v("A") / A0; out.Fs = b.Fs.map((x) => x * q); out.Fa = b.Fa.map((x) => x * A); }
  return out;
}

function setBase(m: GeoModel, only?: number[]) {
  base = m; model = m;
  if (!plot) {
    plot = new SlopePlot(canvas, m);
    plot.dark = new URLSearchParams(location.search).get("tema") === "oscuro";   // ?tema=oscuro → gráfica fondo negro (vídeos)
    if (plot.dark) { plot.k = 3; draw.k = 3; for (const c of [canvas, drawCanvas]) { c.width = 2360; c.height = 1400; } }   // lienzo 2x y textos 3x (=1.5x relativos): en el vídeo la gráfica baja a ~700 px de ancho
  } else plot.setMesh(m);
  plot.hover = ({ x, z, v }) => { if (!draw.active) hoverEl.textContent = v === null ? "" : `x = ${x.toFixed(2)} m   z = ${z.toFixed(2)} m   ${FIELD_LABEL[selField.value as FieldKind]} = ${v.toFixed(2)} ${FIELD_UNIT[selField.value as FieldKind]}`; };
  $("aguaRow").hidden = !m.agua; chkAgua.checked = true;   // casilla de agua solo si el modelo trae `agua gwt …` / `agua ru=` / `agua poros …`
  $("aguaTxt").textContent = !m.agua ? "" : m.agua.ru !== undefined ? "coeficiente Ru (u = Ru·σv)" : m.agua.poros?.length ? "presión de poros (isolíneas)" : "nivel freático (GWT)";
  $("aguaEd").hidden = !m.agua || m.agua.ru !== undefined; msgAgua.textContent = ""; if (m.agua && m.agua.ru === undefined) txtAguaEd.value = aguaATexto(m.agua);   // Ru se edita con su campo
  $("ruBox").hidden = m.agua?.ru === undefined; if (m.agua?.ru !== undefined) inpRu.value = String(m.agua.ru);
  buildSliders(m);
  stages = []; fsEl.innerHTML = "";
  selN.innerHTML = m.stages.map((_, i) => `<option value="${i + 1}">${i + 1}</option>`).reverse().join("");
  selN.value = String(m.stages.length);
  selStage.innerHTML = m.stages.map((s, i) => `<option value="${i}">${s.name}</option>`).join("");
  buildStageTabs();
  if (!only) { selStage.value = "0"; reajustarEscala(); } selStep.innerHTML = "";
  dStage.innerHTML = m.stages.map((s, i) => `<option value="${i}">${s.name}</option>`).join("");
  plot.draw({ field: "dx", vals: new Float64Array(m.X.length), title: m.name || "", stage: 0, showMesh: true });
  draw.setMap(plot.mapping());
  if (only) { selStage.value = String(only[0]); for (const i of m.stages.keys()) if (!only.includes(i)) stages[i] = undefined; }
  actualizarDinamico();
  run(only ?? m.stages.map((_, i) => i));   // como Struct: calcula al abrir / al aplicar (un slider geométrico: solo la etapa visible)
}

async function loadFixture(url: string) {
  const baseUrl = import.meta.env.BASE_URL || "./";
  const m = (await (await fetch(baseUrl + url)).json()) as GeoModel;
  def = null; edWrap.hidden = true; pasos.actualizar(null); actualizarMuro(null); setTool("ver"); draw.setDef({ outline: [], soils: [], layers: [], h: 1, stages: [], interfaces: [], lines: [], assign: [], walls: [], comments: [] });
  setBase(m);
}

const AVISO_KH = "⚠ FS con sismo kh: no verificado contra benchmarks (docs/VALIDACION.md); la carga kh·γ sí";
function applyDef(d: SlopeDef, fromText: boolean, only?: number[]) {
  { const su = d.soils.filter((s) => !s.rigido && !(d.walls ?? []).some((w) => w.soil === s.name)), mc = su.filter((s) => s.modelo === "mc").length;          // el selector muestra la ley que trae el modelo
    const sel = document.getElementById("modSuelo") as HTMLSelectElement | null; if (sel) sel.value = !su.length || mc === su.length ? (su.length ? "mc" : sel.value) : mc === 0 ? "dp" : "mixto"; }
  try {
    const t0 = performance.now();
    def = d;
    const bajados = clampLayersToTerrain(def); if (bajados && fromText) edText.value = serializeHgeo(def);   // GEO5: capa por encima del terreno → al terreno
    const avisos = autoAssign(def); if (avisos.length) { if (fromText) edText.value = serializeHgeo(def); dStatus.textContent = avisos.join(" · "); }   // región nueva → siguiente suelo libre
    const hayTerreno = !!def.interfaces[0]?.length || def.outline.length >= 3;   // `interfaz` (GEO5) o `contorno` (DSL viejo)
    if (!hayTerreno || !def.soils.length) {   // BORRADOR: todavía no se puede mallar → hoja en blanco para dibujar
      if (!def.margins) def.margins = { xmin: 0, xmax: 40, bottom: -20 };
      const mg = def.margins, top = mg.bottom + Math.max(10, 0.6 * (mg.xmax - mg.xmin));
      if (!fromText) edText.value = serializeHgeo(def);
      dSoil.innerHTML = def.soils.map((s) => `<option value="${s.name}">${s.name}</option>`).join("");
      if (!draw.state.soil || !def.soils.some((s) => s.name === draw.state.soil)) draw.state.soil = def.soils[0]?.name ?? "";
      model = null; stages = []; fsEl.innerHTML = ""; matsEl.innerHTML = ""; $<HTMLDivElement>("sliders").innerHTML = ""; buildGeomSliders();   // sin malla no hay sliders de suelo; sí los de geometría
      plot!.blank(mg, top, !def.interfaces[0]?.length ? "borrador · dibuja el terreno: interfaz de margen a margen" : "borrador · falta un suelo: suelo NOMBRE E= nu= phi= c= gamma=");
      draw.sheetTop = top; draw.setDef(def); draw.setMap(plot!.mapping());
      (window as unknown as { __geoMap: unknown }).__geoMap = plot!.mapping();
      edMsg.textContent = !def.interfaces[0]?.length ? "borrador: falta el terreno (dibújalo con «interfaz» o escríbelo)" : "borrador: falta al menos un suelo"; edMsg.style.color = "var(--oro)";
      draw.prompt(); pasos.actualizar(def); actualizarMuro(def, visibleStage()); return;
    }
    const { model: m, stats } = meshSlope(def, { topeMs: 20000 });   // 20 s: el muro de Manabí con malla 0.5 malla en 12–15 s en Chrome (8 s lo cortaba); una geometría degenerada (interfaces que se cruzan) se corta a los 20 s
    const avisosVal = [...stats.avisos];   // p. ej. "ARCILLA asignado a la región de la línea libre"
    // fuera del alcance verificado (docs/VALIDACION.md §2): φ = 0 (GEO5 también aborta en R_mob_MohrCoulomb) y FS con sismo kh
    if (def.soils.some((s) => s.phi < 1 && !s.rigido && !(def!.walls ?? []).some((w) => w.soil === s.name))) avisosVal.push("⚠ φ < 1° (no drenado): FS no verificado (GEO5 tampoco lo resuelve); compare con equilibrio límite");
    if (def.stages.some((st) => st.sismo && (st.sismo.kh || st.sismo.kv))) avisosVal.push(AVISO_KH);
    if (def.inicial === "k0" || def.inicial === "k0nulo") {   // K0 con superficie o capas no horizontales: no está en equilibrio (PLAXIS lo advierte igual)
      const T = def.interfaces[0] ?? [], incl = T.some((q, i) => i > 0 && Math.abs(q[1] - T[i - 1][1]) > 1e-9) || def.interfaces.slice(1).some((L) => L.some((q, i) => i > 0 && Math.abs(q[1] - L[i - 1][1]) > 1e-9));
      if (incl) avisosVal.push(`⚠ procedimiento K0 con superficie/capas inclinadas: el estado inicial NO está en equilibrio${def.inicial === "k0" ? " (PLAXIS recomienda carga por gravedad o un paso plástico nulo: «Estado inicial» → K0 + paso nulo)" : "; el paso plástico nulo aplica el desequilibrio"}`);
    }
    $<HTMLSelectElement>("inicial").value = def.inicial ?? "gravedad";
    if (avisosVal.length) dStatus.textContent = avisosVal.join(" · ");
    m.MATNAMES = def.soils.map((s) => s.name);
    m.name = `Talud .hgeo`;
    (window as unknown as { __malla: unknown }).__malla = { ...stats, h: def.h, refinas: def.refinas ?? [] };   // menú Malla (calidad, nº de elementos)
    window.dispatchEvent(new CustomEvent("malla"));
    edMsg.textContent = `malla: ${stats.elements} T6 · ${stats.nodes} nudos · ángulo mín ${stats.minAngle.toFixed(1)}° · arista media ${stats.meanEdge.toFixed(2)} m · área ${stats.area.toFixed(1)} m² · ${((performance.now() - t0) / 1000).toFixed(2)} s`;
    edMsg.style.color = "";
    if (!fromText) edText.value = serializeHgeo(def);   // el dibujo escribe el texto
    dSoil.innerHTML = def.soils.map((s) => `<option value="${s.name}">${s.name}</option>`).join("");
    if (!draw.state.soil || !def.soils.some((s) => s.name === draw.state.soil)) draw.state.soil = def.soils[0]?.name ?? "";
    dSoil.value = draw.state.soil;
    fantasma(def); draw.setDef(def);
    setBase(m, only);
    pasos.actualizar(def); actualizarMuro(def, visibleStage()); if (selMetodo.value !== "fem") runLem();
  } catch (e) { edMsg.textContent = "✖ " + (e as Error).message; edMsg.style.color = "#e5382b"; }
}
function applyHgeo() { try { applyDef(parseHgeo(edText.value, { draft: true }), true); } catch (e) { edMsg.textContent = "✖ " + (e as Error).message; edMsg.style.color = "#e5382b"; } }

function appendLog(line: string) {
  const cls = line.startsWith("    SRM") ? "srm" : line.includes(">>> FS=") ? "fsl" : line.includes("DIVERGE") ? "div" : "";
  const span = document.createElement("span"); if (cls) span.className = cls; span.textContent = line + "\n"; logEl.appendChild(span);
  if (logEl.childElementCount > 2000) logEl.removeChild(logEl.firstChild!);
  logEl.scrollTop = logEl.scrollHeight;
}

const etabs = $<HTMLDivElement>("etabs");
/** Pestañas de etapa sobre la gráfica (como [1][2][3] de GEO5): clic = ver esa etapa. Muestran el FS cuando está. */
function buildStageTabs() {
  if (!model) { etabs.innerHTML = ""; return; }
  const vis = visibleStage();
  etabs.innerHTML = model.stages.map((st, i) => {
    const r = stages[i]; const fs = r && !r.stale ? (model?.staged && !model.stages[i]?.srm ? ((r.alcanzada ?? 1) < 1 ? `<span class="fs" style="color:#e5382b">✖</span>` : `<span class="fs">✓</span>`) : r.steps.length ? (r.fs < 1 ? `<span class="fs" style="color:#e5382b">FS &lt; 1 (${r.fs.toFixed(2)})</span>` : `<span class="fs">FS ${r.fs.toFixed(2)}</span>`) : `<span class="fs" style="color:#e5382b">✖</span>`) : "";
    return `<button data-st="${i}" class="${i === vis ? "on" : ""}">${i + 1}. ${st.name}${fs}</button>`;
  }).join("");
  etabs.querySelectorAll<HTMLButtonElement>("button").forEach((b) => { b.onclick = () => { selStage.value = b.dataset.st!; selStage.dispatchEvent(new Event("change")); }; });
}
function fsTable() {
  const tens = (i: number) => !!model?.staged && !model.stages[i]?.srm;   // etapa de TENSIONES (las `srm=1` dan FS)
  const rows = stages.map((s, i) => s ? `<tr${s.stale ? ' style="opacity:.45"' : ""}><td>${s.name}${s.stale ? " ⟳" : ""}</td><td class="ok"${(s.steps.length && s.fs >= 1) || tens(i) ? "" : ' style="color:#e5382b"'}>${tens(i) ? ((s.alcanzada ?? 1) < 1 ? `✖ no converge (${(100 * (s.alcanzada ?? 0)).toFixed(0)} % de la carga)` : "tensiones ✓") : s.steps.length ? (s.fs < 1 ? `FS &lt; 1: inestable (${s.fs.toFixed(4)})` : s.fs.toFixed(4)) : "< 1 ✖ falla"}</td><td>${s.geo5 ? s.geo5.toFixed(2) : "—"}</td><td>${s.seconds.toFixed(1)} s</td></tr>` : "").join("");
  fsEl.innerHTML = `<table><tr><th>etapa</th><th>FS</th><th>GEO5</th><th>t</th></tr>${rows}</table>` + (busy ? `<div style="color:var(--oro);margin-top:4px">calculando…</div>` : "");
}

/** cargas de la etapa sin gravedad (para dibujar sobrecargas y anclas) */
function stageLoads(si: number): Float64Array {
  const m = model!; const F = new Float64Array(2 * m.X.length);
  const LOADS: Record<string, number[]> = { ...(m.loads || {}), Fs: m.Fs, Fa: m.Fa };
  for (const nm of m.stages[si].loads) { const v = LOADS[nm]; if (!v || nm === "Fg") continue; for (let d = 0; d < F.length; d++) F[d] += v[d]; }
  return F;
}

/** factor de la deformada según el modo (GEO5: undeformed · deformed by magnitude · deformed by coefficient) */
// ESCALA FIJA (Jorge, 1-dic-2026: «al cambiar la carga siempre debe haber cambio visual, no solo de números»). Normalizar la
// deformada a u_max y los colores a min..max de CADA cálculo hace que, en lineal, doble carga = mismo dibujo. El primer cálculo fija
// un factor redondo (1, 2 o 5·10ⁿ) y el rango de colores de cada campo/etapa; los siguientes los reutilizan. Se reinician al abrir
// otro modelo (setBase sin `only`) o con el botón «Reajustar escala y colores».
const chkDefFijo = $<HTMLInputElement>("defFijo"), chkColFijo = $<HTMLInputElement>("colFijo");
const escala = { def: new Map<number, number>(), col: new Map<string, [number, number]>() };
function reajustarEscala() { escala.def.clear(); escala.col.clear(); }
const redondo = (f: number) => { const p = 10 ** Math.floor(Math.log10(f)), m = f / p; return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p; };
function factorDeformada(u: Float64Array, uel: Float64Array | undefined, si = visibleStage()): number {
  if (selDefMode.value === "none") return 0;
  if (selDefMode.value === "coef") return parseFloat(inpDef.value) || 0;
  if (chkDefFijo.checked && escala.def.has(si)) return escala.def.get(si)!;
  // «por magnitud»: el mayor desplazamiento del mecanismo se dibuja como el 3 % del ancho del modelo (aprox.; falta medir el de GEO5)
  let mx = 0; for (let i = 0; i < model!.X.length; i++) { const a = u[2 * i] - (uel?.[2 * i] ?? 0), b = u[2 * i + 1] - (uel?.[2 * i + 1] ?? 0); mx = Math.max(mx, Math.hypot(a, b)); }
  const ancho = Math.max(...model!.X) - Math.min(...model!.X);
  if (!(mx > 1e-12)) return 0;
  const f = redondo(0.03 * ancho / mx);
  if (chkDefFijo.checked) escala.def.set(si, f);
  return f;
}

/** puntos del agua como texto editable: freático «x,z x,z …»; presión de poros: una línea «u x,z x,z …» por isolínea (la misma sintaxis del .hgeo) */
function aguaATexto(a: NonNullable<GeoModel["agua"]>): string {
  const pts = (l: [number, number][]) => l.map((p) => `${+p[0].toFixed(4)},${+p[1].toFixed(4)}`).join(" ");
  return a.poros?.length ? a.poros.map((q) => `${+q.u.toFixed(4)} ${pts(q.pts)}`).join("\n") : pts(a.gwt);
}
function textoAAgua(a: NonNullable<GeoModel["agua"]>, txt: string): NonNullable<GeoModel["agua"]> {
  const pts = (toks: string[]) => toks.map((t) => { const [x, z] = t.split(",").map(Number); if (!Number.isFinite(x) || !Number.isFinite(z)) throw new Error(`punto no válido: «${t}»`); return [x, z] as [number, number]; });
  if (a.poros?.length) {
    const poros = txt.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const t = l.split(/\s+/), u = Number(t[0]); if (!Number.isFinite(u)) throw new Error(`falta el valor u en «${l}»`); const p = pts(t.slice(1)); if (p.length < 2) throw new Error("cada isolínea necesita 2 puntos o más"); return { u, pts: p }; });
    if (!poros.length) throw new Error("falta al menos una isolínea");
    return { ...a, poros };
  }
  const gwt = pts(txt.trim().split(/\s+/).filter(Boolean)); if (gwt.length < 2) throw new Error("el freático necesita 2 puntos o más");
  return { ...a, gwt: gwt.sort((p, q) => p[0] - q[0]) };
}

/** isolíneas de agua para dibujar: Ru (la interfaz del terreno con su valor) o presión de poros (una por interfaz con su u); el GWT va aparte */
function aguaIsolineas(): { pts: [number, number][]; label: string }[] | undefined {
  const a = model?.agua; if (!a || !chkAgua.checked) return undefined;
  if (a.ru !== undefined && a.terreno) return [{ pts: a.terreno, label: `Ru = ${parseFloat(inpRu.value).toFixed(2)}` }];
  if (a.poros?.length) return a.poros.map((q) => ({ pts: q.pts, label: `u = ${q.u.toFixed(1)} kPa` }));
  return undefined;
}
function redraw() {
  if (!model || !plot) return;
  if (dinActivo()) { dibujarDinamico(); return; }   // resultados del dinámico sobre la gráfica (deslizador de tiempo)
  const si = visibleStage(), st = stages[si];
  if (!st) {   // aún sin resultado (remallado en curso): geometría + malla nueva ya, sin esperar al cálculo
    plot.draw({ field: "dx", vals: new Float64Array(model.X.length), stage: si, Fst: stageLoads(si), showMesh: chkMesh.checked, numeros: (document.getElementById("numeros") as HTMLSelectElement | null)?.value as "" | "nudos" | "elementos" | "ambos", gwt: model.agua && chkAgua.checked ? model.agua.gwt : undefined, isolineas: aguaIsolineas(), title: `${model.name || "Talud"} · calculando…`, deformScale: 0, u: new Float64Array(model.X.length * 2), uel: new Float64Array(model.X.length * 2) });
    draw.setMap(plot.mapping()); return;
  }
  const kind = selField.value as FieldKind;
  const stepIdx = parseInt(selStep.value || "-1");
  const tensSt = model.staged && !model.stages[si]?.srm;
  // ESTADO que se ve (pestañas de resultados): «falla» = último peldaño convergido de la SRM (SRF = FS: mecanismo y zona plástica,
  // lo que muestra GEO5 tras el análisis de estabilidad) · «servicio» = SRF = 1. Solo en etapas con SRM.
  const estado = ($<HTMLSelectElement>("estadoRes")?.value || "falla") as "falla" | "servicio";
  const conSrm = !tensSt && !!st.falla, enFalla = conSrm && estado === "falla" && stepIdx < 0;
  const servicioU = conSrm && estado === "servicio" && stepIdx < 0 && !!st.u1;
  const u = stepIdx >= 0 && st.steps[stepIdx] ? st.steps[stepIdx].u : servicioU ? st.u1! : st.uIni ?? st.u;   // fase inicial por gravedad: los u del peso propio
  const uRef = servicioU ? new Float64Array(st.uel.length) : st.uel;   // en servicio, el desplazamiento total (no u − u_el)
  const srf = stepIdx >= 0 && st.steps[stepIdx] ? st.steps[stepIdx].srf : servicioU ? 1 : st.falla?.srf ?? st.fs;
  const stress = isStressField(kind) && !!st.sig1;
  const SG = enFalla ? st.falla!.sig : st.sig1!, EP = enFalla ? st.falla!.eps : st.eps1!, PL = enFalla ? st.falla!.epl : st.epl1!;
  const vals = analitico ? new Float64Array(model.X.length)   // método analítico: talud sin color map, solo el círculo de falla
    : stress ? stressField(kind, model.ELE, model.X.length, st.ngp!, SG, EP, PL) : nodalField(u, uRef, model.X.length, kind);
  // PUNTOS PLÁSTICOS (PG con el retorno activo) del estado que se ve: marcadores en E_d / E_d,pl
  let puntos: number[] | undefined, nPlas = -1;
  if (conSrm && (kind === "Edpl" || kind === "Ed")) {
    const pl = enFalla ? st.falla!.plas : undefined;
    puntos = []; nPlas = 0;
    if (pl) model.ELE.forEach((el, e) => { for (let q = 0; q < 7; q++) if (pl[e * 7 + q]) { const [N] = t6(GP[q][0], GP[q][1]); let x = 0, z = 0; for (let k = 0; k < 6; k++) { x += N[k] * model!.X[el[k]]; z += N[k] * model!.Y[el[k]]; } puntos!.push(x, z); nPlas++; } });
  }
  const iniTxt = model.inicial === "k0" ? "procedimiento K0" : model.inicial === "k0nulo" ? "K0 + paso nulo" : "gravedad";
  // campo calculado pero UNIFORME (p. ej. los desplazamientos de la fase inicial, que GEO5 reinicia a 0): se pinta y se explica
  let vmn = Infinity, vmx = -Infinity; for (const v of vals) { if (v < vmn) vmn = v; if (v > vmx) vmx = v; }
  const desp = kind === "dx" || kind === "dz" || kind === "d";
  const notaIni = tensSt && si === 0 && st.uIni && (kind === "dx" || kind === "dz" || kind === "d") ? "; u del peso propio, a 0 desde la etapa 2 (GEO5)" : "";
  const planoNota = analitico || !(vmx - vmn <= 1e-9) ? undefined
    : tensSt && si === 0 && desp ? `fase inicial (${iniTxt}): desplazamientos = 0 mm en toda la malla\n${model.inicial && model.inicial !== "gravedad" ? "el procedimiento K0 no calcula desplazamientos" : "GEO5 los reinicia a 0 para las etapas siguientes"} · los esfuerzos σ sí están: pestaña Esfuerzos`
    : `${FIELD_LABEL[kind]} = ${(Number.isFinite(vmn) ? vmn : 0).toFixed(2)} ${FIELD_UNIT[kind]} en toda la malla${kind === "u" ? " (sin agua)" : kind === "Edpl" ? (conSrm && !enFalla ? ": 0 puntos plásticos en el estado de SERVICIO (SRF = 1) · la zona plástica aparece en el estado de falla" : " (ningún punto plástico en esta etapa)") : ""}`;
  const lab = `${FIELD_LABEL[kind]} [${FIELD_UNIT[kind]}]` + (conSrm && stepIdx < 0 ? (enFalla ? ` · estado de FALLA (SRF = ${srf.toFixed(4)})` : " · estado de servicio (SRF = 1)") : stress && !tensSt ? " · estado de tensión SRF=1" : "") + (nPlas >= 0 && enFalla ? ` · ${nPlas} puntos plásticos` : "");
  const claveCol = `${si}|${kind}|${stepIdx}|${enFalla ? "f" : servicioU ? "s" : ""}`, rangoFijo = chkColFijo.checked && !analitico ? escala.col.get(claveCol) : undefined;
  const fDef = factorDeformada(u, uRef, si);
  const rango = plot.draw({ rango: rangoFijo,
    field: kind, vals, stage: si, Fst: stageLoads(si), showMesh: chkMesh.checked, numeros: (document.getElementById("numeros") as HTMLSelectElement | null)?.value as "" | "nudos" | "elementos" | "ambos", gwt: model.agua && chkAgua.checked ? model.agua.gwt : undefined, isolineas: aguaIsolineas(), surface: selSurf.value as "iso" | "line" | "none",
    title: `${model.name || "Talud"} · ${st.name}${tensSt && si === 0 ? ` (${iniTxt}${notaIni}${st.desequilibrio ? `, desequilibrio máx ${st.desequilibrio.max.toFixed(1)} kN${st.desequilibrio.nulo ? " → paso nulo" : ""}` : ""})` : ""} - ${lab}  ${tensSt ? `construcción por etapas · etapa ${si + 1} de ${stages.length} · ${(st.alcanzada ?? 1) < 1 ? `NO CONVERGE: carga alcanzada ${(100 * (st.alcanzada ?? 0)).toFixed(1)} %` : "equilibrio"}` : st.steps.length ? `SRF=${srf.toFixed(4)}  FS=${st.fs.toFixed(4)}${st.fs < 1 ? "  (FS < 1: inestable)" : ""}` : "FALLA con los parámetros reales (FS < 1)"}` + (st.geo5 ? `  (GEO5 ${st.geo5.toFixed(2)})` : "") + (st.stale ? "  ⟳ desactualizada" : ""),
    puntos, marcas: marcasAna, deformScale: fDef, u, uel: uRef, active: model.stages[si]?.active, emat: model.stages[si]?.emat, planoNota,
  });
  if (chkColFijo.checked && !analitico && !rangoFijo && rango.real && rango.real[1] - rango.real[0] > 1e-9) escala.col.set(claveCol, rango.real);
  draw.setMap(plot.mapping());
  (window as unknown as { __geoMap: unknown }).__geoMap = plot.mapping();   // para el arnés puppeteer (clics en coordenadas del mundo)
  (window as unknown as { __lastRange: unknown }).__lastRange = { ...rango, defFactor: fDef, field: kind, stage: si, unit: FIELD_UNIT[kind], planoNota: planoNota ?? null };   // barra de color (para comprobar campo a campo y etapa a etapa)
}

function fillStepSelect() {
  const st = stages[visibleStage()]; if (!st) { selStep.innerHTML = ""; return; }
  const keep = selStep.value;
  selStep.innerHTML = `<option value="-1">último convergido (FS=${st.fs.toFixed(4)})</option>` + st.steps.map((s, k) => `<option value="${k}">SRF ${s.srf.toFixed(4)}</option>`).join("");
  if (keep && parseInt(keep) < st.steps.length) selStep.value = keep;
}

// ---- indicador «calculando… N ms» sobre la gráfica (Jorge: "cuando esté calculando debe haber un texto y los ms") ----
const calcEl = $<HTMLDivElement>("calc"); let calcT0 = 0, calcN = 0, calcK = 0, calcTimer: number | undefined, calcHide: number | undefined;
const fmtMs = (ms: number) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s (${Math.round(ms).toLocaleString("es")} ms)`;
function calcStart(n: number) {
  calcT0 = performance.now(); calcN = n; calcK = 0; clearTimeout(calcHide); calcEl.hidden = false; calcEl.className = "on";
  clearInterval(calcTimer); calcTimer = window.setInterval(() => { calcEl.textContent = `⏳ calculando etapa ${Math.min(calcK + 1, calcN)} de ${calcN} · ${fmtMs(performance.now() - calcT0)} · ✖`; }, 50);
  calcEl.textContent = `⏳ calculando etapa 1 de ${n} · 0 ms`;
  calcEl.title = "clic: cancelar el cálculo";
}
function calcStage() { calcK++; }
// CANCELAR (cálculo no lineal largo): clic en el indicador → se termina el Worker; lo ya calculado se queda
calcEl.addEventListener("click", () => {
  if (!busy) return;
  worker?.terminate(); worker = null; busy = false; clearInterval(calcTimer);
  calcEl.className = "err"; calcEl.textContent = `✖ cancelado tras ${fmtMs(performance.now() - calcT0)}`; fsTable();
  clearTimeout(calcHide); calcHide = window.setTimeout(() => { calcEl.hidden = true; }, 4000);
});
function calcDone(err: boolean) {
  clearInterval(calcTimer); const ms = performance.now() - calcT0;
  calcEl.className = err ? "err" : "ok"; calcEl.textContent = err ? `✖ error tras ${fmtMs(ms)}` : `✓ listo · ${calcN} etapa${calcN === 1 ? "" : "s"} en ${fmtMs(ms)}`;
  calcHide = window.setTimeout(() => { calcEl.hidden = true; }, 4000);
}
function run(idx: number[]) {
  if (!base) return;
  model = currentModel();
  plot?.setModel(model);
  const busyPrev = busy;
  busy = true; logEl.textContent = ""; fsTable();
  calcStart(idx.length);
  // Worker PERSISTENTE (como Struct): libre → se reutiliza (el WASM ya cargado y la malla, B y la banda en su caché: un slider de φ/c/q
  // no los rehace); ocupado → se termina (cancela el cálculo anterior) y se crea otro
  if (busyPrev || !worker) { worker?.terminate(); worker = new Worker(new URL("./geofem/worker.ts", import.meta.url), { type: "module" }); }
  const t0 = performance.now();
  worker.onmessage = (ev: MessageEvent<WorkerOut>) => {
    const m = ev.data;
    if (m.type === "log") appendLog(m.line);
    else if (m.type === "engine") appendLog(`(motor: ${m.engine === "wasm" ? "WASM · C++ compilado con emscripten" : "TypeScript"})`);
    else if (m.type === "stage") {
      stages[m.index] = { ...(m.result as Stage), stale: false };
      if (def?.param && !model?.staged) { const k = firma(def); const a = fsMemo.get(k) ?? []; a[m.index] = (m.result as Stage).fs; fsMemo.set(k, a); tablaVariante(); }
      calcStage(); tipoFem(m.index, (m.result as Stage).steps.length ? (m.result as Stage).fs : NaN);
      fsTable(); buildStageTabs(); if (m.index === visibleStage()) { fillStepSelect(); redraw(); }
    } else if (m.type === "done") { busy = false; calcDone(false); fsTable(); pintarAnalitico(); appendLog(`(navegador: ${m.seconds.toFixed(1)} s · ${((performance.now() - t0) / 1000).toFixed(1)} s con el render)`); }
    else if (m.type === "error") { busy = false; calcDone(true); fsTable(); appendLog("ERROR: " + m.message); }
  };
  worker.postMessage({ type: "run", model, stageIdx: idx });
}

// ---- herramientas de dibujo ----
function setTool(t: Tool) {
  draw.state.tool = t;
  document.querySelectorAll<HTMLButtonElement>(".tb[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
  drawCanvas.style.pointerEvents = t === "ver" ? "none" : "auto";
  if (t !== "ver") pasos.tool(t);   // al dibujar salen los PASOS, en el paso de esa herramienta
  if (t !== "ver" && selModel.value !== "hgeo") { selModel.value = "hgeo"; edWrap.hidden = false; if (!edText.value.trim()) edText.value = DEMO04_HGEO; applyHgeo(); }
  draw.prompt();
  dStatus.textContent = { ver: "", interfaz: "interfaz: clic a clic de margen a margen; Enter o doble clic termina, Esc cancela, Retroceso quita el último", asignar: "asignar: clic dentro de una región", sobrecarga: "sobrecarga: dos clics sobre el terreno", ancla: "ancla: clic en la cabeza", muro: "muro: clic en el pie de la cara vista y otro en la coronación (H); Rigid body de GEO5 (el hormigón no se reduce en la SRM)", mover: "mover: arrastra un vértice", borrar: "borrar: clic en un vértice o en una interfaz" }[t];
  draw.render();
}
document.querySelectorAll<HTMLButtonElement>(".tb[data-tool]").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool as Tool)));
$<HTMLButtonElement>("undo").addEventListener("click", () => draw.undo());
$<HTMLInputElement>("grid").addEventListener("change", (e) => { draw.state.grid = parseFloat((e.target as HTMLInputElement).value) || 1; draw.render(); });

// MÉTODO analítico (equilibrio límite) vs elementos finitos. Al elegir Bishop/Fellenius se busca la superficie de falla
// crítica y se dibuja sobre el talud; GeoFEM la borra y deja el mapa de elementos finitos.
const selMetodo = $<HTMLSelectElement>("metodo"), lemOut = $<HTMLDivElement>("lemout");
// 20-nov-2026 (Jorge: «hay que elegir Mohr-Coulomb y Drucker-Prager»): la ley de TODOS los suelos del modelo (el muro rígido no)
$<HTMLSelectElement>("modSuelo").addEventListener("change", (ev) => {
  const v = (ev.target as HTMLSelectElement).value; if (!def || v === "mixto") return;
  for (const s of def.soils) if (!s.rigido && !(def.walls ?? []).some((w) => w.soil === s.name)) s.modelo = v === "mc" ? "mc" : undefined;
  for (const st of def.stages) delete st.geo5;
  selModel.value = "hgeo"; edWrap.hidden = false; edText.value = serializeHgeo(def); applyHgeo();
});
function runLem() {
  const met = selMetodo.value; analitico = met !== "fem";
  if (met === "fem") { draw.lem = null; lemOut.textContent = ""; redraw(); return; }
  if (!def) {   // Demo04 (malla fija de GEO5): el análisis por dovelas necesita la geometría → su gemelo .hgeo
    lemOut.textContent = "pasando a malla propia (.hgeo) para el análisis…";
    selModel.value = "hgeo"; edWrap.hidden = false; edText.value = DEMO04_HGEO; applyHgeo();   // applyDef vuelve a llamar runLem
    return;
  }
  lemOut.textContent = "buscando la superficie crítica…";
  window.setTimeout(() => {
    const t0 = performance.now(); const r = criticalCircle(def!, met as LemMethod, 40, tipoLemOpts());
    if (!r) { draw.lem = null; lemOut.textContent = "no se encontró superficie de falla (revisa el terreno y los suelos)"; draw.render(); return; }
    draw.lem = { circle: r.circle, slices: r.slices, fs: r.fs, method: r.method, x0: r.x0, x1: r.x1 };
    const avisoMuro = def!.walls?.length ? `<br><span style="color:var(--oro)">con muro: la superficie CIRCULAR no puede cortar el hormigón, así que este FS queda del lado ALTO (con el muro el mecanismo real baja por el trasdós y sigue la base: es una superficie POLIGONAL, pendiente). Fíate del FS de elementos finitos.</span>` : "";
    lemOut.innerHTML = `<b style="color:#c026d3">${met === "bishop" ? "Bishop" : "Fellenius"} FS = ${r.fs.toFixed(3)}</b> · círculo (${r.circle.cx.toFixed(1)}, ${r.circle.cy.toFixed(1)}) R=${r.circle.R.toFixed(1)} · ${r.slices.length} dovelas · ${((performance.now() - t0) / 1000).toFixed(2)} s` + avisoMuro;
    redraw(); draw.render();
  }, 30);
}
selMetodo.addEventListener("change", runLem);
(window as unknown as { __lem: () => unknown }).__lem = () => draw.lem;   // para el arnés puppeteer
// FS y escalera SRM de cada etapa, para comparar con GEO5 sin mirar la pantalla (22-sep-2026).
(window as unknown as { __fem: () => unknown }).__fem = () =>
  stages.map((r, i) => (r ? { etapa: i + 1, fs: r.fs, pasos: r.steps.map((s) => s.srf), stale: r.stale } : null));
(window as unknown as { __terrEf: () => unknown }).__terrEf = () => (def ? effectiveTerrain(def).map((p) => [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000]) : null);
$<HTMLInputElement>("snap").addEventListener("change", (e) => { draw.state.snap = (e.target as HTMLInputElement).checked; });
$<HTMLInputElement>("osnap").addEventListener("change", (e) => { draw.state.osnap = (e.target as HTMLInputElement).checked; });
$<HTMLInputElement>("ortho").addEventListener("change", (e) => { draw.state.ortho = (e.target as HTMLInputElement).checked; });
dSoil.addEventListener("change", () => { draw.state.soil = dSoil.value; });
$<HTMLInputElement>("dq").addEventListener("change", (e) => { draw.state.q = parseFloat((e.target as HTMLInputElement).value) || 0; });
$<HTMLInputElement>("dF").addEventListener("change", (e) => { draw.state.F = parseFloat((e.target as HTMLInputElement).value) || 0; });
$<HTMLInputElement>("dang").addEventListener("change", (e) => { draw.state.ang = parseFloat((e.target as HTMLInputElement).value) || 0; });
dStage.addEventListener("change", () => { draw.state.stage = parseInt(dStage.value) || 0; });
draw.onStatus = (m) => { dStatus.textContent = m; };
// ---- línea de órdenes (AutoCAD): historial + prompt + entrada; teclear sobre el lienzo va a la entrada ----
draw.onEcho = (l) => { if (!l) return; const e = document.createElement("div"); e.textContent = l; cmdHist.appendChild(e); while (cmdHist.children.length > 4) cmdHist.firstChild!.remove(); };
draw.onPrompt = (p) => {   // tras cada orden: prompt + la barra refleja lo escrito (etapa 3, q=30, F=150, suelo …)
  cmdPrompt.textContent = p;
  const st = draw.state; if (dStage.options.length) dStage.value = String(Math.min(st.stage, dStage.options.length - 1)); if (st.soil) dSoil.value = st.soil;
  $<HTMLInputElement>("dq").value = String(st.q); $<HTMLInputElement>("dF").value = String(st.F); $<HTMLInputElement>("dang").value = String(st.ang); $<HTMLInputElement>("grid").value = String(st.grid);
  $<HTMLInputElement>("snap").checked = st.snap; $<HTMLInputElement>("osnap").checked = st.osnap; $<HTMLInputElement>("ortho").checked = st.ortho;
};
draw.onTool = (t) => setTool(t);
// ---- ARCHIVO: nuevo / abrir / guardar (.hgeo). Un modelo = un fichero de texto. ----
$<HTMLButtonElement>("gAyuda").addEventListener("click", () => { pasos.abrir(); pasos.actualizar(def); });
function nuevoModelo() { selModel.value = "hgeo"; edWrap.hidden = false; edText.value = "# modelo nuevo"; draw.state.soil = ""; pasos.abrir("terreno"); applyHgeo(); setTool("ver"); draw.prompt(); }   // empieza en Interfaces (como GEO5): rango del modelo + terreno
$<HTMLButtonElement>("fNuevo").addEventListener("click", nuevoModelo);
$<HTMLButtonElement>("fAbrir").addEventListener("click", () => $<HTMLInputElement>("fFile").click());
$<HTMLInputElement>("fFile").addEventListener("change", async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0]; if (!f) return;
  selModel.value = "hgeo"; edWrap.hidden = false; edText.value = await f.text(); applyHgeo(); (e.target as HTMLInputElement).value = "";
});
$<HTMLButtonElement>("fDxf").addEventListener("click", () => {
  if (!def) { dStatus.textContent = "el DXF sale del modelo .hgeo: pasa a «Editor .hgeo» o pulsa «parametrizar geometría»"; return; }
  const nombre = (edText.value.match(/^#\s*([^\n]+)/)?.[1] ?? "talud").trim().replace(/[^\w\-]+/g, "_").slice(0, 40) || "talud";
  const dl = (txt: string, fn: string, type: string) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([txt], { type })); a.download = fn; a.click(); URL.revokeObjectURL(a.href); };
  dl(hgeoToDxf(def), nombre + "_geo5.dxf", "application/dxf"); dl(recetaGeo5(def), nombre + "_geo5_pasos.txt", "text/plain");
  dStatus.textContent = "DXF para GEO5 (Interfaces → Import DXF) + pasos_geo5.txt con suelos, asignación, malla y cargas para teclear";
});
(window as unknown as { __dxf: () => string }).__dxf = () => (def ? hgeoToDxf(def) : "");

// ---- IMPORTAR DXF (GEO5 también lo permite): botón + arrastrar y soltar. Capas de nuestro export → entra directo (ida y vuelta);
//      un DXF cualquiera → diálogo para elegir qué capa es el terreno, las interfaces, las líneas libres, los márgenes y los puntos de asignar.
function importarDxfDef(ents: Ent[], capas: CapaInfo[], nombre: string) {
  const { def: nd, avisos } = dxfADef(ents, capas, nombre);
  selModel.value = "hgeo"; edWrap.hidden = false; edText.value = serializeHgeo(nd); applyHgeo();
  dStatus.textContent = `DXF «${nombre}» importado: terreno + ${nd.interfaces.length - 1} interfaz(es) + ${nd.lines.length} línea(s) libre(s)` + (avisos.length ? " · " + avisos.join(" · ") : "");
}
function abrirDxf(texto: string, nombre: string) {
  let ents: Ent[]; try { ents = parseDxf(texto); } catch (e) { dStatus.textContent = "✖ DXF ilegible: " + (e as Error).message; return; }
  if (!ents.length) { dStatus.textContent = "el DXF no tiene entidades legibles (ASCII, sección ENTITIES): R12 o posterior"; return; }
  const capas = capasDeDxf(ents);
  const nuestro = capas.every((c) => /^(MARGENES|TERRENO|INTERFAZ_\d+|LINEA_LIBRE_\d+|ASIGNAR_.+|MURO_\d+|ASIGNAR_MURO_\d+)$/i.test(c.layer));
  for (const c of capas) if (/^(MURO_\d+|ASIGNAR_MURO_\d+)$/i.test(c.layer)) c.rol = "ignorar";   // los muros se vuelven a poner con `muro …` (son un cuerpo rígido, no una línea)
  if (nuestro) { try { importarDxfDef(ents, capas, nombre); } catch (e) { dStatus.textContent = "✖ " + (e as Error).message; } return; }
  dialogoDxf(ents, capas, nombre);
}
function dialogoDxf(ents: Ent[], capas: CapaInfo[], nombre: string) {
  document.getElementById("dxfDlg")?.remove();
  const roles: [Rol, string][] = [["terreno", "terreno (superficie)"], ["interfaz", "interfaz de suelo"], ["linea", "línea libre"], ["margenes", "márgenes"], ["asignar", "puntos «asignar»"], ["ignorar", "ignorar"]];
  const box = document.createElement("div"); box.id = "dxfDlg";
  box.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:50;display:flex;align-items:center;justify-content:center";
  box.innerHTML = `<div style="background:#1b1b1d;color:#eee;border:1px solid #d08a3e;border-radius:10px;padding:16px 18px;max-width:760px;font:13px system-ui">
    <b style="font-size:15px">Importar DXF · ${nombre}</b><div style="color:#aaa;margin:4px 0 10px">Elige qué es cada capa. Una sola capa de terreno; las interfaces se ordenan por el número del final del nombre o por orden de aparición.</div>
    <table style="border-collapse:collapse;width:100%"><tr style="color:#d08a3e;text-align:left"><th>capa</th><th>entidades</th><th>x [m]</th><th>y [m]</th><th>rol</th></tr>` +
    capas.map((c, i) => `<tr><td style="padding:3px 8px 3px 0">${c.layer}</td><td>${c.n} ${c.tipos.join("/")}</td><td>${c.xmin.toFixed(1)} … ${c.xmax.toFixed(1)}</td><td>${c.ymin.toFixed(1)} … ${c.ymax.toFixed(1)}</td>
      <td><select data-i="${i}" class="dxfRol">${roles.map(([v, t]) => `<option value="${v}"${c.rol === v ? " selected" : ""}>${t}</option>`).join("")}</select></td></tr>`).join("") +
    `</table><div style="margin-top:12px;text-align:right"><button id="dxfNo" class="tb">Cancelar</button> <button id="dxfOk" class="run">Importar</button></div><div id="dxfMsg" style="color:#e5382b;margin-top:6px"></div></div>`;
  document.body.appendChild(box);
  box.querySelector<HTMLButtonElement>("#dxfNo")!.onclick = () => box.remove();
  box.querySelector<HTMLButtonElement>("#dxfOk")!.onclick = () => {
    box.querySelectorAll<HTMLSelectElement>(".dxfRol").forEach((s) => { capas[parseInt(s.dataset.i!, 10)].rol = s.value as Rol; });
    if (capas.filter((c) => c.rol === "terreno").length !== 1) { box.querySelector<HTMLDivElement>("#dxfMsg")!.textContent = "hace falta exactamente UNA capa con rol «terreno»"; return; }
    try { importarDxfDef(ents, capas, nombre); box.remove(); } catch (e) { box.querySelector<HTMLDivElement>("#dxfMsg")!.textContent = "✖ " + (e as Error).message; }
  };
}
$<HTMLButtonElement>("fImpDxf").addEventListener("click", () => $<HTMLInputElement>("fFileDxf").click());
$<HTMLInputElement>("fFileDxf").addEventListener("change", async (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (!f) return; abrirDxf(await f.text(), f.name.replace(/\.dxf$/i, "")); (e.target as HTMLInputElement).value = ""; });
document.addEventListener("dragover", (e) => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); });
document.addEventListener("drop", async (e) => {
  const f = e.dataTransfer?.files?.[0]; if (!f) return; e.preventDefault();
  if (/\.dxf$/i.test(f.name)) abrirDxf(await f.text(), f.name.replace(/\.dxf$/i, ""));
  else if (/\.(hgeo|txt)$/i.test(f.name)) { selModel.value = "hgeo"; edWrap.hidden = false; edText.value = await f.text(); applyHgeo(); }
});
(window as unknown as { __abrirDxf: (t: string, n?: string) => void }).__abrirDxf = (t, n = "prueba") => abrirDxf(t, n);
montarImportadorGeo5($<HTMLButtonElement>("fImpG5"), $<HTMLInputElement>("fFileG5"), dStatus);   // lo que exporta GEO5 (DXF de la malla, InputFile, Output_File_Geo.bin) → dibujo rápido con su paleta
$<HTMLButtonElement>("fGuardar").addEventListener("click", () => {
  const txt = edText.value.trim() ? edText.value : (def ? serializeHgeo(def) : "");
  const nombre = (txt.match(/^#\s*([^\n]+)/)?.[1] ?? "talud").trim().replace(/[^\w\-]+/g, "_").slice(0, 40) || "talud";
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([txt], { type: "text/plain" })); a.download = nombre + ".hgeo"; a.click(); URL.revokeObjectURL(a.href);
});
draw.onDsl = (line) => {
  if (line.toLowerCase() === "nuevo" || line.toLowerCase() === "new") { nuevoModelo(); return; }
  if (selModel.value !== "hgeo") { selModel.value = "hgeo"; edWrap.hidden = false; }
  edText.value = (edText.value.trimEnd() + "\n" + line).replace(/^\n/, "");
  applyHgeo();
};
cmdIn.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { const v = cmdIn.value; cmdIn.value = ""; draw.command(v); }
  else if (e.key === "Escape") { cmdIn.value = ""; draw.cancel(); }
  else if (e.key === "F3" || e.key === "F8" || e.key === "F9") { e.preventDefault(); draw.command(e.key.toLowerCase()); }
});
window.addEventListener("keydown", (e) => {   // entrada dinámica: si escribes con el ratón sobre el lienzo, va a la línea de órdenes
  const tag = (e.target as HTMLElement)?.tagName; if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement)?.isContentEditable) return;          // un número de deslizador en edición no va a la línea de órdenes
  if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) { cmdIn.focus(); }
});
draw.onChange = (d) => {
  for (const st of d.stages) delete st.geo5; $<HTMLInputElement>("snap").checked = draw.state.snap; $<HTMLInputElement>("osnap").checked = draw.state.osnap; $<HTMLInputElement>("ortho").checked = draw.state.ortho; applyDef(d, false);
  // una carga dibujada en la etapa N → se muestra la etapa N (si no, el ancla "no aparece")
  // (solo se cambia la etapa VISIBLE; el recálculo de todas ya lo lanzó applyDef y redraw la pinta al llegar)
  const t = draw.state.tool; if ((t === "sobrecarga" || t === "ancla") && model && draw.state.stage < model.stages.length && String(draw.state.stage) !== selStage.value) { selStage.value = String(draw.state.stage); fillStepSelect(); redraw(); }
};

btn.addEventListener("click", () => run(base!.stages.map((_, i) => i).slice(0, parseInt(selN.value))));
selN.addEventListener("change", () => { const n = parseInt(selN.value); const falta = base!.stages.map((_, i) => i).slice(0, n).filter((i) => !stages[i] || stages[i]!.stale); if (falta.length) run(falta); });
const EJEMPLOS_HGEO: Record<string, string> = { manabi_etapas: MANABI_ETAPAS_HGEO, manabi_etapas_e: MANABI_ETAPAS_E_HGEO, manabi_muro: MANABI_MURO_HGEO, talud_gwt: TALUD_GWT_HGEO, talud_ru: TALUD_RU_HGEO, talud_poros: TALUD_POROS_HGEO };
montarTipos({ abrir: (t) => { mostrarZapata(false); selModel.value = "hgeo"; edText.value = t; applyHgeo(); } });   // lista «Tipo de talud» (plantillas)
montarZapata(() => { selModel.value = "models/demo04.json"; selModel.dispatchEvent(new Event("change")); });
montarMuro(() => { selModel.value = "models/demo04.json"; selModel.dispatchEvent(new Event("change")); });
montarMenus();
// pestaña «Analítico vs FEM»: se calcula al abrirla (y al llegar resultados con la pestaña abierta)
let marcasAna: { x: number; z: number; t: string }[] | undefined;
function pintarAnalitico() {
  const box = document.getElementById("analitico"); if (!box || box.hidden || !model) return;
  try {
    const r = calcAnalitico(def ?? (selModel.value.includes("demo04") ? parseHgeo(DEMO04_HGEO) : null), model, stages, (window as unknown as { __tipo?: { tipo?: string; p?: Record<string, number> } }).__tipo);
    box.innerHTML = r.html; marcasAna = r.marcas;
    if (r.lem) draw.lem = { circle: r.lem.circle, slices: r.lem.slices, fs: r.lem.fs, method: r.lem.method, x0: r.lem.x0, x1: r.lem.x1 };
    redraw(); draw.render();
  } catch (e) { box.textContent = "✖ " + (e as Error).message; }
}
window.addEventListener("analitico", () => setTimeout(pintarAnalitico, 30));
window.addEventListener("analitico-fuera", () => { if (!marcasAna) return; marcasAna = undefined; if (selMetodo.value === "fem") draw.lem = null; redraw(); draw.render(); });
$<HTMLSelectElement>("inicial").addEventListener("change", (e) => {   // estado inicial: en un tipo con ese parámetro lo cambia el tipo; si no, la orden `inicial` del .hgeo
  const v = (e.target as HTMLSelectElement).value;
  if (ponerParamTipo("ini", v === "k0" ? 1 : v === "k0nulo" ? 2 : 0)) return;
  const L = edText.value.replace(/\s+$/, "").split("\n").filter((l) => !/^\s*inicial\b/.test(l)), i = L.findIndex((l) => /^\s*etapa\b/.test(l));
  L.splice(i < 0 ? L.length : i, 0, `inicial ${v === "k0nulo" ? "k0 nulo" : v}`); edText.value = L.join("\n") + "\n"; selModel.value = "hgeo"; applyHgeo();
});   // barra de menús (Archivo · Geometría · Suelos · Etapas · Malla · Calcular · Resultados · Ayuda), panel «Datos» plegable y pestañas de resultados
selModel.addEventListener("change", () => {
  // CIMENTACIONES: otro módulo dentro de la misma app (GEO5 Spread Footing); no toca el talud
  if (selModel.value === "zapata_guerra") { mostrarMuro(false); mostrarZapata(true); return; }
  if (selModel.value === "muro_geo5") { mostrarZapata(false); mostrarMuro(true); return; }          // el Cantilever Wall de GEO5 solo (sin el talud)
  mostrarZapata(false); mostrarMuro(false);
  if (selModel.value === "muro") { edWrap.hidden = false; edText.value = MURO_HGEO; applyHgeo(); return; }   // ejemplo del muro, de un clic
  if (selModel.value === "manabi") { edWrap.hidden = false; edText.value = MANABI_HGEO; applyHgeo(); return; }   // muro de Manabí con Vs (dinámico)
  const ej = EJEMPLOS_HGEO[selModel.value];   // muro de Manabí POR ETAPAS (Mohr-Coulomb, las 7 etapas de GeoFEM)
  if (ej) { edWrap.hidden = false; edText.value = ej; applyHgeo(); return; }
  if (selModel.value === "hgeo") { edWrap.hidden = false; if (!edText.value.trim()) edText.value = DEMO04_HGEO; applyHgeo(); } else loadFixture(selModel.value);
});
edApply.addEventListener("click", applyHgeo);
edText.addEventListener("keydown", (ev) => { if (ev.ctrlKey && ev.key === "Enter") applyHgeo(); });
selStage.addEventListener("change", () => { const i = visibleStage(); buildStageTabs(); actualizarMuro(def, i); if (!stages[i] || stages[i]!.stale) run([i]); else { fillStepSelect(); redraw(); } });
selMeshMode.addEventListener("change", () => { chkMesh.checked = selMeshMode.value === "edges"; });
$("aguaAplicar").addEventListener("click", () => {
  if (!base?.agua) return;
  try { base = { ...base, agua: textoAAgua(base.agua, txtAguaEd.value) }; model = base; msgAgua.textContent = "✓ aplicado"; msgAgua.style.color = "#2a7a2a"; }
  catch (e) { msgAgua.textContent = String((e as Error).message); msgAgua.style.color = "#c0392b"; return; }
  for (const st of stages) if (st) st.stale = true; if (chkAuto.checked) run([visibleStage()]); else redraw();
});
inpRu.addEventListener("change", () => { for (const st of stages) if (st) st.stale = true; if (chkAuto.checked) run([visibleStage()]); else redraw(); });
chkAgua.addEventListener("change", () => { for (const st of stages) if (st) st.stale = true; if (chkAuto.checked) run([visibleStage()]); else redraw(); });
for (const el of [selField, selStep, chkMesh, inpDef, selSurf, selMeshMode, selDefMode, $<HTMLSelectElement>("numeros")]) el.addEventListener("change", redraw);
inpDef.addEventListener("input", redraw);
for (const el of [chkDefFijo, chkColFijo]) el.addEventListener("change", () => { reajustarEscala(); redraw(); });
$<HTMLButtonElement>("reajustar").addEventListener("click", () => { reajustarEscala(); redraw(); });
engancharMuro(() => actualizarMuro(def, visibleStage()));
engancharDinamico({ modelo: () => base, def: () => def, plot: () => plot, canvas, redibujarEstatico: () => redraw() });
edText.value = DEMO04_HGEO;
setTool("ver");
// ?ejemplo=manabi_etapas (o cualquier valor de la lista «Ejemplo»): abre ese modelo directamente (enlace para compartir)
{
  const ej = new URLSearchParams(location.search).get("ejemplo"), tp = new URLSearchParams(location.search).get("tipo");
  if (tp && PLANTILLAS.some((t) => t.id === tp)) elegirTipo(tp);   // ?tipo=berma: abre ese tipo de talud
  else if (ej && Array.from(selModel.options).some((o) => o.value === ej)) { selModel.value = ej; selModel.dispatchEvent(new Event("change")); }
  else loadFixture(selModel.value);
}
