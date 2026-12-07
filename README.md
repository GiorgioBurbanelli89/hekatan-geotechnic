# Hekatan Geotechnic

[![Demo en vivo](https://img.shields.io/badge/%E2%96%B6%20demo-en%20vivo-2ea44f)](https://giorgioburbanelli89.github.io/hekatan-geotechnic/)
[![Licencia MIT](https://img.shields.io/badge/licencia-MIT-green)](LICENSE)

**Estabilidad de taludes y muros por elementos finitos en el navegador, con el mismo algoritmo que GEO5 GeoFEM.**

### ▶ Pruébalo ya · Try it now
**https://giorgioburbanelli89.github.io/hekatan-geotechnic/** — abre la Demo04 de GEO5 y la calcula en segundos.

![Demo04 de GEO5: talud en 3 etapas, estado de falla, FS = 1.6935 (GEO5: 1.69)](docs/img/demo04_talud_fs.png)

---

## Español

### Qué hace
- **Taludes por reducción de resistencia (SRM)**: elementos T6 en deformación plana, Mohr-Coulomb o Drucker-Prager, por **etapas** (peso propio, sobrecarga, anclaje…).
- **Métodos analíticos** a la par: Bishop y Fellenius (círculo), con la pestaña *Analítico vs FEM*.
- **Agua**: nivel freático, coeficiente Ru o presión de poros dada.
- **Muro en voladizo**: como *Rigid body* de GEO5, verificación de vuelco, deslizamiento y capacidad portante (Coulomb, Mazindrani, Jáky) y el muro en **sólidos H8 3D**.
- **Dinámico lineal** (Newmark, sismo en la base con acelerograma propio).
- **Editor `.hgeo` + dibujo + mallador propio**; importa DXF y resultados de GEO5.

![Muro en voladizo sobre talud: desplazamiento en el estado de falla](docs/img/muro_cantilever.png)

### Ejemplos (enlace directo `?ejemplo=`)
| Ejemplo | Enlace |
|---|---|
| Demo04 de GEO5 (malla exacta, 3 etapas) | [abrir](https://giorgioburbanelli89.github.io/hekatan-geotechnic/) |
| Muro cantilever (Rigid body + verificación + H8) | [?ejemplo=muro](https://giorgioburbanelli89.github.io/hekatan-geotechnic/?ejemplo=muro) |
| Talud con agua (freático o Ru) | [?ejemplo=talud_gwt](https://giorgioburbanelli89.github.io/hekatan-geotechnic/?ejemplo=talud_gwt) |
| Muro de Manabí por etapas (7 etapas) | [?ejemplo=manabi_etapas](https://giorgioburbanelli89.github.io/hekatan-geotechnic/?ejemplo=manabi_etapas) |
| Zapata aislada de Guerra (GEO5 Spread Footing) | [?ejemplo=zapata_guerra](https://giorgioburbanelli89.github.io/hekatan-geotechnic/?ejemplo=zapata_guerra) |
| Dibuja tu talud (editor `.hgeo`) | [?ejemplo=hgeo](https://giorgioburbanelli89.github.io/hekatan-geotechnic/?ejemplo=hgeo) |

### Cómo se verifica
- **GEO5 2024 GeoFEM, Demo04** (628 nudos, 287 T6, 3 etapas): reproduce a GEO5 **a 12 cifras por punto de Gauss**; el registro de iteraciones coincide **142/142 a 0.0e+00**. FS de la etapa 1 en la web: 1.6935 (GEO5: 1.69).
- **Taludes con agua**: GEO5 da FS 1.98 → 1.76 (freático) y 1.98 → 1.42 (Ru = 0.3); los ejemplos llevan esos valores para comparar.
- **Muro en sólidos H8** contra SAP2000 por OAPI, nudo a nudo: peor diferencia **4e-9 %** (612 nudos, 330 hexaedros).
- **Verificación analítica**: Coulomb con δ = 0 y trasdós vertical se reduce a Rankine a 1e-16.

---

## English

**Finite-element slope and retaining-wall stability in the browser, using the same algorithm as GEO5 GeoFEM.**

**▶ Try it now:** https://giorgioburbanelli89.github.io/hekatan-geotechnic/

- Strength-reduction (SRM) with T6 plane-strain elements, Mohr-Coulomb or Drucker-Prager, staged construction; Bishop/Fellenius side by side.
- Water table, Ru or given pore pressure; cantilever wall as GEO5 *Rigid body* with overturning/sliding/bearing checks and 3D H8 solids; linear dynamic (Newmark).
- `.hgeo` editor, drawing and own mesher; DXF and GEO5 results import. Examples open with `?ejemplo=<id>` (table above).
- **Verification:** GEO5 2024 Demo04 matched to 12 digits per Gauss point (142/142 iterations identical); H8 wall vs SAP2000 4e-9 %.
- Interface in Spanish (no English UI yet); result field names follow GEO5 (in English).

---

## Familia Hekatan · Hekatan family
| Programa | Para qué · What for | Abrir |
|---|---|---|
| **Hekatan Struct** | Estructuras FEM · structural FEM | [web](https://giorgioburbanelli89.github.io/hekatan-struct-lineal/workspace/) |
| **Hekatan Geotechnic** | Taludes y muros (GeoFEM) · slopes & walls | [web](https://giorgioburbanelli89.github.io/hekatan-geotechnic/) |
| **Hekatan CAE (demos)** | Conexiones y piezas, resultados ya calculados · connections, precomputed results | [web](https://giorgioburbanelli89.github.io/hekatan-cae-demos/) |
| **Hekatan LISP** | Hojas de cálculo simbólicas · symbolic worksheets | [web](https://giorgioburbanelli89.github.io/hekatan-lisp/) |
| **Hekatan Math Studio** | Ecuaciones por nodos, simbólico, CAD · node-based equations | [web](https://giorgioburbanelli89.github.io/hekatan-mathstudio-web/) |
| **Hekatan Lab** | MATLAB `.m` → reporte · MATLAB `.m` → report | [web](https://giorgioburbanelli89.github.io/hekatan-lab/) · [Windows](https://github.com/GiorgioBurbanelli89/hekatan-lab/releases/latest) |
| **Hekatan Code** | Una hoja en 20+ lenguajes · one sheet, 20+ languages | [web](https://giorgioburbanelli89.github.io/hekatan-code/) |
| **Hekatan Modelos** | Formatos de archivo para escribir modelos (también con IA) · file formats | [repo](https://github.com/GiorgioBurbanelli89/hekatan-modelos) |

## Canales · Channels
[YouTube @hekatanengineers](https://www.youtube.com/@hekatanengineers) ·
[Telegram Hekatan Struct](https://t.me/+O8LNWA-kfuszZmI5) ·
[Telegram Hekatan Engineers](https://t.me/+q4ncaHE85t43Yjgx) ·
[LinkedIn — Jorge Burbano](https://www.linkedin.com/in/jorge-burbano-037444113/) ·
[TikTok @hekatan.engineers](https://www.tiktok.com/@hekatan.engineers)

## Licencia · License
MIT — ver [LICENSE](LICENSE). Es una ayuda de ingeniería: la revisión con la norma y la firma son del ingeniero responsable.

Detalle técnico (muro = Rigid body, los tres caminos, verificación analítica, sólidos H8, comandos npm): [docs/TECNICO.md](docs/TECNICO.md).
