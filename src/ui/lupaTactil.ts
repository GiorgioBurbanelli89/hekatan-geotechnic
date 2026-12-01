// HOVER CON EL DEDO (celular): 1-dic-2026, Jorge: «el hover solo funciona cuando presiono, no cuando arrastro».
// Antes: el toque se traducía a mousemove con touchstart/touchmove PASIVOS y `touch-action: pan-y` → al arrastrar en vertical el navegador
// desplazaba la página y dejaba de mandar touchmove (zapata: pointercancel). Además la lectura salía bajo el dedo.
// Ahora, sobre cada lienzo con hover:
//   · tocar                         → lee el valor en ese punto: globo ~60 px ENCIMA del dedo y una mira en el punto leído;
//   · arrastrar en horizontal       → lectura continua (pan-y: en horizontal no hay nada que desplazar);
//   · arrastrar en vertical         → desplaza la página, como siempre;
//   · mantener ~300 ms y arrastrar  → LUPA en cualquier dirección: el globo sigue al dedo en cada touchmove y la página no se mueve;
//   · al soltar el globo queda visible hasta el siguiente toque fuera del lienzo.
// Con el ratón no cambia nada (solo se escuchan eventos táctiles).

export type Lectura = string[] | null;
/** `leer(clientX, clientY)` hace la lectura en ese punto (la gráfica puede pintar su marca) y devuelve las líneas del globo, o null si no hay valor.
 *  `globo: false` = la gráfica ya pinta su propio globo (dentro del lienzo, encima del punto): solo se pone la mira. */
export type OpcLupa = { leer: (x: number, y: number) => Lectura; globo?: boolean; limpiar?: () => void };

const ESPERA = 300, HOLGURA = 10;
let globo: HTMLDivElement | null = null, mira: HTMLDivElement | null = null, dueno: OpcLupa | null = null;

function crea(): void {
  if (globo) return;
  const st = document.createElement("style"); st.id = "hk-lupa-css";
  st.textContent = `#hk-lupa{position:fixed;z-index:10050;display:none;pointer-events:none;background:rgba(20,28,40,.94);color:#fff;border:1px solid #f0b400;border-radius:6px;padding:4px 9px;font:12px/1.4 Consolas,monospace;white-space:pre;box-shadow:0 3px 10px rgba(0,0,0,.35)}
#hk-mira{position:fixed;z-index:10049;display:none;pointer-events:none;width:24px;height:24px;border:2px solid #f0b400;border-radius:50%;box-shadow:0 0 0 1px #000}
#hk-mira::before,#hk-mira::after{content:"";position:absolute;background:#f0b400}#hk-mira::before{left:50%;top:-45%;width:2px;height:190%;margin-left:-1px}#hk-mira::after{top:50%;left:-45%;height:2px;width:190%;margin-top:-1px}`;
  document.head.appendChild(st);
  globo = document.createElement("div"); globo.id = "hk-lupa"; document.body.appendChild(globo);
  mira = document.createElement("div"); mira.id = "hk-mira"; document.body.appendChild(mira);
}
function apaga(): void {
  if (globo) globo.style.display = "none"; if (mira) mira.style.display = "none";
  const d = dueno; dueno = null; d?.limpiar?.();
}
function muestra(o: OpcLupa, x: number, y: number): void {
  crea(); if (dueno && dueno !== o) apaga(); dueno = o;
  const L = o.leer(x, y);
  mira!.style.left = `${x - 12}px`; mira!.style.top = `${y - 12}px`; mira!.style.display = "block";
  if (o.globo === false || !L || !L.length) { globo!.style.display = "none"; return; }
  globo!.textContent = L.join("\n"); globo!.style.display = "block";
  const w = globo!.offsetWidth, h = globo!.offsetHeight;
  let T = y - 60 - h; if (T < 4) T = Math.min(innerHeight - h - 4, y + 60);
  globo!.style.left = `${Math.max(4, Math.min(innerWidth - w - 4, x - w / 2))}px`; globo!.style.top = `${Math.max(4, T)}px`;
}
// un toque fuera de los lienzos (o desplazar la página) esconde la lectura
let enlazadoDoc = false;
function enlazaDoc(): void {
  if (enlazadoDoc) return; enlazadoDoc = true;
  addEventListener("touchstart", (e) => { if (dueno && !(e.target as HTMLElement)?.closest?.("[data-hk-lupa]")) apaga(); }, { capture: true, passive: true });
  addEventListener("scroll", () => { if (!gesto?.activo && dueno) apaga(); }, { capture: true, passive: true });
}
let gesto: { x0: number; y0: number; activo: boolean; tm: number; x: number; y: number } | null = null;

/** Engancha la lectura táctil a `el` (lienzo o su contenedor). */
export function lupaTactil(el: HTMLElement, o: OpcLupa): void {
  if ((el as unknown as { __hkLupa?: boolean }).__hkLupa) return; (el as unknown as { __hkLupa?: boolean }).__hkLupa = true;
  enlazaDoc(); el.dataset.hkLupa = "1";
  el.style.setProperty("-webkit-touch-callout", "none"); el.style.userSelect = "none"; el.style.setProperty("-webkit-user-select", "none");
  el.addEventListener("touchstart", (e) => {
    if (gesto) clearTimeout(gesto.tm);
    if (e.touches.length !== 1) { gesto = null; return; }
    const t = e.touches[0]; gesto = { x0: t.clientX, y0: t.clientY, x: t.clientX, y: t.clientY, activo: false, tm: 0 };
    muestra(o, t.clientX, t.clientY);
    gesto.tm = window.setTimeout(() => { if (!gesto) return; gesto.activo = true; try { navigator.vibrate?.(12); } catch { /* nada */ } muestra(o, gesto.x, gesto.y); }, ESPERA);
  }, { passive: true });
  el.addEventListener("touchmove", (e) => {
    if (!gesto) return;
    if (e.touches.length !== 1) { clearTimeout(gesto.tm); gesto = null; return; }
    const t = e.touches[0]; gesto.x = t.clientX; gesto.y = t.clientY;
    const dx = t.clientX - gesto.x0, dy = t.clientY - gesto.y0;
    if (!gesto.activo && Math.hypot(dx, dy) > HOLGURA) {
      clearTimeout(gesto.tm);
      if (Math.abs(dx) >= Math.abs(dy)) gesto.activo = true;          // horizontal: lectura continua (pan-y no lo usa para nada)
      else { gesto = null; apaga(); return; }                         // vertical inmediato: la página se desplaza
    }
    if (gesto.activo) { if (e.cancelable) e.preventDefault(); muestra(o, t.clientX, t.clientY); }
  }, { passive: false });
  const fin = () => { if (gesto) { clearTimeout(gesto.tm); gesto = null; } };
  el.addEventListener("touchend", fin, { passive: true }); el.addEventListener("touchcancel", fin, { passive: true });
  el.addEventListener("contextmenu", (e) => { if (gesto || dueno) e.preventDefault(); });          // mantener el dedo no abre el menú del navegador
}
/** Estado para las pruebas (tests/ y MCP). */
export function estadoLupa() { return { activo: !!gesto?.activo, visible: globo?.style.display === "block", mira: mira?.style.display === "block", texto: globo?.textContent ?? "" }; }
