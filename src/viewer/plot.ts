// Visor 2D (Canvas) del talud: campo por bandas con la ESCALA DE GEO5, malla T6, contorno, interfaz
// de suelos, rótulos de suelo, cargas de la etapa y barra de color. Calca talud_plot_lib.plot_stage.
import { FIELD_LABEL, FIELD_UNIT, FieldKind, geo5Cmap, geo5Levels, gridField } from "./geo5scale";

export type PlotModel = { X: number[]; Y: number[]; ELE: number[][]; EMAT: number[]; MAT: number[][]; Fs: number[]; Fa: number[]; MATNAMES?: string[]; RIGID?: boolean[] };

export type PlotOptions = {
  field: FieldKind;
  vals: Float64Array;       // campo nodal en mm (nodalField)
  title: string;
  stage: number;            // índice de etapa
  Fst?: Float64Array;       // cargas de la etapa SIN gravedad (sobrecargas y anclas) para dibujarlas
  showMesh: boolean;
  surface?: "iso" | "line" | "none";   // GEO5 «Surface»: isosuperficie (relleno) · isolínea · no visualizar
  gwt?: [number, number][];   // línea freática (GEO5 Water → GWT): se dibuja azul a trazos
  isolineas?: { pts: [number, number][]; label: string }[];   // GEO5 Water → Coefficient Ru / Pore pressure: una isolínea por interfaz, con su valor
  deformScale?: number;     // 0 = sin deformada
  u?: Float64Array; uel?: Float64Array;
  active?: ArrayLike<number>;   // construcción por etapas: 1/0 por elemento; los inactivos no se pintan (solo sus aristas)
  emat?: ArrayLike<number>;
  numeros?: "" | "nudos" | "elementos" | "ambos";
  /** campo CALCULADO pero uniforme (p. ej. desplazamientos de la fase inicial, que GEO5 pone a 0): en vez de dejar solo la malla,
   *  se pinta el valor en toda la región activa, la leyenda lleva ese único valor y este rótulo explica por qué */
  planoNota?: string;
  /** COLORES FIJOS: rango [vmin, vmax] de la barra que fijó el primer cálculo (los siguientes lo reutilizan: doble carga = colores más
   *  intensos con la MISMA leyenda; lo que sale del rango se pinta con el color del extremo). Sin él, min..max del campo. */
  rango?: [number, number];
  puntos?: number[];
  marcas?: { x: number; z: number; t: string }[];   // puntos de comparación del método analítico (P1, P2, …)            // PUNTOS PLÁSTICOS (x, z, x, z, …): marcadores sobre el mapa   // numerar nudos (esquinas) y/o elementos (menú Malla); con muchos se omite     // material de cada elemento EN ESA ETAPA (`etapa … asigna=`: el muro nace de hormigón en su etapa)
};

type Edge = { a: number; b: number; count: number; mats: Set<number> };

export class SlopePlot {
  /** tema oscuro (vídeos de Hekatan School: fondo negro de borde a borde, texto claro, sin recuadro) */
  dark = false;
  /** factor de escala de fuentes/márgenes/trazos (2 = lienzo 2x para vídeo) */
  k = 1;
  private edges: Edge[] = [];
  private ctx: CanvasRenderingContext2D;
  private cache: { key: string; img: ImageData; lv: number[]; cmap: [number, number, number][] } | null = null;
  hover: ((info: { x: number; z: number; v: number | null }) => void) | null = null;
  private last: { grid: ReturnType<typeof gridField>; tf: (x: number, z: number) => [number, number]; inv: (px: number, py: number) => [number, number] } | null = null;

  constructor(private canvas: HTMLCanvasElement, private m: PlotModel) {
    this.ctx = canvas.getContext("2d")!;
    this.setMesh(m);
    canvas.addEventListener("mousemove", (ev) => {
      if (!this.last || !this.hover) return;
      const r = canvas.getBoundingClientRect();
      const px = (ev.clientX - r.left) * (canvas.width / r.width), py = (ev.clientY - r.top) * (canvas.height / r.height);
      const [x, z] = this.last.inv(px, py);
      const g = this.last.grid;
      const i = Math.round((x - g.xmin) / (g.xmax - g.xmin) * (g.NX - 1)), j = Math.round((z - g.zmin) / (g.zmax - g.zmin) * (g.NZ - 1));
      const v = i >= 0 && i < g.NX && j >= 0 && j < g.NZ ? g.Z[j * g.NX + i] : NaN;
      this.hover({ x, z, v: Number.isNaN(v) ? null : v });
    });
    canvas.addEventListener("mouseleave", () => this.hover?.({ x: 0, z: 0, v: null }));
  }

  /** Malla nueva (otro modelo del DSL): rehace las aristas. */
  setMesh(m: PlotModel): void {
    this.m = m;
    const map = new Map<string, Edge>();
    for (let e = 0; e < m.ELE.length; e++) {
      const c = m.ELE[e];
      for (const [p, q] of [[0, 1], [1, 2], [2, 0]]) {
        const a = Math.min(c[p], c[q]), b = Math.max(c[p], c[q]), k = a + "," + b;
        let ed = map.get(k); if (!ed) { ed = { a, b, count: 0, mats: new Set() }; map.set(k, ed); }
        ed.count++; ed.mats.add(m.EMAT[e]);
      }
    }
    this.edges = Array.from(map.values());
  }

  /** Transformación mundo↔píxel del último dibujo (para la capa de herramientas). */
  mapping() { return this.last ? { tf: this.last.tf, inv: this.last.inv } : null; }

  /** HOJA EN BLANCO (borrador sin malla): márgenes a trazos y ejes, misma transformación que draw() para dibujar encima. */
  blank(m: { xmin: number; xmax: number; bottom: number }, top: number, title = ""): void {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height, k = this.k;
    const FG = this.dark ? "#f3ead0" : "#000", BG = this.dark ? "#000" : "#fff";
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
    const grid = { xmin: m.xmin, xmax: m.xmax, zmin: m.bottom, zmax: top, NX: 2, NZ: 2, Z: new Float64Array(4).fill(NaN) } as unknown as ReturnType<typeof gridField>;
    const mL = 62 * k, mR = 118 * k, mT = 40 * k, mB = 48 * k;
    const xr = grid.xmax - grid.xmin + 2, zr = grid.zmax - grid.zmin + 4;
    const sc = Math.min((W - mL - mR) / xr, (H - mT - mB) / zr);
    const pw = xr * sc, ph = zr * sc, x0 = mL + (W - mL - mR - pw) / 2, y0 = mT + (H - mT - mB - ph) / 2;
    const tf = (x: number, z: number): [number, number] => [x0 + (x - (grid.xmin - 1)) * sc, y0 + ph - (z - (grid.zmin - 1)) * sc];
    const inv = (px: number, py: number): [number, number] => [(px - x0) / sc + grid.xmin - 1, (y0 + ph - py) / sc + grid.zmin - 1];
    this.last = { grid, tf, inv };
    const [a, b] = tf(m.xmin, top), [c, d] = tf(m.xmax, m.bottom);
    ctx.strokeStyle = "rgba(208,138,62,0.85)"; ctx.setLineDash([6 * k, 4 * k]); ctx.lineWidth = 1.2 * k; ctx.strokeRect(a, b, c - a, d - b); ctx.setLineDash([]);
    ctx.fillStyle = "rgba(208,138,62,0.9)"; ctx.font = `${11 * k}px Segoe UI, Arial`; ctx.textAlign = "left"; ctx.textBaseline = "bottom";
    ctx.fillText(`márgenes  x = ${m.xmin} … ${m.xmax} m   fondo z = ${m.bottom} m`, a + 4 * k, b - 3 * k);
    ctx.strokeStyle = FG; ctx.lineWidth = 1 * k; ctx.strokeRect(x0, y0, pw, ph);
    ctx.fillStyle = FG; ctx.font = `${11 * k}px Segoe UI, Arial`; ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (let x = Math.ceil((grid.xmin - 1) / 5) * 5; x <= grid.xmax + 1; x += 5) { const [q] = tf(x, 0); ctx.fillText(String(x), q, y0 + ph + 4 * k); ctx.beginPath(); ctx.moveTo(q, y0 + ph); ctx.lineTo(q, y0 + ph - 4 * k); ctx.stroke(); }
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (let z = Math.ceil((grid.zmin - 1) / 5) * 5; z <= grid.zmax + 3; z += 5) { const [, q] = tf(0, z); ctx.fillText(String(z), x0 - 6 * k, q); ctx.beginPath(); ctx.moveTo(x0, q); ctx.lineTo(x0 + 4 * k, q); ctx.stroke(); }
    ctx.textAlign = "center"; ctx.textBaseline = "bottom"; ctx.fillText("x [m]", x0 + pw / 2, H - 4 * k);
    ctx.save(); ctx.translate(14 * k, y0 + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = "top"; ctx.fillText("z [m]", 0, 0); ctx.restore();
    ctx.font = `bold ${13 * k}px Segoe UI, Arial`; ctx.textBaseline = "bottom"; ctx.fillText(title, x0 + pw / 2, mT - 8 * k);
  }

  /** Sliders: materiales y cargas nuevas sin rehacer las aristas (misma malla). */
  setModel(m: PlotModel): void { this.m = m; }

  draw(o: PlotOptions): { lv: number[]; vmin: number; vmax: number; real?: [number, number] } {
    const { X, Y, MAT, Fs, Fa } = this.m, EMAT = o.emat ?? this.m.EMAT;
    const ELE = o.active ? this.m.ELE.filter((_, e) => o.active![e]) : this.m.ELE;
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    const FG = this.dark ? "#f3ead0" : "#000", BG = this.dark ? "#000" : "#fff";
    const k = this.k;   // 2 en modo vídeo: fuentes, márgenes y trazos al doble sobre un lienzo 2x (nitidez)
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
    // extremos de la barra = nudos ESQUINA
    let vmin = Infinity, vmax = -Infinity;
    const esRig = (e: number) => !!this.m.RIGID?.[EMAT[e] - 1];          // Rigid body (muro): no entra en la escala de colores
    this.m.ELE.forEach((el, e) => { if ((o.active && !o.active[e]) || esRig(e)) return; for (let k = 0; k < 3; k++) { const v = o.vals[el[k]]; if (v < vmin) vmin = v; if (v > vmax) vmax = v; } });
    if (!(vmax >= vmin)) for (const el of ELE) for (let k = 0; k < 3; k++) { const v = o.vals[el[k]]; if (v < vmin) vmin = v; if (v > vmax) vmax = v; }
    const flat = !(vmax - vmin > 1e-9);                 // sin campo (vista inicial): solo geometría
    const real: [number, number] = [vmin, vmax];
    if (o.rango && !flat && o.rango[1] - o.rango[0] > 1e-9) { vmin = o.rango[0]; vmax = o.rango[1]; }
    const lv = flat ? [0, 1] : geo5Levels(vmin, vmax), cmap = geo5Cmap(lv.length - 1);
    const grid = gridField(X, Y, ELE, o.vals);
    // marco: ejes con aspecto 1:1
    const mL = 62 * k, mR = 118 * k, mT = 40 * k, mB = 48 * k;
    const xr = grid.xmax - grid.xmin + 2, zr = grid.zmax - grid.zmin + 4;
    const sc = Math.min((W - mL - mR) / xr, (H - mT - mB) / zr);
    const pw = xr * sc, ph = zr * sc, x0 = mL + (W - mL - mR - pw) / 2, y0 = mT + (H - mT - mB - ph) / 2;
    const tf = (x: number, z: number): [number, number] => [x0 + (x - (grid.xmin - 1)) * sc, y0 + ph - (z - (grid.zmin - 1)) * sc];
    const inv = (px: number, py: number): [number, number] => [(px - x0) / sc + grid.xmin - 1, (y0 + ph - py) / sc + grid.zmin - 1];
    this.last = { grid, tf, inv };
    // relleno por bandas (rejilla → píxeles)
    const [ax0, az0] = tf(grid.xmin, grid.zmax), [ax1, az1] = tf(grid.xmax, grid.zmin);
    const iw = Math.max(1, Math.round(ax1 - ax0)), ih = Math.max(1, Math.round(az1 - az0));
    if (flat && o.planoNota) {   // campo uniforme calculado: toda la región activa del color del único valor
      const c0 = geo5Cmap(9)[0]; ctx.beginPath();
      this.m.ELE.forEach((el, e) => { if ((o.active && !o.active[e]) || esRig(e)) return; const [a0, b0] = tf(X[el[0]], Y[el[0]]); ctx.moveTo(a0, b0); for (let q = 1; q < 3; q++) { const [a1, b1] = tf(X[el[q]], Y[el[q]]); ctx.lineTo(a1, b1); } ctx.closePath(); });
      ctx.fillStyle = ctx.strokeStyle = `rgb(${c0[0]},${c0[1]},${c0[2]})`; ctx.lineWidth = 0.6 * k; ctx.fill(); ctx.stroke();
    }
    if (!flat) {
      // relleno por píxel con interpolación BILINEAL de la rejilla (como el contourf: bandas lisas, no
      // escalones de celda); una celda con NaN parcial se interpola con las esquinas válidas.
      const img = ctx.createImageData(iw, ih);
      const bandArr = new Int16Array(iw * ih).fill(-1);   // banda de cada píxel (isolíneas de GEO5 = cambio de banda)
      const d = img.data, NX = grid.NX, NZ = grid.NZ, Zg = grid.Z;
      const bgR = this.dark ? 0 : 255, bgG = bgR, bgB = bgR;
      for (let py = 0; py < ih; py++) {
        const gz = (grid.zmax - (py + 0.5) / ih * (grid.zmax - grid.zmin) - grid.zmin) / (grid.zmax - grid.zmin) * (NZ - 1);
        const j = Math.min(NZ - 2, Math.max(0, Math.floor(gz))), tz = Math.min(1, Math.max(0, gz - j));
        for (let px = 0; px < iw; px++) {
          const gx = (px + 0.5) / iw * (NX - 1);
          const i = Math.min(NX - 2, Math.max(0, Math.floor(gx))), tx = Math.min(1, Math.max(0, gx - i));
          const z00 = Zg[j * NX + i], z01 = Zg[j * NX + i + 1], z10 = Zg[(j + 1) * NX + i], z11 = Zg[(j + 1) * NX + i + 1];
          let vs = 0, ws = 0;
          const w00 = (1 - tx) * (1 - tz), w01 = tx * (1 - tz), w10 = (1 - tx) * tz, w11 = tx * tz;
          if (!Number.isNaN(z00)) { vs += w00 * z00; ws += w00; }
          if (!Number.isNaN(z01)) { vs += w01 * z01; ws += w01; }
          if (!Number.isNaN(z10)) { vs += w10 * z10; ws += w10; }
          if (!Number.isNaN(z11)) { vs += w11 * z11; ws += w11; }
          const q = (py * iw + px) * 4;
          if (ws <= 1e-12) { d[q] = bgR; d[q + 1] = bgG; d[q + 2] = bgB; d[q + 3] = 255; continue; }   // fuera del talud: color de fondo del tema (alpha 0 dejaba ver el CSS blanco del canvas)
          const v = vs / ws;
          const vc = Math.min(Math.max(v, lv[0]), lv[lv.length - 1]);
          let b = 0; while (b < lv.length - 2 && vc >= lv[b + 1]) b++;
          // rango diminuto (p. ej. |u| ~1e-6 mm al final de un sismo): geo5Levels puede dar menos bandas → índice acotado
          const c = cmap[Math.min(b, cmap.length - 1)] ?? [255, 255, 255]; d[q] = c[0]; d[q + 1] = c[1]; d[q + 2] = c[2]; d[q + 3] = 255;
          bandArr[py * iw + px] = b;
        }
      }
      if (o.surface === "line" || o.surface === "none") {   // GEO5: «isoline» = solo líneas de nivel sobre gris claro; «do not visualize» = gris liso
        const gray = this.dark ? 28 : 240;
        for (let i = 0; i < iw * ih; i++) if (bandArr[i] >= 0) { d[4 * i] = d[4 * i + 1] = d[4 * i + 2] = gray; }
        if (o.surface === "line") for (let py = 0; py < ih; py++) for (let px = 0; px < iw; px++) {
          const i = py * iw + px, b = bandArr[i]; if (b < 0) continue;
          for (const j of [px + 1 < iw ? i + 1 : -1, py + 1 < ih ? i + iw : -1]) {
            if (j < 0 || bandArr[j] < 0 || bandArr[j] === b) continue;
            const hi = Math.max(b, bandArr[j]), cc = cmap[Math.min(hi, cmap.length - 1)] ?? [0, 0, 0];
            for (const t of [i, j]) { d[4 * t] = cc[0] * 0.8; d[4 * t + 1] = cc[1] * 0.8; d[4 * t + 2] = cc[2] * 0.8; }
          }
        }
      }
      ctx.putImageData(img, Math.round(ax0), Math.round(az0));
    }
    // líneas de nivel finas (bordes de banda): se marcan cambiando de banda entre píxeles vecinos
    ctx.strokeStyle = "rgba(50,50,50,0.35)"; ctx.lineWidth = 0.5;
    // malla T6, interfaz, contorno
    const line = (a: number, b: number) => { const [p, q] = tf(X[a], Y[a]), [r, s] = tf(X[b], Y[b]); ctx.moveTo(p, q); ctx.lineTo(r, s); };
    // CONSTRUCCIÓN POR ETAPAS: las aristas salen SOLO de los elementos activos (lo excavado queda vacío: sin malla ni color);
    // el hueco se marca con su contorno a trazos finos y el rótulo «EXCAVADO»
    let edges = this.edges;
    if (o.active && Array.prototype.some.call(o.active, (v: number) => !v)) {
      const mapa = new Map<string, Edge>(), ina = new Map<string, number[]>();
      this.m.ELE.forEach((el, e) => { for (const [a, b] of [[el[0], el[1]], [el[1], el[2]], [el[2], el[0]]]) { const key = a < b ? a + "," + b : b + "," + a;
        if (o.active![e]) { const ed = mapa.get(key); if (ed) { ed.count++; ed.mats.add(EMAT[e]); } else mapa.set(key, { a, b, count: 1, mats: new Set([EMAT[e]]) }); }
        else { const q = ina.get(key); if (q) q[2]++; else ina.set(key, [a, b, 1]); } } });
      edges = Array.from(mapa.values());
      const fuera = [...ina.values()].filter((q) => q[2] === 1);
      if (fuera.length) {
        ctx.save(); ctx.beginPath(); ctx.strokeStyle = this.dark ? "rgba(255,255,255,0.45)" : "rgba(90,90,90,0.6)"; ctx.lineWidth = 1 * k; ctx.setLineDash([4 * k, 3 * k]);
        for (const [a, b] of fuera) line(a, b); ctx.stroke(); ctx.setLineDash([]);
        let sx = 0, sy = 0, n = 0; this.m.ELE.forEach((el, e) => { if (!o.active![e]) { sx += X[el[0]] + X[el[1]] + X[el[2]]; sy += Y[el[0]] + Y[el[1]] + Y[el[2]]; n += 3; } });
        const [p, q] = tf(sx / n, sy / n); ctx.font = `${11 * k}px Segoe UI, Arial`; ctx.fillStyle = this.dark ? "#bbb" : "#777"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("EXCAVADO", p, q); ctx.restore();
      }
    }
    if (o.showMesh) { ctx.beginPath(); ctx.strokeStyle = this.dark ? "rgba(255,255,255,0.35)" : "rgba(60,60,60,0.45)"; ctx.lineWidth = 0.5 * k; for (const e of edges) line(e.a, e.b); ctx.stroke(); }
    ctx.beginPath(); ctx.strokeStyle = FG; ctx.lineWidth = 1.6 * k; ctx.setLineDash([6 * k, 4 * k]); for (const e of edges) if (e.mats.size === 2) line(e.a, e.b); ctx.stroke(); ctx.setLineDash([]);
    ctx.beginPath(); ctx.strokeStyle = FG; ctx.lineWidth = 1.4 * k; for (const e of edges) if (e.count === 1) line(e.a, e.b); ctx.stroke();
    if (o.numeros && this.m.ELE.length <= 6000) {   // NUMERACIÓN (1-based, como GEO5): elementos en el centroide, nudos de esquina junto al punto
      ctx.save(); ctx.font = `${9 * k}px Consolas, monospace`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      if (o.numeros !== "nudos") { ctx.fillStyle = this.dark ? "#9fd0ff" : "#1f3fbf"; this.m.ELE.forEach((el, e) => { if (o.active && !o.active[e]) return; const [p, q] = tf((X[el[0]] + X[el[1]] + X[el[2]]) / 3, (Y[el[0]] + Y[el[1]] + Y[el[2]]) / 3); ctx.fillText(String(e + 1), p, q); }); }
      if (o.numeros !== "elementos") { ctx.fillStyle = this.dark ? "#ffd27f" : "#a0300a"; const vis = new Set<number>(); for (const el of this.m.ELE) for (let c = 0; c < 3; c++) vis.add(el[c]); for (const i of vis) { const [p, q] = tf(X[i], Y[i]); ctx.fillText(String(i + 1), p + 6 * k, q - 5 * k); } }
      ctx.restore();
    }
    if (o.gwt && o.gwt.length > 1) {   // freático: azul a trazos con ▽ en el extremo derecho (como GEO5)
      ctx.beginPath(); ctx.strokeStyle = this.dark ? "#6ab0ff" : "#1f3fff"; ctx.lineWidth = 1.6 * k; ctx.setLineDash([7 * k, 4 * k]);
      o.gwt.forEach((p, i) => { const [a, b] = tf(p[0], p[1]); if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b); });
      ctx.stroke(); ctx.setLineDash([]);
    }
    if (o.isolineas) { ctx.save(); ctx.beginPath(); const [ra, rb] = tf(Math.min(...X), Math.max(...Y)), [rc, rd] = tf(Math.max(...X), Math.min(...Y)); ctx.rect(ra, rb, rc - ra, rd - rb); ctx.clip(); }   // las isolíneas pueden pasar del fondo del modelo: recortar al marco
    if (o.isolineas) for (const q of o.isolineas) if (q.pts.length > 1) {   // isolíneas de Ru / presión de poros: azul a trazos con el valor al final
      ctx.beginPath(); ctx.strokeStyle = this.dark ? "#6ab0ff" : "#1f3fff"; ctx.lineWidth = 1.4 * k; ctx.setLineDash([7 * k, 4 * k]);
      q.pts.forEach((p, i) => { const [a, b] = tf(p[0], p[1]); if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b); });
      ctx.stroke(); ctx.setLineDash([]);
      const [la, lb] = tf(q.pts[q.pts.length - 1][0], q.pts[q.pts.length - 1][1]);
      ctx.fillStyle = this.dark ? "#6ab0ff" : "#1f3fff"; ctx.font = `${11 * k}px sans-serif`; ctx.textAlign = "right"; ctx.fillText(q.label, la - 4 * k, lb - 4 * k); ctx.textAlign = "left";
    }
    if (o.isolineas) ctx.restore();
    if (o.puntos?.length) {   // puntos de Gauss plásticos: cruces pequeñas (como los «plastic points» de GEO5/PLAXIS)
      ctx.save(); ctx.strokeStyle = this.dark ? "#ff6fd8" : "#c0007a"; ctx.lineWidth = 1 * k; ctx.beginPath(); const r = 2.2 * k;
      for (let i = 0; i < o.puntos.length; i += 2) { const [p, q] = tf(o.puntos[i], o.puntos[i + 1]); ctx.moveTo(p - r, q - r); ctx.lineTo(p + r, q + r); ctx.moveTo(p - r, q + r); ctx.lineTo(p + r, q - r); }
      ctx.stroke(); ctx.restore();
    }
    if (o.marcas?.length) {
      ctx.save(); ctx.font = `bold ${11 * k}px Segoe UI, Arial`; ctx.textAlign = "left"; ctx.textBaseline = "middle";
      for (const mk of o.marcas) { const [p, q] = tf(mk.x, mk.z); ctx.beginPath(); ctx.arc(p, q, 4 * k, 0, 2 * Math.PI); ctx.fillStyle = "#fff"; ctx.fill(); ctx.lineWidth = 1.5 * k; ctx.strokeStyle = "#000"; ctx.stroke(); ctx.fillStyle = this.dark ? "#fff" : "#000"; ctx.fillText(mk.t, p + 6 * k, q); }
      ctx.restore();
    }
    // MURO (región rígida): su contorno se remarca en gris hormigón, para verlo dentro del mapa de color
    const rig = this.m.RIGID;
    if (rig?.some((r) => r)) {
      const esMuro = (mm: number) => !!rig[mm - 1];
      // 20-nov-2026: el Rigid body NO lleva colores de resultados (GEO5 lo dibuja gris y rayado): se tapa el mapa con gris + achurado
      ctx.save(); ctx.beginPath();
      this.m.ELE.forEach((el, e) => { if ((o.active && !o.active[e]) || !esMuro(EMAT[e])) return; const [a0, b0] = tf(X[el[0]], Y[el[0]]); ctx.moveTo(a0, b0); for (let q = 1; q < 3; q++) { const [a1, b1] = tf(X[el[q]], Y[el[q]]); ctx.lineTo(a1, b1); } ctx.closePath(); });
      ctx.fillStyle = this.dark ? "#8c8c8c" : "#c8c8c8"; ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 0.8 * k; ctx.fill(); ctx.stroke(); ctx.clip();
      ctx.beginPath(); ctx.strokeStyle = this.dark ? "#555" : "#777"; ctx.lineWidth = 1 * k;
      for (let t = -H; t < W + H; t += 7 * k) { ctx.moveTo(t, H); ctx.lineTo(t + H, 0); }
      ctx.stroke(); ctx.restore();
      ctx.beginPath(); ctx.strokeStyle = this.dark ? "#cfcfcf" : "#3a3a3a"; ctx.lineWidth = 2.4 * k;
      if (o.emat) {   // materiales de la etapa: el contorno del muro = aristas de elementos de muro que no comparte otro elemento de muro activo
        const cnt = new Map<string, [number, number, number]>();
        this.m.ELE.forEach((el, e) => { if ((o.active && !o.active[e]) || !esMuro(EMAT[e])) return; for (const [p0, p1] of [[el[0], el[1]], [el[1], el[2]], [el[2], el[0]]]) { const k = p0 < p1 ? `${p0},${p1}` : `${p1},${p0}`; const c = cnt.get(k); if (c) c[2]++; else cnt.set(k, [p0, p1, 1]); } });
        for (const [p0, p1, c] of cnt.values()) if (c === 1) line(p0, p1);
      } else for (const e of edges) { const M = [...e.mats]; if (M.some(esMuro) && (e.count === 1 || M.some((mm) => !esMuro(mm)))) line(e.a, e.b); }
      ctx.stroke();
    }
    // deformada (opcional): contorno desplazado
    if (o.deformScale && o.u && o.uel) {
      ctx.beginPath(); ctx.strokeStyle = "#c0392b"; ctx.lineWidth = 1.2 * k;
      for (const e of this.edges) if (e.count === 1) {
        const f = o.deformScale;
        const [p, q] = tf(X[e.a] + f * (o.u[2 * e.a] - o.uel[2 * e.a]), Y[e.a] + f * (o.u[2 * e.a + 1] - o.uel[2 * e.a + 1]));
        const [r, s] = tf(X[e.b] + f * (o.u[2 * e.b] - o.uel[2 * e.b]), Y[e.b] + f * (o.u[2 * e.b + 1] - o.uel[2 * e.b + 1]));
        ctx.moveTo(p, q); ctx.lineTo(r, s);
      }
      ctx.stroke();
    }
    // rótulos de suelo en el centroide de cada material
    const cen = (mat: number) => { let sx = 0, sy = 0, n = 0; for (let e = 0; e < ELE.length; e++) if (EMAT[e] === mat) { const c = ELE[e]; sx += (X[c[0]] + X[c[1]] + X[c[2]]) / 3; sy += (Y[c[0]] + Y[c[1]] + Y[c[2]]) / 3; n++; } return [sx / n, sy / n]; };
    const box = (x: number, z: number, lines: string[]) => {
      const [px, py] = tf(x, z); ctx.font = `${11 * k}px Segoe UI, Arial`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 12 * k, h = lines.length * 14 * k + 6 * k;
      ctx.fillStyle = this.dark ? "rgba(20,17,10,0.88)" : "rgba(255,255,255,0.88)"; ctx.strokeStyle = FG; ctx.lineWidth = 0.8 * k;
      ctx.fillRect(px - w / 2, py - h / 2, w, h); ctx.strokeRect(px - w / 2, py - h / 2, w, h);
      ctx.fillStyle = FG; lines.forEach((l, i) => ctx.fillText(l, px, py - h / 2 + (10 + i * 14) * k));
    };
    for (let mi = 0; mi < MAT.length; mi++) {
      if (!Array.prototype.includes.call(EMAT, mi + 1)) continue;
      const [cxm, cym] = cen(mi + 1);
      const nm = this.m.MATNAMES?.[mi] ?? `SUELO ${mi + 1}`;
      // capas finas: cajas alternadas en x para que no se pisen
      if (this.m.RIGID?.[mi]) {   // MURO: φ y c no significan nada, y el rótulo iría encima del propio muro → a su izquierda
        if (MAT[mi][0] < 1e9) {   // `elastico=1`: hormigón con su propio E (no el Rigid body de GEO5, E = 1e9): rótulo arriba a la izquierda, fuera del muro
          box(cxm - 5, cym + 3.8, [nm + " · elástico", `E=${(MAT[mi][0] / 1e6).toFixed(1)} GPa · ν=${MAT[mi][1]} · γ=${+MAT[mi][4].toFixed(2)} kN/m³`, "no plastifica ni se reduce en la SRM"]);
          continue;
        }
        box(cxm - 4.5, cym, [nm + " · Rigid body (GEO5)", `E=${MAT[mi][0].toExponential(0).replace("e+", "·10^")} kPa · ν=${MAT[mi][1]} · γ=${+MAT[mi][4].toFixed(2)} kN/m³`, "no se deforma ni se reduce en la SRM"]);
        continue;
      }
      box(cxm + [0, -8, 8, -16, 16][mi % 5], cym - (mi === 1 ? 2.5 : 0), [nm, `φ=${+MAT[mi][2].toFixed(2)}°  c=${+MAT[mi][3].toFixed(2)} kPa`, `γ=${+MAT[mi][4].toFixed(2)} kN/m³`]);          // sin redondear a entero: γ 18.5 salía «19» y φ 29.97 «30.0»
    }
    // cargas de la etapa
    const arrow = (xa: number, za: number, xb: number, zb: number, lw: number) => {
      const [p, q] = tf(xa, za), [r, s] = tf(xb, zb); const ang = Math.atan2(s - q, r - p), hl = 7 * k;
      ctx.beginPath(); ctx.strokeStyle = FG; ctx.lineWidth = lw * k; ctx.moveTo(p, q); ctx.lineTo(r, s);
      ctx.moveTo(r, s); ctx.lineTo(r - hl * Math.cos(ang - 0.45), s - hl * Math.sin(ang - 0.45));
      ctx.moveTo(r, s); ctx.lineTo(r - hl * Math.cos(ang + 0.45), s - hl * Math.sin(ang + 0.45)); ctx.stroke();
    };
    ctx.fillStyle = FG; ctx.font = `${11 * k}px Segoe UI, Arial`; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
    // cargas de la etapa (sin gravedad): verticales puras = sobrecarga (flechas hacia abajo); con Fx = ancla
    const Fst = o.Fst ?? (() => { const f = new Float64Array(2 * X.length); if (o.stage >= 1) for (let d = 0; d < f.length; d++) f[d] += Fs[d]; if (o.stage >= 2) for (let d = 0; d < f.length; d++) f[d] += Fa[d]; return f; })();
    const xs: number[] = []; let zq = 0, sumQ = 0, fx = 0, fy = 0, ia = -1, best = 0;
    for (let i = 0; i < X.length; i++) {
      const px = Fst[2 * i], py = Fst[2 * i + 1];
      if (Math.abs(px) < 1e-9 && Math.abs(py) > 1e-9) { sumQ += py; if (py < 0) { arrow(X[i], Y[i] + 1.6, X[i], Y[i], 0.9); xs.push(X[i]); zq = Y[i]; } }   // el neto incluye los extremos positivos del reparto de GEO5
      else if (Math.abs(px) > 1e-9) { fx += px; fy += py; const v = Math.hypot(px, py); if (v > best) { best = v; ia = i; } }
    }
    if (xs.length) { const [p, q] = tf(xs.reduce((a, b) => a + b, 0) / xs.length, zq + 2.0); ctx.fillText(`q · L = ${(-sumQ).toFixed(0)} kN`, p, q); }
    if (ia >= 0) {
      const L = 4 / Math.hypot(fx, fy);
      arrow(X[ia], Y[ia], X[ia] + fx * L, Y[ia] + fy * L, 1.6);
      const [p, q] = tf(X[ia] - 0.4, Y[ia] + 0.6); ctx.textAlign = "right"; ctx.textBaseline = "bottom"; ctx.fillText(`ancla ${Math.hypot(fx, fy).toFixed(0)} kN`, p, q);
    }
    // ejes
    ctx.strokeStyle = FG; ctx.lineWidth = 1 * k; ctx.strokeRect(x0, y0, pw, ph);
    ctx.fillStyle = FG; ctx.font = `${11 * k}px Segoe UI, Arial`; ctx.textAlign = "center"; ctx.textBaseline = "top";
    const xt0 = Math.ceil((grid.xmin - 1) / 5) * 5;
    for (let x = xt0; x <= grid.xmax + 1; x += 5) { const [p] = tf(x, 0); ctx.fillText(String(x), p, y0 + ph + 4 * k); ctx.beginPath(); ctx.moveTo(p, y0 + ph); ctx.lineTo(p, y0 + ph - 4 * k); ctx.stroke(); }
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    const zt0 = Math.ceil((grid.zmin - 1) / 5) * 5;
    for (let z = zt0; z <= grid.zmax + 3; z += 5) { const [, q] = tf(0, z); ctx.fillText(String(z), x0 - 6 * k, q); ctx.beginPath(); ctx.moveTo(x0, q); ctx.lineTo(x0 + 4 * k, q); ctx.stroke(); }
    ctx.textAlign = "center"; ctx.textBaseline = "bottom"; ctx.fillText("x [m]", x0 + pw / 2, H - 4 * k);
    ctx.save(); ctx.translate(14 * k, y0 + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = "top"; ctx.fillText("z [m]", 0, 0); ctx.restore();
    ctx.font = `bold ${13 * k}px Segoe UI, Arial`; ctx.textBaseline = "bottom"; ctx.fillText(o.title, x0 + pw / 2, mT - 8 * k);
    // barra de color: MÍNIMO ARRIBA y máximo abajo, como la leyenda de la GUI de GEO5 (verificado 8-sep-2026 contra su captura)
    if (flat && o.planoNota) {   // leyenda de UN valor + rótulo (campo uniforme calculado, no «sin datos»)
      const bx = x0 + pw + 22 * k, bw = 18 * k, bh = 40 * k, by = y0 + ph / 2 - bh / 2, c0 = geo5Cmap(9)[0];
      ctx.fillStyle = `rgb(${c0[0]},${c0[1]},${c0[2]})`; ctx.fillRect(bx, by, bw, bh); ctx.strokeStyle = FG; ctx.lineWidth = 0.8 * k; ctx.strokeRect(bx, by, bw, bh);
      ctx.font = `${10 * k}px Segoe UI, Arial`; ctx.fillStyle = FG; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillText((Number.isFinite(vmin) ? vmin : 0).toFixed(2), bx + bw + 5 * k, by + bh / 2);
      ctx.save(); ctx.translate(bx + bw + 46 * k, y0 + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.font = `${11 * k}px Segoe UI, Arial`; ctx.fillText(`${FIELD_LABEL[o.field]} [${FIELD_UNIT[o.field]}]`, 0, 0); ctx.restore();
      ctx.font = `${12 * k}px Segoe UI, Arial`; const lines = o.planoNota.split("\n"), wb = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16 * k, hb = lines.length * 16 * k + 8 * k;
      const cx = x0 + pw / 2, cy = y0 + 18 * k + hb / 2;
      ctx.fillStyle = this.dark ? "rgba(20,17,10,0.9)" : "rgba(255,255,255,0.92)"; ctx.fillRect(cx - wb / 2, cy - hb / 2, wb, hb); ctx.strokeRect(cx - wb / 2, cy - hb / 2, wb, hb);
      ctx.fillStyle = FG; ctx.textAlign = "center"; lines.forEach((l, i) => ctx.fillText(l, cx, cy - hb / 2 + (12 + i * 16) * k));
    }
    if (flat) return { lv, vmin, vmax, real };
    const bx = x0 + pw + 22 * k, by = y0, bh = ph, bw = 18 * k, nb = lv.length - 1;
    for (let b = 0; b < nb; b++) {
      const t0 = (lv[b] - lv[0]) / (lv[nb] - lv[0]), t1 = (lv[b + 1] - lv[0]) / (lv[nb] - lv[0]);
      const c = cmap[b]; ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
      ctx.fillRect(bx, by + t0 * bh, bw, (t1 - t0) * bh);
    }
    ctx.strokeStyle = FG; ctx.lineWidth = 0.8 * k; ctx.strokeRect(bx, by, bw, bh);
    ctx.font = `${10 * k}px Segoe UI, Arial`; ctx.fillStyle = FG; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    let lastY = -1e9;
    // decimales según el paso de la escala (antes siempre 1: E_d,pl de 0–0.3 % salía «0.0 0.0 0.1 …»)
    const paso = Math.abs(lv[nb] - lv[0]) / Math.max(nb, 1), dec = paso > 0 ? Math.min(4, Math.max(1, Math.ceil(-Math.log10(paso)) + 1)) : 1;
    for (let b = 0; b <= nb; b++) {
      const t = (lv[b] - lv[0]) / (lv[nb] - lv[0]); const y = by + t * bh;
      ctx.beginPath(); ctx.moveTo(bx + bw, y); ctx.lineTo(bx + bw + 3 * k, y); ctx.stroke();
      if (Math.abs(y - lastY) < 10 * k && b < nb) continue;                 // rótulos que se pisan: el extremo manda
      if (b === nb && Math.abs(y - lastY) < 10 * k) { ctx.fillStyle = BG; ctx.fillRect(bx + bw + 4 * k, lastY - 6 * k, 40 * k, 12 * k); ctx.fillStyle = FG; }
      ctx.fillText(lv[b].toFixed(dec), bx + bw + 5 * k, y); lastY = y;
    }
    ctx.save(); ctx.translate(bx + bw + (34 + 6 * dec) * k, by + bh / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.font = `${11 * k}px Segoe UI, Arial`; ctx.fillText(`${FIELD_LABEL[o.field]} [${FIELD_UNIT[o.field]}]`, 0, 0); ctx.restore();
    // colores fijos: lo que se sale de la escala se pinta con el color del extremo y aquí se dice cuánto vale de verdad
    if (o.rango) { ctx.textAlign = "left"; ctx.font = `bold ${10 * k}px Segoe UI, Arial`; ctx.fillStyle = "#c0392b";
      if (real[0] < lv[0] - 1e-9) { ctx.textBaseline = "bottom"; ctx.fillText(`▲ ${real[0].toFixed(dec)}`, bx, by - 3 * k); }
      if (real[1] > lv[nb] + 1e-9) { ctx.textBaseline = "top"; ctx.fillText(`▼ ${real[1].toFixed(dec)}`, bx, by + bh + 3 * k); } }
    return { lv, vmin, vmax, real };
  }
}
