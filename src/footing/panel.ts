// PANEL «CIMENTACIONES · ZAPATA AISLADA» (GEO5 Spread Footing dentro de Hekatan Geotechnic, sin ventana aparte).
// Entradas a la izquierda; a la derecha la planta con el mapa de presión de contacto, el corte con el bulbo
// Δσz frente a m·σor (zona de influencia) y la tabla de resultados con su fuente (GEO5 / literatura).
import { Pane } from "tweakpane";
import { lupaTactil } from "../ui/lupaTactil";
import { calcularZapata, ZAPATA_GUERRA, type ZapataDatos, type ZapataResultado } from "./zapata";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Campo con su slider: rango [min, max] y paso en unidades «t» (t, t/m², t/m³…); en kN se escalan por 9.80665.
 *  Si el valor escrito sale del rango, el slider se AMPLÍA (no recorta). */
type Campo = { k: keyof ZapataDatos; et: string; u?: string; r: [number, number, number]; tip: string };
const GRUPOS: { t: string; c: Campo[] }[] = [
  { t: "Zapata", c: [
    { k: "B", et: "B (lado x)", u: "m", r: [0.5, 8, 0.05], tip: "ancho de la zapata en la dirección x" },
    { k: "L", et: "L (lado y)", u: "m", r: [0.5, 8, 0.05], tip: "largo de la zapata en la dirección y" },
    { k: "h", et: "canto h", u: "m", r: [0.2, 2, 0.05], tip: "espesor (canto) de la zapata" },
    { k: "Df", et: "Df (desde la rasante)", u: "m", r: [0, 5, 0.05], tip: "profundidad del fondo de la zapata bajo la rasante" },
    { k: "cx", et: "columna cx", u: "m", r: [0.2, 1.5, 0.05], tip: "lado x de la columna" },
    { k: "cy", et: "columna cy", u: "m", r: [0.2, 1.5, 0.05], tip: "lado y de la columna" },
    { k: "xc", et: "columna x_c", u: "m", r: [-1.5, 1.5, 0.01], tip: "posición del eje de la columna en x respecto al centro de la zapata (0 = centrada; ±(B−cx)/2 = de lindero). GEO5 suma N·x_c al momento" },
    { k: "yc", et: "columna y_c", u: "m", r: [-1.5, 1.5, 0.01], tip: "posición del eje de la columna en y respecto al centro de la zapata (0 = centrada; ±(L−cy)/2 = de lindero). GEO5 suma N·y_c al momento" },
    { k: "gc", et: "γ hormigón", u: "γ", r: [2, 2.6, 0.0001], tip: "peso unitario del hormigón (peso propio de zapata y columna)" },
    { k: "gr", et: "γ relleno", u: "γ", r: [1.4, 2.2, 0.01], tip: "peso unitario del relleno sobre la zapata" },
    { k: "Ec", et: "E hormigón", u: "MPa", r: [10000, 40000, 1], tip: "módulo del hormigón: rigidez relativa zapata/suelo (rígida si k > 1)" },
  ] },
  { t: "Suelo", c: [
    { k: "gamma", et: "γ", u: "γ", r: [1.2, 2.3, 0.01], tip: "peso unitario natural del suelo" },
    { k: "gsat", et: "γ saturado", u: "γ", r: [1.5, 2.4, 0.01], tip: "peso unitario saturado (bajo el nivel freático)" },
    { k: "phi", et: "φ", u: "°", r: [0, 45, 0.1], tip: "ángulo de fricción interna (efectivo)" },
    { k: "c", et: "c", u: "p", r: [0, 20, 0.1], tip: "cohesión efectiva" },
    { k: "cu", et: "c_u (no drenado)", u: "p", r: [0, 20, 0.1], tip: "resistencia al corte no drenada (solo con «no drenado»)" },
    { k: "zw", et: "N.F. (prof.)", u: "m", r: [0, 20, 0.05], tip: "profundidad del nivel freático bajo la rasante; marca «sin freático» para ∞" },
    { k: "Edef", et: "E_def", u: "MPa", r: [0, 300, 0.1], tip: "módulo de deformación del suelo (0 = no calcula el asiento de GEO5)" },
    { k: "nu", et: "ν", r: [0, 0.49, 0.01], tip: "coeficiente de Poisson del suelo" },
    { k: "m", et: "m (resist. estructural)", r: [0, 1, 0.01], tip: "coeficiente de resistencia estructural: la zona de influencia acaba donde Δσz = m·σor" },
    { k: "ks", et: "k_s (Winkler)", u: "F/m³", r: [0, 20000, 10], tip: "módulo de balasto (0 = sin Winkler)" },
  ] },
  { t: "Cargas (servicio, cabeza)", c: [
    { k: "N", et: "N", u: "F", r: [0, 1000, 0.5], tip: "carga axial de servicio en la cabeza de la columna" },
    { k: "Mx", et: "Mx", u: "F·m", r: [-200, 200, 0.1], tip: "momento alrededor de x (excentricidad en y)" },
    { k: "My", et: "My", u: "F·m", r: [-200, 200, 0.1], tip: "momento alrededor de y (excentricidad en x)" },
    { k: "Hx", et: "Hx", u: "F", r: [-100, 100, 0.1], tip: "cortante horizontal en x" },
    { k: "Hy", et: "Hy", u: "F", r: [-100, 100, 0.1], tip: "cortante horizontal en y" },
  ] },
  { t: "Exigencias", c: [
    { k: "FS", et: "FS vertical", r: [1, 5, 0.1], tip: "factor de seguridad exigido a la capacidad vertical (q_adm = R_d / FS)" },
    { k: "eAdm", et: "e relativa admisible", r: [0, 0.5, 0.001], tip: "excentricidad relativa admisible (1/3 ≈ 0.333)" },
  ] },
];
/** unidades que cambian con t ↔ kN (factor 9.80665) */
const ESCALA = new Set(["γ", "p", "F", "F·m", "F/m³"]);

let datos: ZapataDatos = { ...ZAPATA_GUERRA };
let montado = false;
// HOVER (cursor + valor): la última vista dibujada de cada lienzo, para pasar del píxel al mundo
let ultimo: ZapataResultado | null = null;
let vistaP: { x0: number; y0: number; sc: number; bx: number; by: number; bh: number } | null = null;
let vistaC: { xc: number; yg: number; sc: number; px0: number; pw: number; smax: number; zInf: number; W: number } | null = null;

function uni(u: string | undefined, d: ZapataDatos) {
  const t = d.unidad === "t";
  return ({ γ: t ? "t/m³" : "kN/m³", p: t ? "t/m²" : "kPa", F: t ? "t" : "kN", "F·m": t ? "t·m" : "kN·m", "F/m³": t ? "t/m³" : "kN/m³" } as Record<string, string>)[u ?? ""] ?? u ?? "";
}

/** Panel estilo TWEAKPANE (librería tweakpane v4): carpetas plegables, fila etiqueta · slider · número. Se reconstruye
 *  entero al cambiar t ↔ kN o cuando un número escrito sale del rango (el slider se AMPLÍA, no recorta). Los bindings
 *  apuntan a un objeto espejo `P`: `datos` solo cambia cuando el usuario mueve/escribe (el paso de Tweakpane nunca
 *  redondea a escondidas los valores del ejemplo). */
let pane: Pane | null = null;
const abiertas: Record<string, boolean> = {};
function construir() {
  const caja = $<HTMLDivElement>("zapCampos"), kU = datos.unidad === "t" ? 1 : 9.80665, D = datos as unknown as Record<string, number>;
  const dec = (paso: number) => Math.max(0, -Math.floor(Math.log10(paso) + 1e-9));
  pane?.dispose(); caja.innerHTML = "";
  pane = new Pane({ container: caja });
  const P: Record<string, number | boolean> = {};
  let forzado: { k: string; v: number } | null = null;   // número escrito fuera de rango → reconstruir con el rango ampliado
  for (const g of GRUPOS) {
    const fo = pane.addFolder({ title: g.t.toUpperCase(), expanded: abiertas[g.t] ?? true });
    fo.on("fold", (ev) => { abiertas[g.t] = ev.expanded; });
    for (const c of g.c) {
      const esc = c.u && ESCALA.has(c.u), paso = esc && kU !== 1 ? 10 ** Math.floor(Math.log10(c.r[2] * kU) + 1e-9) : c.r[2];
      const v = D[c.k], fin = Number.isFinite(v), nd = dec(paso);
      const lim = c.k === "xc" ? (datos.B - datos.cx) / 2 : c.k === "yc" ? (datos.L - datos.cy) / 2 : NaN;   // columna dentro de la zapata
      const r0 = Number.isNaN(lim) ? c.r[0] * (esc ? kU : 1) : -lim, r1 = Number.isNaN(lim) ? c.r[1] * (esc ? kU : 1) : lim;
      const mn = Math.min(r0, fin ? v : Infinity), mx = Math.max(r1, fin ? v : -Infinity);
      const u = uni(c.u, datos), label = u ? `${c.et} [${u}]` : c.et;
      if (c.k === "zw") {   // nivel freático: booleano «sin freático» + profundidad
        P.sinNF = !fin; P.zw = fin ? v : Math.min(mx, Math.max(mn, d0("zw")));
        const bNF = fo.addBinding(P, "sinNF", { label: "sin freático" });
        const bZ = fo.addBinding(P, "zw", { label, min: mn, max: mx, step: paso, format: (x: number) => x.toFixed(nd), disabled: !fin });
        bNF.element.title = "sin nivel freático (N.F. = ∞)"; bZ.element.title = c.tip;
        bNF.on("change", (ev) => { bZ.disabled = ev.value as boolean; datos.zw = ev.value ? Infinity : +(P.zw as number).toFixed(nd); pedirCalculo(); });
        bZ.on("change", (ev) => { if (P.sinNF) return; datos.zw = +(ev.value as number).toFixed(nd); pedirCalculo(); });
        continue;
      }
      P[c.k] = Number.isFinite(v) ? v : 0;
      const bi = fo.addBinding(P as Record<string, number>, c.k, { label, min: mn, max: mx, step: paso, format: (x: number) => x.toFixed(nd) });
      bi.element.title = c.tip; bi.element.dataset.k = c.k;
      bi.on("change", (ev) => {
        if (forzado?.k === c.k) return;               // Tweakpane lo recortó: vale lo escrito (se reconstruye)
        const nv = +ev.value.toFixed(nd); if (nv === D[c.k]) return;
        D[c.k] = nv; pedirCalculo();
      });
      // número escrito a mano: se lee ANTES que Tweakpane (captura) para ampliar el rango en vez de recortar
      bi.element.querySelector<HTMLInputElement>("input")?.addEventListener("change", (e) => {
        const t = (e.target as HTMLInputElement).value.trim().replace(",", "."), x = parseFloat(t);
        if (!Number.isNaN(x) && (x < mn || x > mx)) { forzado = { k: c.k, v: x }; D[c.k] = x; setTimeout(() => { forzado = null; construir(); calcular(); }, 0); }
      }, { capture: true });
    }
  }
  $<HTMLSelectElement>("zapMetodo").value = datos.metodo;
  $<HTMLSelectElement>("zapDren").value = datos.drenado ? "1" : "0";
  $<HTMLSelectElement>("zapUni").value = datos.unidad;
}
/** profundidad de arranque del slider del N.F. cuando el ejemplo no tiene freático */
const d0 = (_k: "zw") => 3;

/** recálculo en vivo sin trabarse: como mucho uno por cuadro de pantalla */
let pendiente = false;
function pedirCalculo() { if (pendiente) return; pendiente = true; requestAnimationFrame(() => { pendiente = false; calcular(); }); }

const f = (v: number, n = 3) => (Number.isFinite(v) ? v.toFixed(n) : "∞");

function calcular() {
  const out = $<HTMLDivElement>("zapOut");
  let r: ZapataResultado;
  try { r = calcularZapata(datos); }
  catch (e) { out.innerHTML = `<span style="color:#e5382b">✖ ${(e as Error).message}</span>`; return; }
  (window as unknown as { __zapata: unknown }).__zapata = { datos, r };
  const u = r.unidades, okV = r.FS >= datos.FS, okE = r.ert <= datos.eAdm;
  const okB = r.beta == null || r.beta <= datos.betaAdm;
  const chip = (ok: boolean, t: string) => `<span class="zchip ${ok ? "ok" : "no"}">${ok ? "✔" : "✖"} ${t}</span>`;
  const filas = r.lineas.map((l) => `<tr><td>${l.nombre}</td><td class="n">${f(l.valor, Math.abs(l.valor) < 0.01 && l.valor !== 0 ? 6 : 3)}</td><td>${l.unidad}</td><td class="src ${l.fuente === "GEO5" ? "g5" : "lit"}">${l.fuente}</td><td class="mut">${l.nota ?? ""}</td></tr>`).join("");
  out.innerHTML = `
    <div class="zres">
      <div class="zbig"><span>q<sub>ult</sub> = R<sub>d</sub></span><b>${f(r.Rd, 2)}</b> ${u.p}</div>
      <div class="zbig"><span>q<sub>adm</sub> = R<sub>d</sub>/${datos.FS}</span><b>${f(r.qadm, 2)}</b> ${u.p}</div>
      <div class="zbig"><span>σ sobre A<sub>ef</sub></span><b>${f(r.sigEf, 2)}</b> ${u.p}</div>
      <div class="zbig"><span>FS = R<sub>d</sub>/σ</span><b style="color:${okV ? "#7ee08a" : "#ff6b5b"}">${f(r.FS, 2)}</b></div>
    </div>
    <div style="margin:6px 0">${chip(okV, `capacidad vertical (FS ≥ ${datos.FS})`)} ${chip(okE, `excentricidad e<sub>t</sub> = ${f(r.ert)} ≤ ${datos.eAdm}`)} ${chip(r.FSh >= 1.5, `deslizamiento FS = ${r.FSh > 999 ? "∞" : f(r.FSh, 2)}`)} ${r.beta != null ? chip(okB, `distorsión β = 1/${Math.round(1 / Math.max(r.beta, 1e-9))} (≤ 1/${Math.round(1 / datos.betaAdm)})`) : ""}</div>
    <table class="ztab"><tr><th>magnitud</th><th>valor</th><th></th><th>fuente</th><th></th></tr>${filas}</table>
    <div class="mut" style="margin-top:4px">N<sub>q</sub> ${f(r.N.Nq)} · N<sub>c</sub> ${f(r.N.Nc)} · N<sub>γ</sub> ${f(r.N.Ng)} · s<sub>c,q,γ</sub> ${f(r.f.sc)}/${f(r.f.sq)}/${f(r.f.sg)} · d<sub>c,q,γ</sub> ${f(r.f.dc)}/${f(r.f.dq)}/${f(r.f.dg)} · i ${f(r.f.iq)} · q<sub>0</sub> ${f(r.q0)} · γ<sub>2</sub> ${f(r.g2)} · R<sub>c</sub>/R<sub>q</sub>/R<sub>γ</sub> ${f(r.Rc, 2)}/${f(r.Rq, 2)}/${f(r.Rg, 2)}</div>
    ${r.asiento ? `<div class="mut">asiento GEO5: característico ${f(r.asiento.sCar)} · centro ${f(r.asiento.sCen)} mm · bordes x ${f(r.asiento.sBx1)} / ${f(r.asiento.sBx2)} · y ${f(r.asiento.sBy1)} / ${f(r.asiento.sBy2)} mm · k = ${f(r.asiento.k, 2)} (${r.asiento.rigida ? "rígida" : "deformable"}) · giro x ${f(r.asiento.giroX, 4)} ‰</div>` : ""}
    ${r.winkler ? `<div class="mut">Winkler (k<sub>s</sub> = ${datos.ks}): medio ${f(r.winkler.sMed)} · máx ${f(r.winkler.sMax)} · mín ${f(r.winkler.sMin)} mm</div>` : ""}
    ${r.avisos.map((a) => `<div style="color:var(--oro)">· ${a}</div>`).join("")}`;
  ultimo = r; dibujarPlanta(r); dibujarCorte(r);
}

/** paleta tipo SAFE: azul = mínimo, rojo = máximo */
function color(t: number): string {
  const c = [[0, 0, 160], [0, 120, 255], [0, 200, 200], [60, 200, 60], [240, 220, 0], [255, 130, 0], [210, 0, 0]];
  const x = Math.max(0, Math.min(1, t)) * (c.length - 1), i = Math.min(c.length - 2, Math.floor(x)), w = x - i;
  return `rgb(${c[i].map((v, k) => Math.round(v + (c[i + 1][k] - v) * w)).join(",")})`;
}

function dibujarPlanta(r: ZapataResultado) {
  const cv = $<HTMLCanvasElement>("zapPlanta"), g = cv.getContext("2d")!, W = cv.width, H = cv.height;
  g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
  const d = datos, m = 70, sc = Math.min((W - 2 * m - 70) / d.B, (H - 2 * m) / d.L);
  const x0 = (W - 70) / 2 - d.B * sc / 2, y0 = H / 2 - d.L * sc / 2;
  const X = (x: number) => x0 + (x + d.B / 2) * sc, Y = (y: number) => y0 + (d.L / 2 - y) * sc;
  const { nx, ny, p } = r.mapa, pmax = r.sigMax, pmin = r.sigMin;   // escala de mín a máx (como SAFE)
  const dx = d.B / nx * sc, dy = d.L / ny * sc;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v = p[j * nx + i];
    g.fillStyle = v > 0 ? color((v - pmin) / Math.max(1e-9, pmax - pmin)) : "#e8e8e8";
    g.fillRect(x0 + i * dx, y0 + (ny - 1 - j) * dy, dx + 0.6, dy + 0.6);
  }
  // área efectiva (GEO5): rectángulo centrado en la resultante, rayado
  const ax = d.B - 2 * Math.abs(r.ex), ay = d.L - 2 * Math.abs(r.ey);
  g.save(); g.beginPath(); g.rect(X(r.ex - ax / 2), Y(r.ey + ay / 2), ax * sc, ay * sc); g.clip();
  g.strokeStyle = "rgba(255,255,255,.55)"; g.lineWidth = 1;
  for (let s = -H; s < W + H; s += 14) { g.beginPath(); g.moveTo(s, 0); g.lineTo(s + H, H); g.stroke(); }
  g.restore();
  g.strokeStyle = "#111"; g.lineWidth = 2; g.strokeRect(X(-d.B / 2), Y(d.L / 2), d.B * sc, d.L * sc);
  g.setLineDash([6, 4]); g.lineWidth = 1.5; g.strokeRect(X(r.ex - ax / 2), Y(r.ey + ay / 2), ax * sc, ay * sc); g.setLineDash([]);
  const xcol = d.xc ?? 0, ycol = d.yc ?? 0;
  g.lineWidth = 2; g.strokeRect(X(xcol - d.cx / 2), Y(ycol + d.cy / 2), d.cx * sc, d.cy * sc);
  g.strokeStyle = "#111"; g.lineWidth = 1; g.beginPath(); g.moveTo(X(xcol) - 6, Y(ycol)); g.lineTo(X(xcol) + 6, Y(ycol)); g.moveTo(X(xcol), Y(ycol) - 6); g.lineTo(X(xcol), Y(ycol) + 6); g.stroke();
  g.fillStyle = "#e00"; g.beginPath(); g.arc(X(r.ex), Y(r.ey), 5, 0, 7); g.fill();
  g.font = "13px Segoe UI"; g.fillStyle = "#111"; g.textAlign = "center";
  g.fillText(`B = ${d.B} m`, X(0), Y(-d.L / 2) + 22);
  g.save(); g.translate(X(-d.B / 2) - 16, Y(0)); g.rotate(-Math.PI / 2); g.fillText(`L = ${d.L} m`, 0, 0); g.restore();
  g.textAlign = "left"; g.fillText(`área efectiva GEO5 ${ax.toFixed(3)} × ${ay.toFixed(3)} m (rayada) · ● resultante (e = ${r.ex.toFixed(4)}, ${r.ey.toFixed(4)})`, 10, 18);
  g.fillText(`presión de contacto (zapata rígida, sin tracción) [${r.unidades.p}]`, 10, H - 10);
  // valores extremos en las esquinas más / menos cargadas
  // barra de color
  const bx = W - 78, by = 50, bh = H - 100;
  vistaP = { x0, y0, sc, bx, by, bh };
  for (let k = 0; k < bh; k++) { g.fillStyle = color(1 - k / bh); g.fillRect(bx, by + k, 18, 1.2); }
  g.strokeStyle = "#111"; g.lineWidth = 1; g.strokeRect(bx, by, 18, bh);
  g.fillStyle = "#111"; g.font = "12px Consolas";
  for (let k = 0; k <= 4; k++) { const v = pmax - (pmax - pmin) * k / 4; g.fillText(v.toFixed(2), bx - 2 - 44 + 66, by + k * bh / 4 + 4); }
  g.fillText(`máx ${r.sigMax.toFixed(3)}`, 10, 36); g.fillText(`mín ${r.sigMin.toFixed(3)}`, 10, 52);
}

function dibujarCorte(r: ZapataResultado) {
  const cv = $<HTMLCanvasElement>("zapCorte"), g = cv.getContext("2d")!, W = cv.width, H = cv.height;
  g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
  const d = datos, zInf = r.asiento?.zInf ?? 2 * d.B, prof = d.Df + zInf + 0.5;
  const sc = Math.min((H - 50) / prof, (W * 0.45) / (d.B + 1));
  const xc = W * 0.27, yg = 30;
  const X = (x: number) => xc + x * sc, Y = (z: number) => yg + z * sc;
  vistaC = { xc, yg, sc, px0: W * 0.6, pw: W * 0.37, smax: 0, zInf, W };
  // terreno y suelo
  g.fillStyle = "#efe2c4"; g.fillRect(0, Y(0), W * 0.55, H);
  g.strokeStyle = "#5a3d14"; g.lineWidth = 2; g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(W * 0.55, Y(0)); g.stroke();
  if (Number.isFinite(d.zw) && d.zw < prof) { g.strokeStyle = "#1e64d0"; g.setLineDash([8, 4]); g.beginPath(); g.moveTo(0, Y(d.zw)); g.lineTo(W * 0.55, Y(d.zw)); g.stroke(); g.setLineDash([]); g.fillStyle = "#1e64d0"; g.fillText("▽ N.F.", 6, Y(d.zw) - 4); }
  // zapata y columna
  g.fillStyle = "#b9b9b9"; g.fillRect(X(-d.B / 2), Y(d.Df - d.h), d.B * sc, d.h * sc); g.fillRect(X((d.xc ?? 0) - d.cx / 2), Y(-0.6), d.cx * sc, (d.Df - d.h + 0.6) * sc);
  g.strokeStyle = "#333"; g.lineWidth = 1.5; g.strokeRect(X(-d.B / 2), Y(d.Df - d.h), d.B * sc, d.h * sc); g.strokeRect(X((d.xc ?? 0) - d.cx / 2), Y(-0.6), d.cx * sc, (d.Df - d.h + 0.6) * sc);
  g.fillStyle = "#111"; g.font = "12px Segoe UI";
  g.fillText(`Df = ${d.Df} m`, X(d.B / 2) + 6, Y(d.Df) - 4); g.fillText(`φ = ${d.phi}°  c = ${d.c}  γ = ${d.gamma}`, 8, Y(d.Df) + 40);
  if (r.asiento) {
    g.strokeStyle = "#c33"; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(X(-d.B), Y(d.Df + zInf)); g.lineTo(X(d.B), Y(d.Df + zInf)); g.stroke(); g.setLineDash([]);
    g.fillStyle = "#c33"; g.fillText(`fin de la zona de influencia ${zInf.toFixed(2)} m bajo el fondo`, 8, Y(d.Df + zInf) - 4);
    // perfil Δσz y m·σor (derecha)
    const px0 = W * 0.6, pw = W * 0.37, per = r.asiento.perfil, smax = Math.max(...per.map((q) => q.ds), 1e-9);
    const PX = (v: number) => px0 + v / smax * pw;
    vistaC = { xc, yg, sc, px0, pw, smax, zInf, W };
    g.strokeStyle = "#333"; g.lineWidth = 1; g.beginPath(); g.moveTo(px0, Y(d.Df)); g.lineTo(px0, Y(d.Df + zInf + 0.3)); g.moveTo(px0, Y(d.Df)); g.lineTo(px0 + pw, Y(d.Df)); g.stroke();
    g.fillStyle = "rgba(60,170,60,.25)"; g.beginPath(); g.moveTo(PX(per[0].msor), Y(d.Df + per[0].z));
    for (const q of per) g.lineTo(PX(q.ds), Y(d.Df + q.z));
    for (let i = per.length - 1; i >= 0; i--) g.lineTo(PX(per[i].msor), Y(d.Df + per[i].z));
    g.closePath(); g.fill();
    g.strokeStyle = "#2a8a2a"; g.lineWidth = 2; g.beginPath(); per.forEach((q, i) => (i ? g.lineTo : g.moveTo).call(g, PX(q.ds), Y(d.Df + q.z))); g.stroke();
    g.strokeStyle = "#111"; g.lineWidth = 1.5; g.beginPath(); per.forEach((q, i) => (i ? g.lineTo : g.moveTo).call(g, PX(q.msor), Y(d.Df + q.z))); g.stroke();
    g.fillStyle = "#111"; g.fillText(`Δσz (verde, máx ${smax.toFixed(2)} ${r.unidades.p}) · m·σor (negro)`, px0, Y(d.Df) - 6);
    g.fillText(`asiento GEO5 = ${r.asiento.s.toFixed(3)} mm`, px0, Y(d.Df + zInf) + 18);
  } else {
    g.fillStyle = "#555"; g.fillText("sin E_def: no se calcula el asiento de GEO5", W * 0.6, Y(d.Df));
  }
}

/** Globo del hover (fondo oscuro, texto claro, como los de Struct/Math Studio), pegado al cursor sin salirse. */
let dedo = false, lineasDedo: string[] | null = null;          // con el dedo (lupaTactil) el globo va ENCIMA del dedo, fuera del lienzo
function globo(g: CanvasRenderingContext2D, px: number, py: number, lineas: string[], W: number, H: number) {
  if (dedo) { lineasDedo = lineas; return; }
  g.font = "12px Consolas"; const w = Math.max(...lineas.map((l) => g.measureText(l).width)) + 16, h = lineas.length * 16 + 10;
  let x = px + 14, y = py + 14; if (x + w > W - 4) x = px - 14 - w; if (y + h > H - 4) y = py - 14 - h; x = Math.max(4, x); y = Math.max(4, y);
  g.fillStyle = "rgba(20,28,40,.92)"; g.strokeStyle = "#f0b400"; g.lineWidth = 1;
  g.beginPath(); g.roundRect(x, y, w, h, 6); g.fill(); g.stroke();
  g.fillStyle = "#fff"; g.textAlign = "left"; lineas.forEach((l, i) => g.fillText(l, x + 8, y + 18 + i * 16));
}
/** píxel del evento → coordenadas del lienzo (el canvas se muestra escalado por CSS) */
function aLienzo(cv: HTMLCanvasElement, e: PointerEvent) {
  const R = cv.getBoundingClientRect(); return { px: (e.clientX - R.left) * cv.width / R.width, py: (e.clientY - R.top) * cv.height / R.height };
}

/** Hover de la planta: σ(x, y) = max(0, a + b·x + c·y), el MISMO plano que pinta el mapa (no se lee el color). */
function hoverPlanta(e: PointerEvent) {
  const cv = $<HTMLCanvasElement>("zapPlanta"), r = ultimo, v = vistaP; if (!r || !v) return;
  dibujarPlanta(r); const g = cv.getContext("2d")!, { px, py } = aLienzo(cv, e), d = datos;
  const x = (px - v.x0) / v.sc - d.B / 2, y = d.L / 2 - (py - v.y0) / v.sc;
  if (Math.abs(x) > d.B / 2 || Math.abs(y) > d.L / 2) return;   // fuera de la zapata: solo el mapa
  const { a, b, c } = r.mapa, s = Math.max(0, a + b * x + c * y);
  const ax = d.B - 2 * Math.abs(r.ex), ay = d.L - 2 * Math.abs(r.ey);
  const dentro = Math.abs(x - r.ex) <= ax / 2 && Math.abs(y - r.ey) <= ay / 2;
  g.strokeStyle = "#111"; g.lineWidth = 1; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(px, v.y0); g.lineTo(px, v.y0 + d.L * v.sc); g.moveTo(v.x0, py); g.lineTo(v.x0 + d.B * v.sc, py); g.stroke(); g.setLineDash([]);
  g.fillStyle = "#fff"; g.strokeStyle = "#111"; g.lineWidth = 1.5; g.beginPath(); g.arc(px, py, 4, 0, 7); g.fill(); g.stroke();
  // marca en la barra de colores
  const t = (s - r.sigMin) / Math.max(1e-9, r.sigMax - r.sigMin), yb = v.by + (1 - Math.max(0, Math.min(1, t))) * v.bh;
  g.fillStyle = "#111"; g.beginPath(); g.moveTo(v.bx - 2, yb); g.lineTo(v.bx - 10, yb - 5); g.lineTo(v.bx - 10, yb + 5); g.fill();
  g.strokeStyle = "#111"; g.lineWidth = 2; g.beginPath(); g.moveTo(v.bx, yb); g.lineTo(v.bx + 18, yb); g.stroke();
  globo(g, px, py, [`x = ${x.toFixed(3)} m   y = ${y.toFixed(3)} m`, `σ = ${s.toFixed(3)} ${r.unidades.p}${s <= 0 ? " (despegada)" : ""}`,
    dentro ? "dentro del área efectiva GEO5" : "fuera del área efectiva GEO5"], cv.width, cv.height);
}

/** Hover del corte: a la derecha el perfil Δσz / m·σor en la z del cursor (interpolación lineal de la MISMA polilínea
 *  que se dibuja); a la izquierda los datos de la zapata, la columna o el suelo. */
function hoverCorte(e: PointerEvent) {
  const cv = $<HTMLCanvasElement>("zapCorte"), r = ultimo, v = vistaC; if (!r || !v) return;
  dibujarCorte(r); const g = cv.getContext("2d")!, { px, py } = aLienzo(cv, e), d = datos, u = r.unidades;
  const xw = (px - v.xc) / v.sc, zw = (py - v.yg) / v.sc;   // x desde el eje, z desde la rasante
  if (px >= v.px0 - 10 && r.asiento) {   // perfil de esfuerzos
    const z = zw - d.Df, per = r.asiento.perfil; if (z < 0 || z > v.zInf + 0.3) return;
    g.strokeStyle = "#c33"; g.lineWidth = 1; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(v.px0, py); g.lineTo(v.px0 + v.pw, py); g.stroke(); g.setLineDash([]);
    const L = [`z = ${z.toFixed(3)} m bajo el fondo`];
    if (z > v.zInf) L.push("bajo la zona de influencia", "(Δσz < m·σor: no asienta)");
    else {
      let k = 0; while (k < per.length - 2 && per[k + 1].z < z) k++;
      const q0 = per[k], q1 = per[Math.min(k + 1, per.length - 1)], w = q1.z > q0.z ? Math.max(0, Math.min(1, (z - q0.z) / (q1.z - q0.z))) : 0;
      const ds = q0.ds + (q1.ds - q0.ds) * w, ms = q0.msor + (q1.msor - q0.msor) * w;
      const PX = (s: number) => v.px0 + s / v.smax * v.pw;
      for (const [s, col] of [[ds, "#2a8a2a"], [ms, "#111"]] as [number, string][]) { g.fillStyle = col; g.beginPath(); g.arc(PX(s), py, 4, 0, 7); g.fill(); }
      L.push(`Δσz   = ${ds.toFixed(3)} ${u.p}`, `m·σor = ${ms.toFixed(3)} ${u.p}`, "dentro de la zona de influencia");
    }
    globo(g, px, py, L, cv.width, cv.height); return;
  }
  if (px > v.W * 0.55 || zw < -0.6) return;
  const enZap = Math.abs(xw) <= d.B / 2 && zw >= d.Df - d.h && zw <= d.Df, enCol = Math.abs(xw - (d.xc ?? 0)) <= d.cx / 2 && zw >= -0.6 && zw < d.Df - d.h;
  g.strokeStyle = "#c33"; g.lineWidth = 1; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(0, py); g.lineTo(v.W * 0.55, py); g.stroke(); g.setLineDash([]);
  let L: string[];
  if (enZap) L = [(d.xc ?? 0) !== 0 || (d.yc ?? 0) !== 0 ? "zapata excéntrica" : "zapata", `B = ${d.B} m   L = ${d.L} m   h = ${d.h} m`, `Df = ${d.Df} m`, `φ = ${d.phi}°   c = ${d.c} ${u.p}   γ = ${d.gamma} ${uni("γ", d)}`];
  else if (enCol) L = ["columna", `cx = ${d.cx} m   cy = ${d.cy} m`, `x_c = ${d.xc ?? 0} m   y_c = ${d.yc ?? 0} m`, `N = ${d.N} ${uni("F", d)}   My = ${d.My} ${uni("F·m", d)}`, `Df = ${d.Df} m`];
  else if (zw >= 0) L = ["suelo", `z = ${zw.toFixed(3)} m bajo la rasante`, `φ = ${d.phi}°   c = ${d.c} ${u.p}   γ = ${d.gamma} ${uni("γ", d)}`, `Df = ${d.Df} m   B = ${d.B} m`];
  else return;
  globo(g, px, py, L, cv.width, cv.height);
}

/** Monta el panel una vez y engancha los selectores. */
export function montarZapata(volver: () => void): void {
  if (montado) return; montado = true;
  $<HTMLSelectElement>("zapMetodo").addEventListener("change", (e) => { datos.metodo = (e.target as HTMLSelectElement).value as ZapataDatos["metodo"]; calcular(); });
  $<HTMLSelectElement>("zapDren").addEventListener("change", (e) => { datos.drenado = (e.target as HTMLSelectElement).value === "1"; calcular(); });
  $<HTMLSelectElement>("zapUni").addEventListener("change", (e) => {
    const u = (e.target as HTMLSelectElement).value as "kN" | "t";
    if (u !== datos.unidad) {   // se convierten los valores (1 t = 9.80665 kN): el modelo es el mismo
      const k = u === "kN" ? 9.80665 : 1 / 9.80665, D = datos as unknown as Record<string, number>;
      for (const c of ["gc", "gr", "gamma", "gsat", "c", "cu", "ks", "N", "Mx", "My", "Hx", "Hy"]) D[c] = Math.round(D[c] * k * 1e4) / 1e4;
      datos.unidad = u;
    }
    construir(); calcular();
  });
  $<HTMLButtonElement>("zapVolver").addEventListener("click", volver);
  // hover con mouse y táctil (pointer events); al salir se repinta limpio
  for (const [id, fn] of [["zapPlanta", hoverPlanta], ["zapCorte", hoverCorte]] as [string, (e: PointerEvent) => void][]) {
    const cv = $<HTMLCanvasElement>(id); cv.style.touchAction = "pan-y";   // tocar = ver el valor; arrastrar en horizontal = recorrer; vertical sigue desplazando la página
    const raton = (e: PointerEvent) => { if (e.pointerType !== "touch") fn(e); };          // el dedo lo maneja lupaTactil (arrastre, lupa, globo encima)
    cv.addEventListener("pointermove", raton); cv.addEventListener("pointerdown", raton);
    lupaTactil(cv, {
      leer: (x, y) => { dedo = true; lineasDedo = null; try { fn({ clientX: x, clientY: y } as PointerEvent); } finally { dedo = false; } return lineasDedo; },
      limpiar: () => { if (ultimo) (id === "zapPlanta" ? dibujarPlanta : dibujarCorte)(ultimo); },
    });
    cv.addEventListener("pointerleave", (e) => { if (ultimo && e.pointerType !== "touch") (id === "zapPlanta" ? dibujarPlanta : dibujarCorte)(ultimo); });
  }
  $<HTMLButtonElement>("zapReset").addEventListener("click", () => { datos = { ...ZAPATA_GUERRA }; construir(); calcular(); });
}

/** Muestra (u oculta) el módulo de cimentaciones en lugar del de taludes/muros. */
export function mostrarZapata(on: boolean): void {
  $<HTMLElement>("zapsec").hidden = !on;
  Array.from(document.querySelectorAll<HTMLElement>("main > aside.panel, main > section.panel:not(#zapsec):not(#murosec)")).forEach((el) => { el.hidden = on; });
  if (on) { construir(); calcular(); }
}
