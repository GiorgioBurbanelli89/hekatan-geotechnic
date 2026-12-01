// Hover con el DEDO (src/ui/lupaTactil.ts): toques reales por CDP en un celular 412×915.
//  talud (#plot): mantener 400 ms y arrastrar en vertical → 3 PNG con valores distintos y la página quieta; arrastre horizontal inmediato = lectura;
//  arrastre vertical inmediato = desplaza la página; al soltar el globo sigue visible. Zapata (planta): lo mismo. PC con ratón: sin globo de lupa.
//   node tests/check_lupa_tactil.mjs [url] [outdir]
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire((process.env.USERPROFILE ?? "") + "/Documents/Hekatan Calc 1.0.0/hekatan-mathstudio-web/mcp/package.json");
const puppeteer = require("puppeteer");
const base = process.argv[2] || "http://localhost:4721/", out = process.argv[3] || "tests/shots/lupa"; mkdirSync(out, { recursive: true });
const b = await puppeteer.launch({ headless: true, executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", args: ["--no-sandbox"], protocolTimeout: 600000 });
const esp = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0; const ok = (c, t) => { console.log((c ? "  ✓ " : "  ✗ ") + t); if (!c) bad++; };
const errores = [];
async function pagina(movil, q) {
  const p = await b.newPage(); p.on("pageerror", (e) => errores.push(String(e)));
  if (movil) await p.emulate({ viewport: { width: 412, height: 915, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, userAgent: "Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36" });
  else await p.setViewport({ width: 1400, height: 900 });
  await p.goto(base + q + "&v=" + Date.now(), { waitUntil: "networkidle0" });
  return p;
}
const lupa = (p) => p.evaluate(() => { const g = document.getElementById("hk-lupa"), m = document.getElementById("hk-mira"); const r = g?.getBoundingClientRect(); return { visible: g?.style.display === "block", mira: m?.style.display === "block", texto: g?.textContent ?? "", bottom: r?.bottom ?? 0 }; });
async function arrastre(p, sel, nombre) {
  const cdp = await p.createCDPSession();
  const R = await p.evaluate((s) => { const e = document.querySelector(s); e.scrollIntoView({ block: "center" }); return null; }, sel); void R; await esp(600);
  const r = await p.evaluate((s) => { const q = document.querySelector(s).getBoundingClientRect(); return { x: q.left, y: q.top, w: q.width, h: q.height }; }, sel);
  const P = (u, v) => ({ x: Math.round(r.x + r.w * u), y: Math.round(r.y + r.h * v) });
  const toque = (type, q) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: q ? [{ x: q.x, y: q.y, id: 1, radiusX: 6, radiusY: 6, force: 1 }] : [] });
  const scr = () => p.evaluate(() => window.scrollY);
  // (1) mantener y arrastrar (vertical y en diagonal: sin la lupa eso desplazaría la página)
  const ruta = nombre === "talud" ? [P(.25, .62), P(.45, .70), P(.70, .55)] : [P(.30, .35), P(.40, .55), P(.50, .70)];
  const s0 = await scr(); await toque("touchStart", ruta[0]); await esp(450);
  const tx = [];
  for (let i = 0; i < 3; i++) {
    const a = i ? ruta[i - 1] : ruta[0], z = ruta[i];
    for (let k = 1; k <= 8; k++) { await toque("touchMove", { x: Math.round(a.x + (z.x - a.x) * k / 8), y: Math.round(a.y + (z.y - a.y) * k / 8) }); await esp(25); }
    await esp(120); const L = await lupa(p); tx.push(L.texto);
    ok(L.visible && L.mira && L.texto.length > 0, `${nombre}: lupa ${i + 1} «${L.texto.replace(/\n/g, " | ")}», globo ${Math.round(z.y - L.bottom)} px encima del dedo`);
    await p.screenshot({ path: `${out}/${nombre}_cel_${i + 1}.png` });
  }
  ok(new Set(tx).size === 3, `${nombre}: 3 valores distintos`);
  ok((await scr()) === s0, `${nombre}: la página no se movió durante la lupa`);
  await toque("touchEnd"); await esp(300);
  ok((await lupa(p)).visible, `${nombre}: al soltar el globo sigue visible`);
  // (2) arrastre HORIZONTAL inmediato = lectura continua
  const h0 = P(.25, .5), h1 = P(.75, .5); await toque("touchStart", h0); const th = [];
  for (let k = 1; k <= 6; k++) { await toque("touchMove", { x: Math.round(h0.x + (h1.x - h0.x) * k / 6), y: h0.y }); await esp(20); th.push((await lupa(p)).texto); }
  await toque("touchEnd"); ok(new Set(th).size >= 3, `${nombre}: arrastre horizontal inmediato lee ${new Set(th).size} valores`);
  // (3) arrastre VERTICAL inmediato = lo del navegador (desplazar): la lupa NO lo frena (ningún touchmove con preventDefault) y se apaga
  //     (el desplazamiento real se mira en el emulador: el CDP de escritorio no desplaza con toques sintéticos)
  await p.evaluate(() => { window.__frenados = 0; window.__movs = 0; addEventListener("touchmove", (e) => { window.__movs++; if (e.defaultPrevented) window.__frenados++; }, { passive: true }); });
  const s1 = await scr(), v0 = P(.5, .7); await toque("touchStart", v0);
  for (let k = 1; k <= 8; k++) { await toque("touchMove", { x: v0.x, y: v0.y - 30 * k }); await esp(16); }
  await toque("touchEnd"); await esp(400);
  const fr = await p.evaluate(() => [window.__frenados, window.__movs]);
  ok(fr[0] === 0 && fr[1] >= 7 && !(await lupa(p)).visible, `${nombre}: arrastre vertical inmediato: ${fr[1]} touchmove, ${fr[0]} frenados, lupa apagada → la página puede desplazarse`);
}
// ---- talud
{
  const p = await pagina(true, "?tipo=excavacion_muro");
  await p.waitForFunction(() => document.getElementById("tipoSrm") && /^1\.\d{3}$/.test(document.getElementById("tipoSrm").textContent.trim()), { timeout: 300000 });
  await arrastre(p, "#plot", "talud");
  await p.close();
}
// ---- zapata (planta)
{
  const p = await pagina(true, "?modelo=zapata_guerra");
  const hay = await p.evaluate(() => { const s = document.getElementById("modelo") || document.querySelector("select"); const sel = [...document.querySelectorAll("select")].find((x) => [...x.options].some((o) => o.value === "zapata_guerra")); if (!sel) return false; sel.value = "zapata_guerra"; sel.dispatchEvent(new Event("change", { bubbles: true })); return !!s; });
  await esp(2500);
  if (hay) await arrastre(p, "#zapPlanta", "zapata"); else ok(false, "zapata: no se encontró el selector de modelo");
  await p.close();
}
// ---- PC con ratón: igual que antes
{
  const p = await pagina(false, "?tipo=excavacion_muro");
  await p.waitForFunction(() => document.getElementById("tipoSrm") && /^1\.\d{3}$/.test(document.getElementById("tipoSrm").textContent.trim()), { timeout: 300000 });
  const r = await p.evaluate(() => { const q = document.getElementById("plot").getBoundingClientRect(); return { x: q.left, y: q.top, w: q.width, h: q.height }; });
  await p.mouse.move(r.x + r.w * .45, r.y + r.h * .6); await esp(150); await p.mouse.move(r.x + r.w * .47, r.y + r.h * .6); await esp(150);
  const t = await p.evaluate(() => document.getElementById("hover").textContent); const L = await lupa(p);
  ok(/=/.test(t) && !L.visible, `PC: ratón lee «${t}» en la línea de hover, sin globo de lupa`);
  await p.screenshot({ path: `${out}/talud_pc.png` });
  await p.close();
}
ok(errores.length === 0, `sin errores JS (${errores.slice(0, 3).join(" · ")})`);
await b.close(); console.log(bad ? `\n✗ ${bad} fallaron` : "\n✓ hover táctil bien"); process.exit(bad ? 1 : 0);
