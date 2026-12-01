// GeoFEM de Hekatan Geotechnic en C++ → WASM. Mismo algoritmo, misma secuencia de operaciones que
// solver.ts (port fiel de talud_geo5_hek.py = GEO5 a 12 cifras). Sin Eigen: LU en banda no simétrica
// con Cuthill-McKee inverso, como el skyline de GEO5.
//
// API C (ver geofemWasm.ts):
//   int    geofem_create(nn, ne, X, Y, ELE(6*ne), EMAT(ne), nfixed, FIXED, nmat, MAT(6*nmat))
//   void   geofem_set_rigid(h, rigid(nmat), nmat)   // 1 = region elastica (muro: Rigid body de GEO5)
//   void   geofem_set_mat(h, MAT)                     // φ y c por corrida (E, ν, γ requieren create)
//   double geofem_run_stage(h, F(ndof), recomputeGravity, out_u, out_uel, out_steps_srf, out_steps_u, max_steps)
//          devuelve FS; escribe u, uel y los peldaños convergidos (n en geofem_nsteps)
//   int    geofem_nsteps(h); double* geofem_gravity(h); void geofem_destroy(h)
//   El log sale línea a línea por Module.geoLog(str) (EM_ASM).
#include <cmath>
#include <cstdio>
#include <cstdarg>
#include <cstdlib>
#include <cstring>
#include <vector>
#include <array>
#include <string>
#include <algorithm>
#include <emscripten.h>

using std::vector;

static void LOG(const std::string& s) {
  EM_ASM({ if (Module.geoLog) Module.geoLog(UTF8ToString($0)); }, s.c_str());
}
static std::string fmt(const char* f, ...) {
  char buf[512]; va_list ap; va_start(ap, f); vsnprintf(buf, sizeof buf, f, ap); va_end(ap); return buf;
}

// ---------------- banda ----------------
// PERFIL (1-dic-2026): la banda de RCM guarda muchos ceros. En la eliminación, la fila pivote k solo tiene no nulos hasta hi[k]
// (su último no nulo, ya definitivo al pivotar) y las filas de L empiezan en lo[i]; restar l·0 o sumar 0·x no cambia ni un bit,
// así que limitar los bucles al perfil da EXACTAMENTE los mismos números que la banda completa (Demo04 142/142, etapas, dinámico)
// y factoriza/resuelve varias veces más rápido.
struct Band {
  int n = 0, b = 0, w = 0; vector<double> a; vector<int> lo, hi;
  void init(int n_, int b_) { n = n_; b = b_; w = 2 * b + 1; a.assign((size_t)n * w, 0.0); lo.clear(); hi.clear(); }
  void clear() { std::fill(a.begin(), a.end(), 0.0); lo.clear(); hi.clear(); }
  inline void add(int i, int j, double v) { a[(size_t)i * w + (j - i + b)] += v; }
  bool factor() {
    hi.assign(n, 0); lo.assign(n, 0);
    for (int k = 0; k < n; k++) {
      double pk = a[(size_t)k * w + b];
      if (!(std::fabs(pk) > 1e-300) || !std::isfinite(pk)) { lo.clear(); hi.clear(); return false; }
      int iEnd = std::min(n - 1, k + b);
      double* rowK = &a[(size_t)k * w + (b - k)];
      int hk = k; for (int j = iEnd; j > k; j--) if (rowK[j] != 0.0) { hk = j; break; }
      hi[k] = hk;
      for (int i = k + 1; i <= iEnd; i++) {
        double* rowI = &a[(size_t)i * w + (b - i)];
        double l = rowI[k] / pk;
        if (l == 0.0) continue;
        rowI[k] = l;
        for (int j = k + 1; j <= hk; j++) rowI[j] -= l * rowK[j];
      }
    }
    for (int i = 0; i < n; i++) { const double* rowI = &a[(size_t)i * w + (b - i)]; int j0 = std::max(0, i - b), li = i; for (int j = j0; j < i; j++) if (rowI[j] != 0.0) { li = j; break; } lo[i] = li; }
    return true;
  }
  void solve(const double* rhs, double* x) const {
    const bool perfil = (int)lo.size() == n;
    for (int i = 0; i < n; i++) x[i] = rhs[i];
    for (int i = 0; i < n; i++) {
      const double* rowI = &a[(size_t)i * w + (b - i)];
      int j0 = perfil ? lo[i] : std::max(0, i - b); double s = x[i];
      for (int j = j0; j < i; j++) s -= rowI[j] * x[j];
      x[i] = s;
    }
    for (int i = n - 1; i >= 0; i--) {
      const double* rowI = &a[(size_t)i * w + (b - i)];
      int j1 = perfil ? hi[i] : std::min(n - 1, i + b); double s = x[i];
      for (int j = i + 1; j <= j1; j++) s -= rowI[j] * x[j];
      x[i] = s / rowI[i];
    }
  }
};

// ---------------- cuadratura ----------------
static const double c7 = 0.1012865073235, C7 = 0.7974269853531, e7 = 0.4701420641051, E7 = 0.0597158717898;
static const double GP[7][2] = {{1.0 / 3, 1.0 / 3}, {c7, c7}, {C7, c7}, {c7, C7}, {e7, e7}, {E7, e7}, {e7, E7}};
static const double GW[7] = {0.225 / 2, 0.1259391805448 / 2, 0.1259391805448 / 2, 0.1259391805448 / 2, 0.1323941527885 / 2, 0.1323941527885 / 2, 0.1323941527885 / 2};
static const int NG = 7;
static const double ONE[4] = {1, 1, 1, 0};

static void t6(double L1, double L2, double* N, double* dL1, double* dL2) {
  double L3 = 1 - L1 - L2;
  double n[6] = {L1 * (2 * L1 - 1), L2 * (2 * L2 - 1), L3 * (2 * L3 - 1), 4 * L1 * L2, 4 * L2 * L3, 4 * L3 * L1};
  double d1[6] = {4 * L1 - 1, 0, -(4 * L3 - 1), 4 * L2, -4 * L2, 4 * L3 - 4 * L1};
  double d2[6] = {0, 4 * L2 - 1, -(4 * L3 - 1), 4 * L1, 4 * L3 - 4 * L2, -4 * L1};
  for (int a = 0; a < 6; a++) { N[a] = n[a]; dL1[a] = d1[a]; dL2[a] = d2[a]; }
}
static double vnorm(const double* v, int n) { double s = 0; for (int i = 0; i < n; i++) s += v[i] * v[i]; return std::sqrt(s); }
static double vdot(const double* a, const double* b, int n) { double s = 0; for (int i = 0; i < n; i++) s += a[i] * b[i]; return s; }

struct GeoFem {
  int nn, ne, ndof, nfree, band;
  vector<double> X, Y; vector<int> ELE, EMAT; vector<double> MAT; int nmat;
  vector<int> model;        // modelo de suelo por material: 0 = Drucker-Prager (GEO5, por defecto), 1 = Mohr-Coulomb (Clausen 2007)
  vector<std::array<double, 3>> mcp;   // (φ, c, ψ) reducidos por la SRF del peldaño, por material (índice 1..)
  vector<int> rigid;        // 1 = material RÍGIDO (muro de hormigón = «Rigid body» de GEO5): región elástica, la SRM no lo reduce
  vector<int> free_, map_;
  vector<double> D4;        // (nmat+1)*16
  vector<double> Bc, dJw; vector<int> edof;
  Band Kel, Kt;
  vector<double> SIG, DEP; vector<unsigned char> hasDep;
  // estado de TENSIÓN (SRF=1, la «stress analysis» de GEO5) para los campos del visor: σ, ε total, ε plástica acumulada, u
  vector<double> EPL, Dinv, SIG1, EPL1, EPS1, U1;
  // estado de FALLA (último peldaño convergido de la SRM, SRF = FS): σ, ε_pl, ε de u(FS) y PUNTOS PLÁSTICOS (retorno activo)
  vector<double> SIGF, EPLF, EPSF; vector<unsigned char> PLF; double srfF = 1;
  void guardarFalla(const vector<double>& u, double srf) {
    SIGF = SIG; EPLF = EPL; PLF = hasDep; srfF = srf; EPSF.assign((size_t)ne * NG * 4, 0.0);
    for (int e = 0; e < ne; e++) for (int q = 0; q < NG; q++) {
      size_t kk = (size_t)e * NG + q; const double* B = &Bc[kk * 36]; double e0 = 0, e1 = 0, e2 = 0;
      for (int c = 0; c < 12; c++) { double v = u[edof[e * 12 + c]]; e0 += B[c] * v; e1 += B[12 + c] * v; e2 += B[24 + c] * v; }
      EPSF[kk * 4] = e0; EPSF[kk * 4 + 1] = e1; EPSF[kk * 4 + 3] = e2;
    }
  }
  vector<double> Fg2;
  int nstepsOut = 0;
  // CONSTRUCCIÓN POR ETAPAS (Activity de GEO5): elemento activo o no. Un elemento inactivo no aporta rigidez, ni
  // fuerza interna, ni peso. Los gdl de nudos que no tocan ningún elemento activo quedan «dormidos»: se les pone un
  // muelle muy rígido (du = 0) para que la matriz no sea singular. Utot = desplazamiento acumulado desde la etapa 1.
  vector<unsigned char> act, dormido, prevAct; vector<double> Utot, EPSacc;
  double alcanzada = 1;
  // SRM CONTINUADA (GEO5, Log_File del muro de Manabí capturado el 29-sep-2026): cada peldaño parte del estado convergido del
  // anterior (residuo inicial pequeño, 3-8 iteraciones); si diverge, se vuelve a ese estado y se relaja el paso. false = cada
  // peldaño desde cero con toda la carga (lo de siempre).
  bool srmContinua = false;
  int lsMax = 1;
  // MODO GEO5 DEL MURO (bit 32 de geofem_set_srm; Tanda 12, tests/x87/t12): carga de los peldaños = ALoad = F_int del estado de
  // SRF 1 (GEO5 pone ALoad = F_int al empezar la SRM) y arranque de cada peldaño con u0 = η·Δu de la ÚLTIMA iteración del último
  // peldaño convergido (0 tras un fallo), metido solo en σ (porPaso), no en u. Medido contra el solver real: los 10 primeros
  // peldaños del muro de Manabí iteración a iteración (η, |gi|) y FS = 1.362360 como GEO5.
  vector<double> depFase; vector<unsigned char> hasFase;   // tangente al acabar la fase anterior (modo GEO5, reintento del 1.er paso)
  bool modoG5 = false, soloFint = false; vector<double> lastRaw, u0ext, ALoadV; double lastEta = 1;
  bool soloTangente = false, tangIni = false, energiaPrev = false, porPaso = false;   // assembleInc: guardar solo la tangente del retorno (inicio de un peldaño continuado)   // pasadas de la búsqueda lineal (GEO5 max_ls_iterations): 1 por defecto, 3 en el modo GEO5 del muro   // fracción de la carga NUEVA de la etapa que llegó al equilibrio (GEO5: «Attained loading»)
  // ESTADO INICIAL (= solver.ts): 0 carga por gravedad · 1 procedimiento K0 · 2 K0 + paso plástico nulo; K0 por material (NaN = Jaky)
  int inicial = 0; vector<double> K0v; double deseqMax = 0, deseqSuma = 0; int deseqNulo = 0;
  vector<double> uIni; bool hayUIni = false;   // u del PESO PROPIO de la fase inicial por gravedad (se muestra; no se acumula)
  vector<int> EMAT0;   // materiales de la malla (los de `asignar`) antes de los cambios por etapa
  /** CAMBIO DE MATERIAL de la etapa (= solver.ts ponerMateriales): el elemento conserva σ y ε_pl; la tangente plástica guardada se
   *  olvida. Sin `emat`, los materiales de la malla. */
  void ponerMateriales(const int* emat) {
    if (EMAT0.empty()) EMAT0 = EMAT;
    for (int e = 0; e < ne; e++) { int v = emat ? emat[e] : EMAT0[e]; if (EMAT[e] != v) { EMAT[e] = v; for (int q = 0; q < NG; q++) hasDep[(size_t)e * NG + q] = 0; } }
  }
  vector<double> Flast;   // carga total en equilibrio al acabar la etapa anterior (para aplicar la nueva por incrementos)   // EPSacc: ε acumulada por punto de Gauss, SOLO mientras el elemento está activo

  void rcm(vector<int>& perm) {
    vector<vector<int>> adj(nn);
    for (int e = 0; e < ne; e++) for (int a = 0; a < 6; a++) for (int c = 0; c < 6; c++) {
      int p = ELE[e * 6 + a], q = ELE[e * 6 + c]; if (p == q) continue;
      if (std::find(adj[p].begin(), adj[p].end(), q) == adj[p].end()) adj[p].push_back(q);
    }
    // el Set de JS conserva orden de inserción: mismo criterio aquí (vector con inserción única)
    vector<int> deg(nn); for (int i = 0; i < nn; i++) deg[i] = (int)adj[i].size();
    vector<unsigned char> vis(nn, 0); vector<int> order; order.reserve(nn);
    while ((int)order.size() < nn) {
      int start = -1; for (int i = 0; i < nn; i++) if (!vis[i] && (start < 0 || deg[i] < deg[start])) start = i;
      vis[start] = 1; order.push_back(start);
      for (size_t h = order.size() - 1; h < order.size(); h++) {
        vector<int> nb; for (int v : adj[order[h]]) if (!vis[v]) nb.push_back(v);
        std::stable_sort(nb.begin(), nb.end(), [&](int p, int q) { return deg[p] < deg[q]; });
        for (int v : nb) { vis[v] = 1; order.push_back(v); }
      }
    }
    std::reverse(order.begin(), order.end());
    perm.assign(nn, 0); for (int k = 0; k < nn; k++) perm[order[k]] = k;
  }

  void build() {
    ndof = 2 * nn;
    vector<unsigned char> fixed(ndof, 0);
    vector<int> perm; rcm(perm);
    vector<int> byPos(nn); for (int i = 0; i < nn; i++) byPos[perm[i]] = i;
    return_build(fixed, byPos);
  }
  vector<int> FIXED;
  void return_build(vector<unsigned char>& fixed, vector<int>& byPos) {
    for (int d : FIXED) fixed[d] = 1;
    free_.clear();
    for (int p = 0; p < nn; p++) { int i = byPos[p]; if (!fixed[2 * i]) free_.push_back(2 * i); if (!fixed[2 * i + 1]) free_.push_back(2 * i + 1); }
    nfree = (int)free_.size();
    map_.assign(ndof, -1); for (int k = 0; k < nfree; k++) map_[free_[k]] = k;
    int n1 = 0, n2 = 0; for (int e = 0; e < ne; e++) if (EMAT[e] == 1) n1++; else n2++;
    LOG(fmt("MALLA GEO5: %d nodos, %d T6 (SOIL_1=%d, SOIL_2=%d), %d gdl fijos", nn, ne, n1, n2, (int)FIXED.size()));
    for (int mm = 0; mm < 2; mm++) {
      const double* M = &MAT[mm * 6];
      LOG(fmt("MAT SOIL_%d: E=%.0f nu=%.2f phi=%.2f c=%.2f gamma=%.1f psi=%.1f", mm + 1, M[0], M[1], M[2], M[3], M[4], M[5]));
    }
    D4.assign((size_t)(nmat + 1) * 16, 0.0);
    for (int mm = 0; mm < nmat; mm++) {
      double E = MAT[mm * 6], nu = MAT[mm * 6 + 1], f = E / ((1 + nu) * (1 - 2 * nu));
      double* D = &D4[(size_t)(mm + 1) * 16];
      D[0] = f * (1 - nu); D[1] = f * nu; D[2] = f * nu;
      D[4] = f * nu; D[5] = f * (1 - nu); D[6] = f * nu;
      D[8] = f * nu; D[9] = f * nu; D[10] = f * (1 - nu);
      D[15] = f * (1 - 2 * nu) / 2;
    }
    Bc.assign((size_t)ne * NG * 36, 0.0); dJw.assign((size_t)ne * NG, 0.0); edof.assign((size_t)ne * 12, 0);
    Fg2.assign(ndof, 0.0);
    band = 0;
    for (int e = 0; e < ne; e++) {
      const int* nd = &ELE[e * 6];
      double xs[6], ys[6]; for (int a = 0; a < 6; a++) { xs[a] = X[nd[a]]; ys[a] = Y[nd[a]]; }
      for (int a = 0; a < 6; a++) { edof[e * 12 + 2 * a] = 2 * nd[a]; edof[e * 12 + 2 * a + 1] = 2 * nd[a] + 1; }
      for (int a = 0; a < 12; a++) for (int b = 0; b < 12; b++) {
        int ia = map_[edof[e * 12 + a]], ib = map_[edof[e * 12 + b]];
        if (ia >= 0 && ib >= 0 && std::abs(ia - ib) > band) band = std::abs(ia - ib);
      }
      double rho = -MAT[(EMAT[e] - 1) * 6 + 4];
      for (int q = 0; q < NG; q++) {
        double N[6], dL1[6], dL2[6]; t6(GP[q][0], GP[q][1], N, dL1, dL2);
        double j11 = 0, j12 = 0, j21 = 0, j22 = 0;
        for (int a = 0; a < 6; a++) { j11 += dL1[a] * xs[a]; j12 += dL1[a] * ys[a]; j21 += dL2[a] * xs[a]; j22 += dL2[a] * ys[a]; }
        double dJ = j11 * j22 - j12 * j21;
        double* B = &Bc[((size_t)e * NG + q) * 36];
        for (int a = 0; a < 6; a++) {
          double dNx = (j22 * dL1[a] - j12 * dL2[a]) / dJ, dNy = (-j21 * dL1[a] + j11 * dL2[a]) / dJ;
          B[0 * 12 + 2 * a] = dNx; B[1 * 12 + 2 * a + 1] = dNy; B[2 * 12 + 2 * a] = dNy; B[2 * 12 + 2 * a + 1] = dNx;
        }
        dJw[(size_t)e * NG + q] = dJ * GW[q];
        for (int a = 0; a < 6; a++) Fg2[2 * nd[a] + 1] += N[a] * rho * dJ * GW[q];
      }
    }
    SIG.assign((size_t)ne * NG * 4, 0.0); DEP.assign((size_t)ne * NG * 16, 0.0); hasDep.assign((size_t)ne * NG, 0);
    EPL.assign((size_t)ne * NG * 4, 0.0); SIG1.assign((size_t)ne * NG * 4, 0.0); EPL1.assign((size_t)ne * NG * 4, 0.0); EPS1.assign((size_t)ne * NG * 4, 0.0); U1.assign(ndof, 0.0);
    // inversa de De (4x4) por material: ε_el = Dinv·Δσ → ε_pl = Δε − ε_el
    Dinv.assign((size_t)(nmat + 1) * 16, 0.0);
    for (int mm = 1; mm <= nmat; mm++) {
      double A[4][8]; const double* D = &D4[(size_t)mm * 16];
      for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) { A[i][j] = D[i * 4 + j]; A[i][4 + j] = (i == j) ? 1.0 : 0.0; }
      for (int c = 0; c < 4; c++) {   // Gauss-Jordan con pivote parcial
        int piv = c; for (int r = c + 1; r < 4; r++) if (std::fabs(A[r][c]) > std::fabs(A[piv][c])) piv = r;
        for (int j = 0; j < 8; j++) std::swap(A[c][j], A[piv][j]);
        double d = A[c][c]; for (int j = 0; j < 8; j++) A[c][j] /= d;
        for (int r = 0; r < 4; r++) if (r != c) { double f = A[r][c]; for (int j = 0; j < 8; j++) A[r][j] -= f * A[c][j]; }
      }
      for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) Dinv[(size_t)mm * 16 + i * 4 + j] = A[i][4 + j];
    }
    act.assign(ne, 1); dormido.assign(ndof, 0); Utot.assign(ndof, 0.0);
    Kel.init(nfree, band); Kt.init(nfree, band);
    assembleK(Kel, true);
    Kel.factor();
  }

  void assembleK(Band& K, bool elastic) {
    K.clear();
    double Ke[144], DB[36];
    for (int e = 0; e < ne; e++) {
      if (!act.empty() && !act[e]) continue;
      const double* De = &D4[(size_t)EMAT[e] * 16];
      std::memset(Ke, 0, sizeof Ke);
      for (int q = 0; q < NG; q++) {
        size_t kk = (size_t)e * NG + q;
        const double* B = &Bc[kk * 36];
        const double* D = (!elastic && hasDep[kk]) ? &DEP[kk * 16] : De;
        double d00 = D[0], d01 = D[1], d03 = D[3], d10 = D[4], d11 = D[5], d13 = D[7], d30 = D[12], d31 = D[13], d33 = D[15];
        double w = dJw[kk];
        for (int c = 0; c < 12; c++) {
          double b0 = B[c], b1 = B[12 + c], b2 = B[24 + c];
          DB[c] = (d00 * b0 + d01 * b1 + d03 * b2) * w;
          DB[12 + c] = (d10 * b0 + d11 * b1 + d13 * b2) * w;
          DB[24 + c] = (d30 * b0 + d31 * b1 + d33 * b2) * w;
        }
        for (int r = 0; r < 12; r++) {
          double br0 = B[r], br1 = B[12 + r], br2 = B[24 + r];
          for (int c = 0; c < 12; c++) Ke[r * 12 + c] += br0 * DB[c] + br1 * DB[12 + c] + br2 * DB[24 + c];
        }
      }
      for (int r = 0; r < 12; r++) {
        int ir = map_[edof[e * 12 + r]]; if (ir < 0) continue;
        for (int c = 0; c < 12; c++) { int ic = map_[edof[e * 12 + c]]; if (ic >= 0) K.add(ir, ic, Ke[r * 12 + c]); }
      }
    }
    for (int d = 0; d < (int)dormido.size(); d++) if (dormido[d] && map_[d] >= 0) K.add(map_[d], map_[d], 1e12);
  }

  static void dpAb(double phi, double c, double& al, double& k) {
    double s = std::sin(phi), co = std::cos(phi), r3 = std::sqrt(3.0);
    al = 2 * s / (r3 * (3 + s)); k = 6 * c * co / (r3 * (3 + s));
  }

  bool dpReturn(const double* deps, double al, double k, const double* De, bool wantK, const double* sigN, double* sig, double* outDep) {
    double G = De[15], K = (De[0] + 2 * De[1]) / 3;
    for (int i = 0; i < 4; i++) { double s = 0; for (int j = 0; j < 4; j++) s += De[i * 4 + j] * deps[j]; sig[i] = s + (sigN ? sigN[i] : 0); }
    double I1 = sig[0] + sig[1] + sig[2], sm = I1 / 3;
    double s0 = sig[0] - sm, s1 = sig[1] - sm, s2 = sig[2] - sm, s3 = sig[3];
    double J = std::sqrt(std::max(0.5 * (s0 * s0 + s1 * s1 + s2 * s2) + s3 * s3, 0.0));
    double f = J + al * I1 - k;
    if (f <= 1e-12) return false;
    double apexP = al > 1e-12 ? k / (3 * al) : 1e300;
    if (sm < apexP && J > 1e-12) {
      double lam = f / G, Jn = J - G * lam;
      if (Jn >= 1e-12) {
        double beta = Jn / J;
        sig[0] = sm + beta * s0; sig[1] = sm + beta * s1; sig[2] = sm + beta * s2; sig[3] = beta * s3;
        if (!wantK) return false;
        double p = (sig[0] + sig[1] + sig[2]) / 3;
        double dv[4] = {sig[0] - p, sig[1] - p, sig[2] - p, sig[3]};
        double sj = std::sqrt(std::max(0.5 * (dv[0] * dv[0] + dv[1] * dv[1] + dv[2] * dv[2]) + dv[3] * dv[3], 0.0));
        if (sj < 1e-12) { for (int i = 0; i < 16; i++) outDep[i] = 1e-3 * De[i]; return true; }
        double w[4] = {dv[0] / (2 * sj), dv[1] / (2 * sj), dv[2] / (2 * sj), 2 * dv[3] / (2 * sj)};
        double n[4] = {w[0] + al, w[1] + al, w[2] + al, w[3]};
        const double* mv = w;
        double Xi[16];
        for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) {
          double one = ONE[i] * ONE[j];
          double pdev = (i == j ? 1 : 0) - one / 3;
          Xi[i * 4 + j] = K * one + beta * 2 * G * pdev;
        }
        Xi[15] = beta * G;
        double Xm[4] = {0, 0, 0, 0}, nXi[4] = {0, 0, 0, 0};
        for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) { Xm[i] += Xi[i * 4 + j] * mv[j]; nXi[j] += n[i] * Xi[i * 4 + j]; }
        double den = 0; for (int i = 0; i < 4; i++) den += n[i] * Xm[i];
        if (std::fabs(den) > 1e-30) for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) outDep[i * 4 + j] = Xi[i * 4 + j] - Xm[i] * nXi[j] / den;
        else for (int i = 0; i < 16; i++) outDep[i] = Xi[i];
        return true;
      }
    }
    sig[0] = apexP; sig[1] = apexP; sig[2] = apexP; sig[3] = 0;
    return false;
  }

  // ---- MOHR-COULOMB: retorno de Clausen, Damkilde y Andersen (2007) en espacio de tensiones PRINCIPALES, el método que usa
  //      GeoFEM (FRGeoFEM.exe, MC\mohrcoulomb_rp.cpp, regiones F1 / F1F2 / F1F3 / ápice; memoria reference_geofem_mc_tangent).
  //      Portado línea a línea de ingenieria-inversa/hekatan-geo5-bridge/Demo04_replica/mc_stress.m (validado contra Abaqus en
  //      el talud Demo04). Tracción positiva. Deformación plana: principales en el plano (σa, σb) y σzz.
  struct McInfo { double t2 = 0; int ix[3] = {0, 1, 2}; int reg = 0; };
  static double fmc(const double* s3, double sp, double cc) {   // s3 ordenado de mayor a menor
    return 0.5 * (s3[0] - s3[2]) + 0.5 * (s3[0] + s3[2]) * sp - cc;
  }
  // admisibilidad de GEO5 (FUN_005a67e0, FRGeoFEM_exe_mc_decomp.c:6120-6164): F1, F2 y F3 sobre los valores devueltos SIN
  // reordenar, todas <= tol. NO se exige σ1 >= σ2 >= σ3: un retorno a la cara con σ2 − σ1 = 1e-3 y F2 <= tol se queda en la CARA
  // (antes se exigía el orden y se mandaba a la arista). Tanda 4, registros/2026-11-01_geo5_mapas_vs_geotechnic.md
  static bool mcValido(const double* s3, double sp, double cc, double tol) {
    double f2 = 0.5 * (s3[1] - s3[2]) + 0.5 * (s3[1] + s3[2]) * sp - cc, f3 = 0.5 * (s3[0] - s3[1]) + 0.5 * (s3[0] + s3[1]) * sp - cc;
    return fmc(s3, sp, cc) <= tol && f2 <= tol && f3 <= tol;
  }
  // tolerancia del retorno = ys_tolerance de GEO5 (0.001 kPa, ABSOLUTA: Geo5Solver_decomp.c:44030 → +0x438 → DAT_00722718)
  static inline double ysTol = 0.001;
  // tangente con las principales de la σ DEVUELTA (FUN_005a8680 recalcula ángulo y orden σ1 >= σ2 >= σ3 de la tensión guardada)
  // DESEMPATE de principales (bit 64): una principal del plano IGUAL a σz (|Δ| <= 1e-14·max|σ|, típico tras volver a la arista
  // σ1 = σ2) -> σz delante. No sale del binario: GEO5 (invariant.cpp, FUN_0062d6a0, ordenación por selección con '<') decide por el
  // último bit de su σ. Es la elección que reproduce el muro de Manabí (peldaño 1.2627, el. 519 PG 4: sin ella FS 2.1149, con ella 1.3624).
  static inline bool gDesempateZ = false;
  static void empateZ(const double* v, int* ix) {
    double m = std::max(std::max(std::fabs(v[0]), std::fabs(v[1])), std::fabs(v[2])), tol = 1e-14 * m;
    for (int k = 0; k < 2; k++) if (ix[k + 1] == 2 && std::fabs(v[ix[k]] - v[ix[k + 1]]) <= tol) std::swap(ix[k], ix[k + 1]);
  }
  static inline bool gEmpateXY = false;
  // MODO GEO5: principales del plano como invariant.cpp de FRGeoFEM 2024 (FUN_005c4750, la llama la tangente MC FUN_00561b60
  // con la σ guardada). θ = ½·atan(2τ/(σx−σy)); |τ| < 1e-10 → θ = 0; |σx−σy| < 1e-10 → θ = π/2 (sin ½); σ1 = σx c² + σy s² + 2cs·τ,
  // σ2 = c²σy + σx s² − 2cs·τ, σ3 = σz; orden por SELECCIÓN (intercambio si v[j] > v[i], no estable). Empate σx = σy < σz →
  // z, y, x = los «90°» medidos en la fase 4 del muro (registros/2026-11-02_geo5_residuo_iter1.md). = solver.ts
  static void princInvariantG5(const double* sig, McInfo& in) {
    double sx = sig[0], sy = sig[1], txy = sig[3], th = 0;
    if (std::fabs(txy) >= 1e-10) th = std::fabs(sx - sy) >= 1e-10 ? std::atan((txy + txy) / (sx - sy)) * 0.5 : 1.5707963267948966;
    double c = std::cos(th), s = std::sin(th), cc = c * c, ss = s * s, d = (c + c) * s * txy;
    double v0[3] = {sx * cc + sy * ss + d, cc * sy + sx * ss - d, sig[2]}, v[3] = {v0[0], v0[1], v0[2]}; int ix[3] = {0, 1, 2};
    for (int i = 0; i < 3; i++) for (int j = i; j < 3; j++) if (v[j] > v[i]) { std::swap(v[i], v[j]); std::swap(ix[i], ix[j]); }
    if (gDesempateZ) empateZ(v0, ix);
    in.t2 = 2 * th; for (int k = 0; k < 3; k++) in.ix[k] = ix[k];
  }
  static void mcPrincDevuelta(const double* sig, McInfo& in) {
    if (gEmpateXY) { princInvariantG5(sig, in); return; }
    double c_ = (sig[0] + sig[1]) / 2, R_ = std::sqrt((sig[0] - sig[1]) * (sig[0] - sig[1]) / 4 + sig[3] * sig[3]);
    double pv[3] = {c_ + R_, c_ - R_, sig[2]}; int ix[3] = {0, 1, 2};
    std::sort(ix, ix + 3, [&](int a, int b) { return pv[a] > pv[b]; });
    if (gDesempateZ) empateZ(pv, ix);
    in.t2 = std::atan2(2 * sig[3], sig[0] - sig[1]); for (int k = 0; k < 3; k++) in.ix[k] = ix[k];
  }
  static void mcArista(const double* ss, const double D[3][3], const double* n1, const double* g1, const double* n2, const double* g2, double ccos, double* out) {
    double Dg1[3], Dg2[3];
    for (int i = 0; i < 3; i++) { Dg1[i] = D[i][0] * g1[0] + D[i][1] * g1[1] + D[i][2] * g1[2]; Dg2[i] = D[i][0] * g2[0] + D[i][1] * g2[1] + D[i][2] * g2[2]; }
    double L11 = n1[0] * Dg1[0] + n1[1] * Dg1[1] + n1[2] * Dg1[2], L22 = n2[0] * Dg2[0] + n2[1] * Dg2[1] + n2[2] * Dg2[2];
    double L12 = n1[0] * Dg2[0] + n1[1] * Dg2[1] + n1[2] * Dg2[2], L21 = n2[0] * Dg1[0] + n2[1] * Dg1[1] + n2[2] * Dg1[2];
    double q1 = n1[0] * ss[0] + n1[1] * ss[1] + n1[2] * ss[2] - ccos, q2 = n2[0] * ss[0] + n2[1] * ss[1] + n2[2] * ss[2] - ccos, Om = L11 * L22 - L12 * L21;
    double d1 = (L22 * q1 - L12 * q2) / Om, d2 = (L11 * q2 - L21 * q1) / Om;
    for (int i = 0; i < 3; i++) out[i] = ss[i] - d1 * Dg1[i] - d2 * Dg2[i];
  }
  /** σ de prueba (4: xx yy zz xy) → σ devuelta. Devuelve la región: 0 elástico, 1 cara, 2 arista, 3 ÁPICE. */
  static int mcReturn(const double* st, const double* De, double phi, double psi, double c, double* out, McInfo* info = nullptr) {
    double sxx = st[0], syy = st[1], szz = st[2], sxy = st[3];
    double cen = (sxx + syy) / 2, R = std::sqrt(((sxx - syy) / 2) * ((sxx - syy) / 2) + sxy * sxy), t2 = std::atan2(2 * sxy, sxx - syy);
    double str[3] = {cen + R, cen - R, szz};
    int ix[3] = {0, 1, 2};
    std::sort(ix, ix + 3, [&](int a, int b) { return str[a] > str[b]; });
    if (gDesempateZ) empateZ(str, ix);
    double ss[3] = {str[ix[0]], str[ix[1]], str[ix[2]]};
    double tol = ysTol;   // antes 1e-7·|σ|máx (relativa)
    double sp = std::sin(phi), sg = std::sin(psi), ccos = c * std::cos(phi);
    for (int i = 0; i < 4; i++) out[i] = st[i];
    if (info) { info->t2 = t2; for (int k = 0; k < 3; k++) info->ix[k] = ix[k]; info->reg = 0; }
    if (fmc(ss, sp, ccos) <= tol) return 0;
    int reg = 1;
    double D[3][3]; for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) D[i][j] = De[i * 4 + j];
    double n1[3] = {0.5 * (1 + sp), 0, -0.5 * (1 - sp)}, g1[3] = {0.5 * (1 + sg), 0, -0.5 * (1 - sg)};
    double Dg1[3]; for (int i = 0; i < 3; i++) Dg1[i] = D[i][0] * g1[0] + D[i][1] * g1[1] + D[i][2] * g1[2];
    double den = n1[0] * Dg1[0] + n1[1] * Dg1[1] + n1[2] * Dg1[2], dl = fmc(ss, sp, ccos) / den;
    double r[3] = {ss[0] - dl * Dg1[0], ss[1] - dl * Dg1[1], ss[2] - dl * Dg1[2]};
    if (!mcValido(r, sp, ccos, tol)) {
      // GEO5: la ARISTA se elige por el orden que rompe el retorno a la cara (σ2 > σ1 → arista σ1=σ2; si no, σ2=σ3);
      // si la arista tampoco vale, ápice. Antes se probaban las dos aristas en orden y la primera «válida» ganaba.
      // (la cara (σ2,σ3) cierra la arista σ1 = σ2; la cara (σ1,σ2), la arista σ2 = σ3. Probar las dos en orden elegía a veces
      //  la equivocada: su resultado también queda ordenado, pero con multiplicador negativo; en el muro de Manabí movía σy
      //  de −33 a −25 kPa en todo el estrato sin cohesión y el peldaño SRF 1.23 arrancaba con residuo 45 kN)
      if (r[1] > r[0]) {
        double n2e[3] = {0, 0.5 * (1 + sp), -0.5 * (1 - sp)}, g2e[3] = {0, 0.5 * (1 + sg), -0.5 * (1 - sg)};
        mcArista(ss, D, n1, g1, n2e, g2e, ccos, r); reg = 4;
      } else {
        double n2c[3] = {0.5 * (1 + sp), -0.5 * (1 - sp), 0}, g2c[3] = {0.5 * (1 + sg), -0.5 * (1 - sg), 0};
        mcArista(ss, D, n1, g1, n2c, g2c, ccos, r); reg = 2;
      }
      if (!mcValido(r, sp, ccos, tol)) { double a = std::tan(phi) > 1e-12 ? c / std::tan(phi) : 0; r[0] = r[1] = r[2] = a; reg = 3; }   // ápice
    }
    double pr[3]; for (int k = 0; k < 3; k++) pr[ix[k]] = r[k];                                  // se deshace el orden
    double cen2 = (pr[0] + pr[1]) / 2, R2 = (pr[0] - pr[1]) / 2;
    out[0] = cen2 + R2 * std::cos(t2); out[1] = cen2 - R2 * std::cos(t2); out[2] = pr[2]; out[3] = R2 * std::sin(t2);
    if (info) info->reg = reg;
    return reg;
  }

  /** Tangente de Mohr-Coulomb de GEO5 (FRGeoFEM.exe, plastic\MC\tangentmatrix.cpp FUN_0045d430 / 0045d500 / 0045d760 y la
   *  rotación FUN_005af180; ingenieria-inversa/hekatan-geo5-bridge/EXTRAIDO_GeoFEM_MC_multisuperficie.md §4):
   *    bloque NORMAL en ejes principales:  Dep = De − (De·M) L⁻¹ (Nᵀ·De),  L_ij = N_i·De·M_j   (NO simétrica)
   *      cara F1: N = n1, M = g1 · arista: N = (n1, n2), M = (g1, g2) · VÉRTICE: N = M = (n1, n2, n3) → Dep = 0
   *    bloque de CORTE principal: se queda ELÁSTICO (G): GEO5 no aplica los factores de Clausen.
   *  Luego Dep_cart = Rᵀ·Dep_princ·R con R la transformación de deformación (εx, εy, εz, γxy) → (εa, εb, εz, γab). */
  // fracción de la rigidez elástica en el ÁPICE (GEO5: 0, bloque normal nulo). Solo la usa el REINTENTO de una etapa que no
  // cierra: con c = 0 el problema es homogéneo de grado 1 (el residuo relativo no baja al repartir la carga) y los puntos del
  // ápice, con tangente nula, hacen oscilar a Newton. La tangente cambia el camino, no la solución.
  static inline double gApex = 0.0;
  static void mcTangenteGeo5(const McInfo& in, const double* De, double phi, double psi, double* Dep) {
    double sp = std::sin(phi), sg = std::sin(psi), a = 0.5 * (1 + sp), b = 0.5 * (sp - 1), ag = 0.5 * (1 + sg), bg = 0.5 * (sg - 1);
    double D[3][3]; for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) D[i][j] = De[i * 4 + j];
    const double n1[3] = {a, 0, b}, n2[3] = {0, a, b}, n3[3] = {a, b, 0}, g1[3] = {ag, 0, bg}, g2[3] = {0, ag, bg}, g3[3] = {ag, bg, 0};
    double Dn[3][3] = {{0, 0, 0}, {0, 0, 0}, {0, 0, 0}};                 // bloque normal en el orden ordenado σ1 ≥ σ2 ≥ σ3
    if (in.reg == 3) for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) Dn[i][j] = gApex * D[i][j];
    if (in.reg != 3) {
      const double *N[2] = {n1, nullptr}, *M[2] = {g1, nullptr}; int k = 1;
      if (in.reg == 2) { N[1] = n3; M[1] = g3; k = 2; }                    // arista σ2 = σ3 (caras (σ1,σ3) y (σ1,σ2))
      else if (in.reg == 4) { N[1] = n2; M[1] = g2; k = 2; }               // arista σ1 = σ2 (caras (σ1,σ3) y (σ2,σ3))
      double DM[2][3], ND[2][3], L[2][2];
      for (int p = 0; p < k; p++) for (int i = 0; i < 3; i++) {
        DM[p][i] = D[i][0] * M[p][0] + D[i][1] * M[p][1] + D[i][2] * M[p][2];
        ND[p][i] = N[p][0] * D[0][i] + N[p][1] * D[1][i] + N[p][2] * D[2][i];
      }
      for (int p = 0; p < k; p++) for (int q = 0; q < k; q++) L[p][q] = N[p][0] * DM[q][0] + N[p][1] * DM[q][1] + N[p][2] * DM[q][2];
      double Li[2][2];
      if (k == 1) Li[0][0] = 1 / L[0][0];
      else { double det = L[0][0] * L[1][1] - L[0][1] * L[1][0]; Li[0][0] = L[1][1] / det; Li[1][1] = L[0][0] / det; Li[0][1] = -L[0][1] / det; Li[1][0] = -L[1][0] / det; }
      for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) {
        double s = 0; for (int p = 0; p < k; p++) for (int q = 0; q < k; q++) s += DM[p][i] * Li[p][q] * ND[q][j];
        Dn[i][j] = D[i][j] - s;
      }
    }
    // al orden (a, b, z) de las principales sin ordenar + corte elástico G
    double P[4][4] = {{0}}; double G = De[15];
    for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) P[in.ix[i]][in.ix[j]] = Dn[i][j];
    P[3][3] = G;
    double th = in.t2 / 2, c = std::cos(th), s = std::sin(th);
    double Rm[4][4] = {{c * c, s * s, 0, c * s}, {s * s, c * c, 0, -c * s}, {0, 0, 1, 0}, {-2 * c * s, 2 * c * s, 0, c * c - s * s}};
    for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) {
      double v = 0; for (int p = 0; p < 4; p++) for (int q = 0; q < 4; q++) v += Rm[p][i] * P[p][q] * Rm[q][j];
      Dep[i * 4 + j] = v;
    }
  }

  void resetState() { std::fill(SIG.begin(), SIG.end(), 0.0); std::fill(hasDep.begin(), hasDep.end(), 0); std::fill(EPL.begin(), EPL.end(), 0.0); }

  void assembleInc(const double* du, const std::vector<std::array<double, 2>>& ab, bool commit, double* Fi) {
    std::fill(Fi, Fi + ndof, 0.0);
    double ue[12], deps[4], sig[4], Dep[16];
    for (int e = 0; e < ne; e++) {
      if (!act[e]) continue;
      int mm = EMAT[e]; const double* De = &D4[(size_t)mm * 16]; double al = ab[mm][0], k = ab[mm][1];
      for (int a = 0; a < 12; a++) ue[a] = du[edof[e * 12 + a]];
      for (int q = 0; q < NG; q++) {
        size_t kk = (size_t)e * NG + q;
        const double* B = &Bc[kk * 36];
        double e0 = 0, e1 = 0, e2 = 0;
        for (int c = 0; c < 12; c++) { e0 += B[c] * ue[c]; e1 += B[12 + c] * ue[c]; e2 += B[24 + c] * ue[c]; }
        deps[0] = e0; deps[1] = e1; deps[2] = 0; deps[3] = e2;
        double* sigN = &SIG[kk * 4];
        bool got;
        if (mm - 1 < (int)model.size() && model[mm - 1] == 1 && !(mm - 1 < (int)rigid.size() && rigid[mm - 1])) {
          const auto& q = mcp[mm];
          McInfo inf;
          auto ret = [&](const double* de, double* out) {
            double tr[4]; for (int i = 0; i < 4; i++) { double v = sigN[i]; for (int j = 0; j < 4; j++) v += De[i * 4 + j] * de[j]; tr[i] = v; }
            return mcReturn(tr, De, q[0], q[2], q[1], out, &inf);
          };
          // también en el ÁPICE se usa la tangente numérica (consistente). Probado el 29-sep-2026 con la ELÁSTICA en el ápice
          // (como el D-P del motor): la etapa 6 del muro por etapas dejaba de converger (0 % de la carga). GEO5 tiene su
          // propia tangente de vértice (FUN_0045d760), no la elástica.
          got = ret(deps, sig) != 0;
          if (got) mcPrincDevuelta(sig, inf);
          if (got && (commit || soloTangente)) mcTangenteGeo5(inf, De, q[0], q[2], Dep);   // la de GEO5 (antes numérica: ver abajo, registro)
        } else got = dpReturn(deps, al, k, De, commit || soloTangente, sigN, sig, Dep);
        double w = dJw[kk];
        double t0 = sig[0] * w, t1 = sig[1] * w, t3 = sig[3] * w;
        for (int c = 0; c < 12; c++) Fi[edof[e * 12 + c]] += B[c] * t0 + B[12 + c] * t1 + B[24 + c] * t3;
        if (commit) {
          if (got) {   // deformación plástica acumulada: Δε_pl = Δε − Dinv·Δσ (en un punto elástico sale 0)
            const double* Di = &Dinv[(size_t)mm * 16]; double ds[4]; for (int i = 0; i < 4; i++) ds[i] = sig[i] - sigN[i];
            for (int i = 0; i < 4; i++) { double eel = 0; for (int j = 0; j < 4; j++) eel += Di[i * 4 + j] * ds[j]; EPL[kk * 4 + i] += deps[i] - eel; }
          }
          for (int i = 0; i < 4; i++) sigN[i] = sig[i];
          if (got) { std::memcpy(&DEP[kk * 16], Dep, sizeof Dep); hasDep[kk] = 1; } else hasDep[kk] = 0;
        } else if (soloTangente) {   // solo la tangente del retorno (las tensiones guardadas no se tocan)
          if (got) { std::memcpy(&DEP[kk * 16], Dep, sizeof Dep); hasDep[kk] = 1; } else hasDep[kk] = 0;
        }
      }
    }
  }

  // fuerzas internas con la σ GUARDADA tal cual (Σ Bᵀ·σ·w), sin retorno
  void fintSig(double* Fi) {
    std::fill(Fi, Fi + ndof, 0.0);
    for (int e = 0; e < ne; e++) {
      if (!act[e]) continue;
      for (int q = 0; q < NG; q++) {
        size_t kk = (size_t)e * NG + q; const double* B = &Bc[kk * 36]; double w = dJw[kk];
        double t0 = SIG[kk * 4] * w, t1 = SIG[kk * 4 + 1] * w, t3 = SIG[kk * 4 + 3] * w;
        for (int c = 0; c < 12; c++) Fi[edof[e * 12 + c]] += B[c] * t0 + B[12 + c] * t1 + B[24 + c] * t3;
      }
    }
  }

  bool nrstep(double SRF, const double* Fext, int rstep, vector<double>& u, int& itOut, bool keep = false, const double* Fref = nullptr) {
    const int maxit = 100;
    std::vector<std::array<double, 2>> ab(nmat + 1, {0.0, 0.0});   // un par (alpha,k) por suelo, TODOS (antes ab[3] fijo: con 3+ suelos leía basura)
    for (int mm = 0; mm < nmat; mm++) {
      // RIGID BODY de GEO5 (muro de hormigón): región ELÁSTICA. Con k = ∞ queda f = J + a*I1 - k < 0 siempre, así
      // que el return-map no se activa nunca y la reducción de resistencia no le toca: sostiene el talud sin plastificar.
      if (mm < (int)rigid.size() && rigid[mm]) { ab[mm + 1][0] = 0.0; ab[mm + 1][1] = 1e30; continue; }
      double phi = std::atan(std::tan(MAT[mm * 6 + 2] * 3.141592653589793 / 180) / SRF), c = MAT[mm * 6 + 3] / SRF;
      dpAb(phi, c, ab[mm + 1][0], ab[mm + 1][1]);
      double psi = std::min(MAT[mm * 6 + 5] * 3.141592653589793 / 180, phi);   // la dilatancia no puede pasar a la fricción reducida
      if ((int)mcp.size() < nmat + 1) mcp.resize(nmat + 1);
      mcp[mm + 1] = {phi, c, psi};
    }
    int nf = nfree; const int* fr = free_.data(); gEmpateXY = modoG5;
    u.assign(ndof, 0.0);
    vector<double> CLoad(nf, 0.0), du(ndof, 0.0), Fi(ndof, 0.0), F1(ndof, 0.0), Rf(nf), R1(nf), duf(nf), drf(nf), ADDisp(nf, 0.0), DForce(nf);
    bool conv = false; int it = 0;
    if (!keep) resetState();   // keep = la etapa arranca del estado (σ, ε_pl) que dejó la anterior
    // porPaso: el retorno de cada iteración sale del estado del INICIO del paso con el incremento ACUMULADO del paso
    // (no se fijan tensiones por iteración). U0 = incremento inicial (modo GEO5: η·Δu del último peldaño), solo en σ.
    const vector<double> S0 = SIG, E0 = EPL; vector<double> uT(ndof);
    const vector<double> U0 = (porPaso && u0ext.size() == (size_t)ndof) ? u0ext : vector<double>(ndof, 0.0);
    auto evalInc = [&](const double* dinc, bool commit, double* Fo) {
      if (!porPaso) { assembleInc(dinc, ab, commit, Fo); return; }
      for (int d = 0; d < ndof; d++) uT[d] = U0[d] + u[d] + dinc[d];
      if (commit) { SIG = S0; EPL = E0; assembleInc(uT.data(), ab, true, Fo); return; }
      vector<double> cur; cur.swap(SIG); SIG = S0; assembleInc(uT.data(), ab, false, Fo); SIG.swap(cur);
    };
    if (soloFint) { assembleInc(du.data(), ab, false, Fi.data()); ALoadV = Fi; itOut = 0; return true; }   // ALoad = F_int (modo GEO5)
    // peldaño CONTINUADO de la SRM: la primera tangente sale del retorno con la resistencia YA reducida (GEO5 da en la
    // iteración 1 un paso ~2 veces mayor que con la tangente del peldaño anterior, y lo recorta con η)
    if (keep && Fref && tangIni) { soloTangente = true; evalInc(du.data(), false, Fi.data()); soloTangente = false; }
    // modo GEO5 (bit 32), paso SIN porPaso (pasos de carga de SRF 1): R de arranque = Fext − Σ Bᵀ·σ GUARDADA, sin pasar por el
    // retorno con Δε = 0 (que re-endereza los PG que la cara dejó con las principales invertidas). Tanda 14: así los 10 pasos = GEO5 a 1e-11.
    if (modoG5 && !porPaso) fintSig(Fi.data()); else evalInc(du.data(), false, Fi.data());
    for (int k = 0; k < nf; k++) Rf[k] = Fext[fr[k]] - Fi[fr[k]];
    DForce = Rf;
    // Fref: referencia de las normas de fuerza y de energía. GEO5, en los peldaños de la SRM, normaliza con la carga TOTAL
    // de la etapa (|g| = 93.4 kN constante en todos los peldaños del Log_File del muro), no con el residuo inicial del peldaño
    if (Fref) for (int k = 0; k < nf; k++) DForce[k] = Fref[fr[k]];
    double rPrev = 1e300; int ndiv = 0;
    for (it = 1; it <= maxit; it++) {
      if (!std::isfinite(vnorm(Rf.data(), nf))) break;
      assembleK(Kt, false);
      bool ok = Kt.factor();
      if (ok) { Kt.solve(Rf.data(), duf.data()); if (!std::isfinite(vnorm(duf.data(), nf))) ok = false; }
      if (!ok) Kel.solve(Rf.data(), duf.data());
      std::fill(du.begin(), du.end(), 0.0); for (int k = 0; k < nf; k++) du[fr[k]] = duf[k];
      double s0 = vdot(duf.data(), Rf.data(), nf), n0 = vnorm(Rf.data(), nf);
      // LINE SEARCH de GEO5 (FUN_00510a90, EXTRAIDO_GeoFEM_newton_normas.md): secante ACUMULATIVA sobre η mientras
      // ‖R(η)‖/‖R(0)‖ ≥ 0.8, recorte a [0.1, 1] (y sale), hasta lsMax pasadas (max_ls_iterations del InputFile: 1 en Demo04,
      // 3 en el muro de Manabí). Con lsMax = 1 es exactamente lo de antes.
      double al = 1.0, acc = 1.0; int nls = 0; double ratio;
      vector<double> dut(ndof);
      do {
        for (int d = 0; d < ndof; d++) dut[d] = du[d] * al;
        evalInc(dut.data(), false, F1.data());
        for (int k = 0; k < nf; k++) R1[k] = Fext[fr[k]] - F1[fr[k]];
        double s1 = vdot(duf.data(), R1.data(), nf), n1 = vnorm(R1.data(), nf), den = s0 - s1;
        ratio = 0;
        if (n0 > 1e-10 && n1 > 1e-10 && std::fabs(den) > 1e-10) { ratio = n1 / n0; if (ratio >= 0.8) acc = acc * s0 / den; }
        if (acc < 0.1) { al = 0.1; ratio = 0; } else if (acc >= 1.0) { al = 1.0; ratio = 0; } else { nls++; al = acc; }
      } while (nls < lsMax && ratio >= 0.8);
      lastRaw = du; lastEta = al;   // DDisp crudo y η de la última iteración (arranque del peldaño siguiente en modo GEO5)
      for (int k = 0; k < nf; k++) drf[k] = al * duf[k];
      for (int d = 0; d < ndof; d++) du[d] *= al;
      // ENERGÍA de GEO5 2024 (FUN_0059c800, llamada @0x4f82b8 con ecx = DLoad, edx = CLoad): √|DDisp·CLoad| / máx(√|ADDisp·DForce|, 1);
      // CLoad = DForce en la 1.ª it (memcpy @0x4f821f), luego el residuo de la it anterior. Modo GEO5: esa. = solver.ts
      if (energiaPrev) CLoad = Rf;   // bit 8: residuo ANTES de la iteración. 20-nov-2026: la regla «CLoad = DForce en la 1.ª it» (modo GEO5) es la del dinámico; en el SRM estático daba FS 2.15 en el muro de Manabí (GEO5 1.362360) → fuera, como solver.ts
      evalInc(du.data(), true, Fi.data());
      for (int d = 0; d < ndof; d++) u[d] += du[d];
      for (int k = 0; k < nf; k++) Rf[k] = Fext[fr[k]] - Fi[fr[k]];
      for (int k = 0; k < nf; k++) ADDisp[k] += drf[k];
      double nDD = vnorm(drf.data(), nf), dA = vnorm(ADDisp.data(), nf), nDL = vnorm(Rf.data(), nf), dF = vnorm(DForce.data(), nf);
      double nEN = std::sqrt(std::fabs(vdot(drf.data(), (energiaPrev ? CLoad : Rf).data(), nf))), dE = std::sqrt(std::fabs(vdot(ADDisp.data(), DForce.data(), nf)));
      double eu = dA > 1 ? nDD / dA : nDD, ef = dF > 1 ? nDL / dF : nDL, ee = dE > 1 ? nEN / dE : nEN;
      double dxmax = 0; for (int i = 0; i < nn; i++) dxmax = std::max(dxmax, std::fabs(u[2 * i]));
      LOG(fmt("  RS=%d SRF=%.4f it=%2d eta=%.4f DNorm=%.5e OBFNorm=%.5e ENorm=%.5e |gi|=%.4e dx=%.1f", rstep, SRF, it, al, eu, ef, ee, nDL, dxmax * 1e3));
      if (ef < 1e-2 && ee < 1e-2 && eu < 1e-2) { conv = true; break; }
      if (ef > 250) break;
      if (nDL <= rPrev || ef <= 1e-2) ndiv = 0; else ndiv++;
      rPrev = nDL;
      if (ndiv >= 2) break;
    }
    itOut = it;
    return conv;
  }

  /** DESPLAZAMIENTO INICIAL de los nudos de una región recién activada, como GEO5 (FRGeoFEM, region.cpp:
   *  Region::SetBoundaryNodesDisplacements + Region::GetDisplacementVector; decompilado FUN_005bfbe0 / FUN_005c0280 /
   *  FUN_005bf3e0): problema ELÁSTICO solo con los elementos nuevos, SIN peso, con el u de los nudos que ya existían
   *  impuesto en la frontera (menos de 2 nudos de frontera: nada). No crea tensión ni deformación. = solver.ts */
  void desplazamientoInicialRegion() {
    vector<unsigned char> nuevo(ne, 0); bool hay = false;
    for (int e = 0; e < ne; e++) if (act[e] && !prevAct[e]) { nuevo[e] = 1; hay = true; }
    if (!hay) return;
    vector<unsigned char> viejo(nn, 0), enRegion(nn, 0);
    for (int e = 0; e < ne; e++) for (int k = 0; k < 6; k++) { int n = ELE[e * 6 + k]; if (prevAct[e]) viejo[n] = 1; if (nuevo[e]) enRegion[n] = 1; }
    int nfront = 0; for (int i = 0; i < nn; i++) if (enRegion[i] && viejo[i]) nfront++;
    if (nfront < 2) return;
    vector<unsigned char> act0 = act, dor0 = dormido;
    act = nuevo; dormido.assign(ndof, 1);
    for (int i = 0; i < nn; i++) if (enRegion[i]) { dormido[2 * i] = 0; dormido[2 * i + 1] = 0; }
    Band K; K.init(nfree, band); assembleK(K, true);
    vector<double> rhs(nfree, 0.0); const double P = 1e15;
    for (int i = 0; i < nn; i++) if (enRegion[i] && viejo[i]) for (int d = 2 * i; d <= 2 * i + 1; d++) { int r = map_[d]; if (r >= 0) { K.add(r, r, P); rhs[r] = P * Utot[d]; } }
    act = act0; dormido = dor0;
    if (!K.factor()) { LOG("    región nueva: K singular, sin desplazamiento inicial"); return; }
    vector<double> x(nfree, 0.0); K.solve(rhs.data(), x.data());
    for (int i = 0; i < nn; i++) if (enRegion[i] && !viejo[i]) for (int d = 2 * i; d <= 2 * i + 1; d++) { int r = map_[d]; if (r >= 0) Utot[d] = x[r]; }
  }

  /** Modo GEO5 de una etapa: de Flast a Fk en pasos de 0.1; si uno no cierra, vuelve a su estado y lo parte a la mitad; > 2 relajaciones = no cierra. */
  bool pasosGeo5(const double* Fk, vector<double>& uOut, int& itOut) {
    const vector<double> F0 = Flast; vector<double> Fi(ndof), dui;
    // Carga base de la fase = Σ Bᵀ·σ de arranque (no la nominal de la fase anterior): GEO5 tira el desequilibrio que dejó
    // la fase anterior (registros/2026-11-02_geo5_residuo_iter1.md: it 1 de la fase 7 = GEO5 a 4 cifras). = solver.ts
    vector<double> Fs(ndof, 0.0); fintSig(Fs.data());
    uOut.assign(ndof, 0.0); itOut = 0; double t = 0, dt = 0.1; int nrel = 0, k = 0;
    while (t < 1 - 1e-12) {
      const double tn = std::min(1.0, t + dt);
      const vector<double> s0 = SIG, e0 = EPL, d0 = DEP; const vector<unsigned char> h0 = hasDep;
      for (int d = 0; d < ndof; d++) Fi[d] = Fs[d] + (Fk[d] - F0[d]) * tn;
      int iti; bool ci = nrstep(1.0, Fi.data(), ++k, dui, iti, true); itOut += iti;
      if (ci) { for (int d = 0; d < ndof; d++) uOut[d] += dui[d]; t = tn; continue; }
      SIG = s0; EPL = e0; dt /= 2;
      // K del reintento = tangente del último paso bueno; en el 1.er paso de la fase, la del final de la fase anterior (GEO5
      // relee el Restart_Step y arma K con los PG que ese paso CORRIGIÓ, bandera 4|1; medido con FRGeoFEM, fase 7 del muro)
      if (t == 0 && !hasFase.empty()) { DEP = depFase; hasDep = hasFase; } else { DEP = d0; hasDep = h0; }
      if (++nrel > 2) return false;
    }
    return true;
  }

  /** Una etapa de CONSTRUCCIÓN (análisis de tensiones de GEO5, SRF = 1): activa `a` (1 por elemento), carga = peso de
   *  los elementos activos + `Fextra`, y Newton desde el estado de la etapa anterior. En la PRIMERA etapa el estado se
   *  pone a cero y, al acabar, los desplazamientos también (GEO5: «la etapa 1 es el estado inicial»). */
  bool runStaged(const int* a, const double* Fextra, bool first, double* outU, const int* emat = nullptr) {
    for (int e = 0; e < ne; e++) act[e] = a[e] ? 1 : 0;
    ponerMateriales(emat);
    hayUIni = false;
    std::fill(dormido.begin(), dormido.end(), 1);
    for (int e = 0; e < ne; e++) if (act[e]) for (int k = 0; k < 12; k++) dormido[edof[e * 12 + k]] = 0;
    if (first) prevAct.clear();
    else if (!prevAct.empty()) desplazamientoInicialRegion();
    // MODO GEO5 (bit 32), medido contra Restart_Step de GEO5 (muro de Manabí con agua): cada fase arranca con K ELÁSTICA
    // (el Restart no guarda la tangente), tangente del ápice 0 y la carga en pasos de 0.1 con relajación x1/2 <= 2.
    if (modoG5) { depFase = DEP; hasFase = hasDep; std::fill(hasDep.begin(), hasDep.end(), 0); }
    vector<double> F(ndof, 0.0);
    for (int e = 0; e < ne; e++) {
      if (!act[e]) continue;
      double rho = -MAT[(EMAT[e] - 1) * 6 + 4];
      for (int q = 0; q < NG; q++) {
        double N[6], dL1[6], dL2[6]; t6(GP[q][0], GP[q][1], N, dL1, dL2);
        for (int k = 0; k < 6; k++) F[2 * ELE[e * 6 + k] + 1] += N[k] * rho * dJw[(size_t)e * NG + q];
      }
    }
    for (int d = 0; d < ndof; d++) F[d] += Fextra[d];
    if (first) { resetState(); std::fill(Utot.begin(), Utot.end(), 0.0); EPSacc.assign((size_t)ne * NG * 4, 0.0); Flast.assign(ndof, 0.0); }
    // Newton con toda la carga de la etapa; si no cierra, se vuelve al estado anterior y la carga NUEVA entra en
    // 2, 4, 8, 16 incrementos (como GEO5, que la aplica por pasos hasta «Attained loading = 100 %»)
    const vector<double> sig0 = SIG, epl0 = EPL, dep0 = DEP; const vector<unsigned char> has0 = hasDep;
    vector<double> u(ndof, 0.0), du1, Fk(ndof); int it = 0; bool c = false; int nsub = 1;
    alcanzada = 1;
    // CONSTRUCCIÓN POR ETAPAS: tangente del ápice = 0.1·De (no la nula de GEO5). Cambia el camino de Newton, no el
    // equilibrio: muro de Manabí, etapa 6 en 11 iteraciones en vez de 192 (7 etapas: 28 s en vez de 168 s) y la
    // coronación a 16.387 mm (GEO5 tangente: 16.393; GeoFEM 16.38). La SRM sigue con la tangente de GEO5.
    gApex = modoG5 ? 0.0 : 0.1;
    if (first && inicial != 0) return etapaK0(F, outU);
    for (; nsub <= 16; nsub *= 2) {
      if (nsub > 1) { SIG = sig0; EPL = epl0; DEP = dep0; hasDep = has0; std::fill(u.begin(), u.end(), 0.0); }
      c = true;
      for (int j = 1; j <= nsub && c; j++) {
        const vector<double> sj = SIG, ej = EPL, dj = DEP; const vector<unsigned char> hj = hasDep;   // estado del último incremento bueno
        for (int d = 0; d < ndof; d++) Fk[d] = Flast[d] + (F[d] - Flast[d]) * j / nsub;
        int itj; c = (modoG5 && j == 1) ? pasosGeo5(Fk.data(), du1, itj) : nrstep(1.0, Fk.data(), j, du1, itj, true); it += itj;
        // salvaguarda: un incremento que mueve algún nudo más de 1 m es un MECANISMO (el suelo colapsa), no un equilibrio,
        // aunque las normas relativas de Newton lo den por bueno (muro de Manabí, Mohr-Coulomb, malla de 1 m: 12 m en la capa 4)
        if (c) { double m = 0; for (int d = 0; d < ndof; d++) m = std::max(m, std::fabs(du1[d])); if (!(m < 1.0)) c = false; }
        if (c) for (int d = 0; d < ndof; d++) u[d] += du1[d];
        else if (nsub == 16) {   // último intento: se queda en el incremento j−1 (no se acumula un Newton que no cerró)
          SIG = sj; EPL = ej; DEP = dj; hasDep = hj; alcanzada = (j - 1.0) / nsub;
          for (int d = 0; d < ndof; d++) Fk[d] = Flast[d] + (F[d] - Flast[d]) * alcanzada;
        }
      }
      if (c) break;
      if (nsub < 16) LOG(fmt("    etapa: con %d incremento(s) no cierra; se reparte la carga en %d", nsub, nsub * 2));
    }
    if (nsub > 16) nsub = 16;
    if (!c && !modoG5 && !prevAct.empty()) {
      // EXCAVACIÓN GRADUAL (= solver.ts, 26-nov-2026; solo si lo anterior no cerró): se parte de las fuerzas internas de los que quedan
      // (Σ Bᵀσ de arranque) y se va a la carga nueva en n pasos: F_k = F_int0 + (F − F_int0)·k/n (Brown & Booker 1985).
      const vector<double> sA = SIG, eA = EPL, dA = DEP, uA = u, FkA = Fk; const vector<unsigned char> hA = hasDep; const double alcA = alcanzada;
      vector<double> Fi0(ndof, 0.0); SIG = sig0; fintSig(Fi0.data());
      for (int n = 4; n <= 64 && !c; n *= 2) {
        SIG = sig0; EPL = epl0; DEP = dep0; hasDep = has0; std::fill(u.begin(), u.end(), 0.0); c = true;
        for (int j = 1; j <= n && c; j++) {
          for (int d = 0; d < ndof; d++) Fk[d] = Fi0[d] + (F[d] - Fi0[d]) * j / n;
          int itj; c = nrstep(1.0, Fk.data(), j, du1, itj, true); it += itj;
          if (c) { double m = 0; for (int d = 0; d < ndof; d++) m = std::max(m, std::fabs(du1[d])); if (!(m < 1.0)) c = false; }
          if (c) for (int d = 0; d < ndof; d++) u[d] += du1[d];
        }
        if (c) { alcanzada = 1; nsub = n; LOG(fmt("    etapa: cierra liberando las fuerzas de la excavación en %d pasos", n)); }
      }
      if (!c) { SIG = sA; EPL = eA; DEP = dA; hasDep = hA; u = uA; Fk = FkA; alcanzada = alcA; }
    }
    if (!c) {   // REINTENTO: toda la carga, con la tangente del ápice de GEO5 (nula)
      const vector<double> sa = SIG, ea = EPL, da = DEP; const vector<unsigned char> ha = hasDep; const double alc = alcanzada;
      SIG = sig0; EPL = epl0; DEP = dep0; hasDep = has0;
      gApex = 0.0; int itr; bool cr = nrstep(1.0, F.data(), 1, du1, itr, true); it += itr;
      if (cr) { double m = 0; for (int d = 0; d < ndof; d++) m = std::max(m, std::fabs(du1[d])); if (!(m < 1.0)) cr = false; }
      if (cr) { u = du1; c = true; alcanzada = 1; nsub = 1; LOG("    etapa: cierra con la tangente del ápice de GEO5"); }
      else { SIG = sa; EPL = ea; DEP = da; hasDep = ha; alcanzada = alc; }
    }
    gApex = 0.0;
    Flast = c ? F : Fk;
    {
      if (!first) for (int d = 0; d < ndof; d++) Utot[d] += u[d];
      // GEO5 (medido en GeoFEM, 29-sep-2026): tras la etapa 1 pone a cero los DESPLAZAMIENTOS pero NO las deformaciones
      // (E_d = 0.87 % ya en la etapa 1 del muro de Manabí). Por eso la ε de la etapa 1 se acumula aunque u no.
      // la deformación de un elemento es la de SUS etapas activas: una capa recién puesta no hereda el asiento que
      // tuvieron sus nudos de abajo antes de existir (con ε = B·Utot, E_d salía 6.8 % frente al 1.18 % de GEO5)
      for (int e = 0; e < ne; e++) if (act[e]) for (int q = 0; q < NG; q++) {
        size_t kk = (size_t)e * NG + q; const double* B = &Bc[kk * 36]; double e0 = 0, e1 = 0, e2 = 0;
        for (int k = 0; k < 12; k++) { double v = u[edof[e * 12 + k]]; e0 += B[k] * v; e1 += B[12 + k] * v; e2 += B[24 + k] * v; }
        EPSacc[kk * 4] += e0; EPSacc[kk * 4 + 1] += e1; EPSacc[kk * 4 + 3] += e2;
      }
    }
    prevAct = act;
    SIG1 = SIG; EPL1 = EPL; U1 = Utot; EPS1 = EPSacc;
    int na = 0; for (int e = 0; e < ne; e++) na += act[e];
    double sF = 0; for (int i = 0; i < nn; i++) sF += F[2 * i + 1];
    LOG(fmt("    ETAPA %s: %d de %d elementos activos, carga vertical %.3f kN, %s en %d iteraciones (%d incremento(s))%s", first ? "inicial" : "", na, ne, sF, c ? "CONVERGE" : "NO CONVERGE", it, nsub, c ? "" : fmt(" · carga alcanzada %.1f %%", 100 * alcanzada).c_str()));
    if (first) { uIni = u; hayUIni = true; }
    std::memcpy(outU, Utot.data(), sizeof(double) * ndof);
    return c;
  }

  /** σ del PROCEDIMIENTO K0 (= solver.ts estadoK0): σv = ∫γ dz de la columna de elementos ACTIVOS encima del punto de Gauss
   *  (suma por elemento de la cuerda vertical × su γ), σh = σzz = K0·σv, τ = 0 (compresión negativa). */
  void estadoK0() {
    vector<double> caja((size_t)ne * 3);
    for (int e = 0; e < ne; e++) { int a = ELE[e * 6], b = ELE[e * 6 + 1], c = ELE[e * 6 + 2]; caja[3 * e] = std::min({X[a], X[b], X[c]}); caja[3 * e + 1] = std::max({X[a], X[b], X[c]}); caja[3 * e + 2] = std::max({Y[a], Y[b], Y[c]}); }
    auto cuerda = [&](int e, double x, double& lo, double& hi) -> bool {
      int a = ELE[e * 6], b = ELE[e * 6 + 1], c = ELE[e * 6 + 2]; lo = INFINITY; hi = -INFINITY;
      const int pq[3][2] = {{a, b}, {b, c}, {c, a}};
      for (auto& r : pq) { int p = r[0], q = r[1]; double x1 = X[p], x2 = X[q]; if ((x - x1) * (x - x2) > 0 || x1 == x2) continue; double y = Y[p] + (Y[q] - Y[p]) * (x - x1) / (x2 - x1); lo = std::min(lo, y); hi = std::max(hi, y); }
      return hi > lo;
    };
    std::fill(SIG.begin(), SIG.end(), 0.0); std::fill(EPL.begin(), EPL.end(), 0.0); std::fill(hasDep.begin(), hasDep.end(), 0);
    for (int e = 0; e < ne; e++) {
      if (!act[e]) continue;
      int mm = EMAT[e] - 1; const double* M = &MAT[mm * 6];
      double k0 = mm < (int)K0v.size() ? K0v[mm] : NAN;
      if (!std::isfinite(k0)) k0 = (mm < (int)rigid.size() && rigid[mm]) ? M[1] / (1 - M[1]) : 1 - std::sin(M[2] * M_PI / 180);
      for (int q = 0; q < NG; q++) {
        double N[6], d1[6], d2[6]; t6(GP[q][0], GP[q][1], N, d1, d2); double x = 0, y = 0;
        for (int k = 0; k < 6; k++) { x += N[k] * X[ELE[e * 6 + k]]; y += N[k] * Y[ELE[e * 6 + k]]; }
        double sv = 0;
        for (int f = 0; f < ne; f++) {
          if (!act[f] || x < caja[3 * f] - 1e-12 || x > caja[3 * f + 1] + 1e-12 || caja[3 * f + 2] <= y) continue;
          double lo, hi; if (!cuerda(f, x, lo, hi)) continue; double L = hi - std::max(lo, y); if (L > 0) sv += L * MAT[(EMAT[f] - 1) * 6 + 4];
        }
        double* s = &SIG[((size_t)e * NG + q) * 4]; s[0] = -k0 * sv; s[1] = -sv; s[2] = -k0 * sv; s[3] = 0;
      }
    }
  }
  /** primera etapa con estado K0 (+ paso plástico nulo si inicial = 2): sin Newton de carga; u = 0 (= solver.ts etapaK0) */
  bool etapaK0(const vector<double>& F, double* outU) {
    estadoK0();
    vector<double> Fi(ndof, 0.0); fintSig(Fi.data());
    double mx = 0, sm = 0; for (int k = 0; k < nfree; k++) { int d = free_[k]; if (dormido[d]) continue; double r = F[d] - Fi[d]; mx = std::max(mx, std::fabs(r)); sm += std::fabs(r); }
    deseqMax = mx; deseqSuma = sm; deseqNulo = 0;
    LOG(fmt("    ESTADO INICIAL K0 (procedimiento K0, sin cálculo): fuerzas desequilibradas máx %.3f kN · Σ|R| %.3f kN%s", mx, sm, mx > 1e-3 ? " (superficie inclinada o capas no horizontales: el estado K0 NO está en equilibrio)" : " (en equilibrio)"));
    bool conv = true; int it = 0;
    if (inicial == 2) {
      vector<double> du; int n; bool c = nrstep(1.0, F.data(), 1, du, n, true); conv = c; it = n;
      vector<double> F2(ndof, 0.0); fintSig(F2.data()); double m2 = 0; for (int k = 0; k < nfree; k++) { int d = free_[k]; if (!dormido[d]) m2 = std::max(m2, std::fabs(F[d] - F2[d])); }
      deseqNulo = 1;
      LOG(fmt("    paso plástico nulo: %s en %d iteraciones · desequilibrio que queda %.2e kN (los desplazamientos del paso se ponen a 0)", c ? "CONVERGE" : "NO CONVERGE", n, m2));
    }
    gApex = 0.0;
    Flast = F; alcanzada = conv ? 1 : 0; prevAct = act;
    int na = 0; for (int e = 0; e < ne; e++) na += act[e];
    LOG(fmt("    ETAPA inicial: %d de %d elementos activos · estado %s%s", na, ne, inicial == 1 ? "K0" : "K0 + paso nulo", it ? fmt(" (%d it)", it).c_str() : ""));
    SIG1 = SIG; EPL1 = EPL; U1 = Utot; EPS1 = EPSacc;
    std::memcpy(outU, Utot.data(), sizeof(double) * ndof);
    return conv;
  }

  /** El estado INICIAL de la SRM (SRF = 1) con la carga TOTAL; si Newton no cierra de una vez, desde cero en 2, 4, 8, 16
   *  incrementos de carga (GEO5 también carga por pasos: «Attained loading»). Solo para SRF = 1: en los peldaños SRF > 1 la
   *  divergencia es la que fija el FS y no se reintenta. Si cierra de una vez, el camino es el de siempre (Demo04 intacto). */
  bool nrstepInc(double SRF, const double* F, int rstep, vector<double>& u, int& itOut) {
    if (nrstep(SRF, F, rstep, u, itOut)) return true;
    vector<double> Fk(ndof), du;
    for (int nsub = 2; nsub <= 16; nsub *= 2) {
      resetState(); u.assign(ndof, 0.0); bool c = true;
      for (int j = 1; j <= nsub && c; j++) {
        for (int d = 0; d < ndof; d++) Fk[d] = F[d] * j / nsub;
        int itj; c = nrstep(SRF, Fk.data(), rstep, du, itj, true); itOut += itj;
        if (c) { double m = 0; for (int d = 0; d < ndof; d++) m = std::max(m, std::fabs(du[d])); if (!(m < 1.0)) c = false; }
        if (c) for (int d = 0; d < ndof; d++) u[d] += du[d];
      }
      if (c) { LOG(fmt("    SRF=%.4f: converge con la carga en %d incrementos", SRF, nsub)); return true; }
    }
    return false;
  }

  /** Análisis de tensiones como GEO5 (Log_File del muro capturado el 29-sep-2026: «LOAD STEP … Current step = 0.100000»):
   *  la carga TOTAL entra en pasos de 0.1 desde cero; cada paso, Newton desde el anterior; si un paso diverge se vuelve al
   *  estado anterior y el paso se parte en dos (Relaxation factor of calculation step = 2), hasta 5 veces. */
  bool nrstepPasos(double SRF, const double* F, vector<double>& u, int& itOut) {
    resetState(); u.assign(ndof, 0.0); vector<double> Fk(ndof), du;
    double t = 0, dt = 0.1; int nrel = 0, k = 0;
    while (t < 1 - 1e-12) {
      double tn = std::min(1.0, t + dt);
      const vector<double> s0 = SIG, e0 = EPL, d0 = DEP; const vector<unsigned char> h0 = hasDep;
      for (int d = 0; d < ndof; d++) Fk[d] = F[d] * tn;
      int itk; bool c = nrstep(SRF, Fk.data(), ++k, du, itk, true); itOut += itk;
      if (c) { double m = 0; for (int d = 0; d < ndof; d++) m = std::max(m, std::fabs(du[d])); if (!(m < 1.0)) c = false; }
      if (c) { for (int d = 0; d < ndof; d++) u[d] += du[d]; t = tn; }
      else { SIG = s0; EPL = e0; DEP = d0; hasDep = h0; dt /= 2; if (++nrel > 5) { LOG(fmt("    tensiones: carga alcanzada %.1f %%", 100 * t)); return false; } }
    }
    LOG(fmt("    tensiones: 100 %% de la carga en %d pasos (%d relajaciones)", k - nrel, nrel));
    return true;
  }

  double runStage(const double* Ftot, double* outU, double* outUel, double* outSrf, double* outStepsU, int maxSteps) {
    const double RED0 = 0.9, RELAX = 2, MINSTEP = 0.99; const int MAXRELAX = 3;
    double Racc = 1, fs = 1; int nrelax = 0, rs = 0; std::string prog;
    vector<double> ulo(ndof, 0.0), u; int n0 = 0;
    // modo GEO5 del muro (bit 32): los pasos de carga de SRF 1 SIN porPaso (Tanda 13: así los 4 pasos del Log_File de GEO5 salen
    // iguales iteración a iteración); porPaso solo en los peldaños de la SRM
    const bool pp = porPaso; if (modoG5) porPaso = false;
    bool c0 = srmContinua ? nrstepPasos(1.0, Ftot, u, n0) : nrstepInc(1.0, Ftot, 0, u, n0);   // GEO5: pasos de 0.1
    porPaso = pp;
    // instantánea del estado de tensión (SRF=1) para los campos del visor
    SIG1 = SIG; EPL1 = EPL; U1 = u;
    guardarFalla(u, 1.0);   // sin peldaños convergidos, el «estado de falla» es el de SRF = 1
    for (int e = 0; e < ne; e++) for (int q = 0; q < NG; q++) {
      size_t kk = (size_t)e * NG + q; const double* B = &Bc[kk * 36]; double e0 = 0, e1 = 0, e2 = 0;
      for (int c = 0; c < 12; c++) { double v = u[edof[e * 12 + c]]; e0 += B[c] * v; e1 += B[12 + c] * v; e2 += B[24 + c] * v; }
      EPS1[kk * 4] = e0; EPS1[kk * 4 + 1] = e1; EPS1[kk * 4 + 2] = 0; EPS1[kk * 4 + 3] = e2;
    }
    vector<double> rhs(nfree), x(nfree);
    for (int k = 0; k < nfree; k++) rhs[k] = Ftot[free_[k]];
    Kel.solve(rhs.data(), x.data());
    std::fill(outUel, outUel + ndof, 0.0); for (int k = 0; k < nfree; k++) outUel[free_[k]] = x[k];
    LOG(fmt("    SRM rs00 paso=1.0000 SRF=1.0000 %s it=%d", c0 ? "CONVERGE" : "DIVERGE", n0));
    nstepsOut = 0;
    vector<double> uBase = u;   // SRM continuada: desplazamiento del último estado convergido
    vector<double> FLv(Ftot, Ftot + ndof), pend;   // pend = η·Δu de la última iteración del último peldaño convergido
    if (srmContinua && modoG5) {   // GEO5: ALoad = F_int del estado de SRF 1 (carga y referencia de las normas de los peldaños)
      soloFint = true; vector<double> z; int iz; nrstep(1.0, Ftot, 0, z, iz, true); soloFint = false; FLv = ALoadV;
      double a = 0, b = 0; for (int k = 0; k < nfree; k++) { a += FLv[free_[k]] * FLv[free_[k]]; b += Ftot[free_[k]] * Ftot[free_[k]]; }
      LOG(fmt("    SRM modo GEO5: |ALoad| = %.4f (|F| = %.4f)", std::sqrt(a), std::sqrt(b)));
    }
    const double* FL = FLv.data();
    if (!c0) {   // FS < 1 como GEO5: «Searching for stable parameters c and phi»: resistencia ×1/0.9 por intento (SRF 0.9, 0.81, …)
      // desde el estado de partida, hasta el PRIMERO que converge (Log_File de GEO5 2024, ACADS EX1(a): 0.656100). Tope propio 0.9^20.
      double f = 1; bool hallado = false;
      for (int k = 1; k <= 20 && !hallado; k++) {
        f *= RED0; rs++;
        int nit = 0; bool cv = srmContinua ? nrstepPasos(f, Ftot, u, nit) : nrstep(f, Ftot, rs, u, nit);
        bool ok = cv && std::isfinite(vnorm(u.data(), ndof));
        LOG(fmt("    SRM rs%02d paso=%.4f SRF=%.4f %s it=%d (FS < 1)", rs, RED0, f, ok ? "CONVERGE" : "DIVERGE", nit));
        if (ok) {
          fs = f; ulo = u; hallado = true; guardarFalla(u, f);
          if (nstepsOut < maxSteps) { outSrf[nstepsOut] = f; std::memcpy(outStepsU + (size_t)nstepsOut * ndof, u.data(), sizeof(double) * ndof); nstepsOut++; }
          double dxmax = 0; for (int i = 0; i < nn; i++) dxmax = std::max(dxmax, std::fabs(u[2 * i]));
          prog += fmt(" %.3f:%.0f", f, dxmax * 1e3);
        }
      }
      if (!hallado) fs = f;
      LOG(fmt("    progresion dx(mm) por SRF:%s", prog.c_str()));
      std::memcpy(outU, ulo.data(), sizeof(double) * ndof);
      return fs;
    }
    for (;;) {
      double s = 1 - (1 - RED0) / std::pow(RELAX, nrelax);
      if (s > MINSTEP) break;
      double trial = 1 / (Racc * s);
      if (trial > 3) break;
      rs++;
      int nit; bool conv;
      if (srmContinua) {
        const vector<double> s0 = SIG, e0 = EPL, d0 = DEP; const vector<unsigned char> h0 = hasDep;
        u0ext.clear(); if (modoG5 && !pend.empty()) u0ext = pend;
        vector<double> du; conv = nrstep(trial, FL, rs, du, nit, true, FL); u0ext.clear();
        if (conv) { double m = 0; for (int d = 0; d < ndof; d++) m = std::max(m, std::fabs(du[d])); if (!(m < 1.0)) conv = false; }
        if (conv) { u = uBase; for (int d = 0; d < ndof; d++) u[d] += du[d]; uBase = u; }
        else { SIG = s0; EPL = e0; DEP = d0; hasDep = h0; }
        if (modoG5) { if (conv) { pend.assign(ndof, 0.0); for (int d = 0; d < ndof; d++) pend[d] = lastEta * lastRaw[d]; } else pend.clear(); }
      } else conv = nrstep(trial, Ftot, rs, u, nit);   // SRF > 1: SIN reintento por incrementos (la divergencia de GEO5 es la que fija el FS; con reintento Demo04 etapa 3 daba 1.7369 en vez de 1.69)
      if (conv && std::isfinite(vnorm(u.data(), ndof))) {
        Racc *= s; fs = trial; ulo = u; guardarFalla(u, trial);
        if (nstepsOut < maxSteps) { outSrf[nstepsOut] = trial; std::memcpy(outStepsU + (size_t)nstepsOut * ndof, u.data(), sizeof(double) * ndof); nstepsOut++; }
        double dxmax = 0; for (int i = 0; i < nn; i++) dxmax = std::max(dxmax, std::fabs(u[2 * i]));
        prog += fmt(" %.3f:%.0f", trial, dxmax * 1e3);
        LOG(fmt("    SRM rs%02d paso=%.4f SRF=%.4f CONVERGE it=%d", rs, s, trial, nit));
      } else {
        nrelax++;
        LOG(fmt("    SRM rs%02d paso=%.4f SRF=%.4f DIVERGE relax=%d", rs, s, trial, nrelax));
        if (nrelax > MAXRELAX) break;
      }
    }
    LOG(fmt("    progresion dx(mm) por SRF:%s", prog.c_str()));
    std::memcpy(outU, ulo.data(), sizeof(double) * ndof);
    return fs;
  }

  // ======================================================================================================================
  // DINÁMICO NO LINEAL (Mohr-Coulomb de GEO5) = GeoFem.dynamicNL de solver.ts. Reglas de FRGeoFEM 2024 comprobadas contra el
  // solver corriendo (malla de 8 T6, 2 suelos MC, error relativo en u 3.9e-7; registros/2026-10-28_geo5_dinamico_captura_inputfile.md):
  //  · HHT-α con γ = ½ − α, β = (1−α)²/4 ((1+α) pesa K, C y la carga); u relativo a la base, V de la base por Newmark SIN pesar, a₀ = 0.
  //  · Rayleigh POR MATERIAL C = Σ(a·M + b·K elástica Edyn); la parte de masa actúa sobre la velocidad TOTAL: fuerza extra −C·r·V.
  //  · Edyn en K, M, retorno y tangente; tangente ELÁSTICA al empezar cada paso y rehecha en cada iteración; σ por iteración.
  //  · Búsqueda lineal (FUN_00403da0): g_LS con la inercia y el amortiguamiento CONGELADOS en η=0; si |g(η)|/|g(0)| > ls_tol:
  //    η ← η·e0/(e0−e1) (e = g·du) recortado a [η_min, η_max]; UNA actualización por llamada.
  // ======================================================================================================================
  static void bandMul(const Band& M, const double* x, double* y) {
    for (int i = 0; i < M.n; i++) {
      const double* rowI = &M.a[(size_t)i * M.w + (M.b - i)];
      int j0 = std::max(0, i - M.b), j1 = std::min(M.n - 1, i + M.b); double s = 0;
      for (int j = j0; j <= j1; j++) s += rowI[j] * x[j];
      y[i] = s;
    }
  }
  static void inv4x4(const double* D, double* out) {
    double A[4][8];
    for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) { A[i][j] = D[i * 4 + j]; A[i][4 + j] = (i == j) ? 1.0 : 0.0; }
    for (int c = 0; c < 4; c++) {
      int piv = c; for (int r = c + 1; r < 4; r++) if (std::fabs(A[r][c]) > std::fabs(A[piv][c])) piv = r;
      for (int j = 0; j < 8; j++) std::swap(A[c][j], A[piv][j]);
      double d = A[c][c]; for (int j = 0; j < 8; j++) A[c][j] /= d;
      for (int r = 0; r < 4; r++) if (r != c) { double f = A[r][c]; for (int j = 0; j < 8; j++) A[r][j] -= f * A[c][j]; }
    }
    for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) out[i * 4 + j] = A[i][4 + j];
  }
  /** Masa consistente en banda (mismo `map_` que K) y la fila completa de M·1 en x e y (con los gdl fijos). rho = densidad por material. */
  void massMatrix(const vector<double>& rho, Band& M, vector<double>& m1x, vector<double>& m1y) {
    M.init(nfree, band); m1x.assign(nfree, 0.0); m1y.assign(nfree, 0.0);
    double Nq[NG][6];
    for (int q = 0; q < NG; q++) { double d1[6], d2[6]; t6(GP[q][0], GP[q][1], Nq[q], d1, d2); }
    for (int e = 0; e < ne; e++) {
      double Me[36]; std::memset(Me, 0, sizeof Me); double r = rho[EMAT[e] - 1];
      for (int q = 0; q < NG; q++) { double w = r * dJw[(size_t)e * NG + q]; for (int a = 0; a < 6; a++) for (int b = 0; b < 6; b++) Me[a * 6 + b] += Nq[q][a] * Nq[q][b] * w; }
      const int* nd = &ELE[e * 6];
      for (int a = 0; a < 6; a++) {
        double row = 0; for (int b = 0; b < 6; b++) row += Me[a * 6 + b];
        for (int c = 0; c < 2; c++) {
          int ia = map_[2 * nd[a] + c]; if (ia < 0) continue;
          if (c == 0) m1x[ia] += row; else m1y[ia] += row;
          for (int b = 0; b < 6; b++) { int ib = map_[2 * nd[b] + c]; if (ib >= 0) M.add(ia, ib, Me[a * 6 + b]); }
        }
      }
    }
  }
  /** par: [0]α [1]β [2]γ [3]tolN [4]maxit [5]búsqueda lineal (0/1) [6]ls_tol [7]η_min [8]η_max [9]dir y (0 = x) [10]g.
   *  edyn/rho: por material (o nullptr); rayMat: (α_c, β_c) por material (o nullptr); times/acc: nst+1 valores (acc[0] se toma 0);
   *  sig0in: σ inicial por punto de Gauss (ngp·4) o nullptr (gravedad elástica con E estático). watchDof: gdl completos a guardar.
   *  Salidas: outHist[(nst+1)·nwatch] (u relativo), outU[ndof] (final), outIters[nst+1], outEtaMin[nst+1] (η mínimo del paso). */
  bool dynamicNL(const double* par, const double* edyn, const double* rho, const double* rayMat, const double* times, const double* acc, int nst,
                 const double* sig0in, const int* watchDof, int nwatch, double* outHist, double* outU, int* outIters, double* outEtaMin) {
    const double alpha = par[0], beta = par[1], gamma = par[2], tolN = par[3]; const int maxit = (int)par[4];
    const bool lsOn = par[5] != 0; const double lsTol = par[6], etaMin = par[7], etaMax = par[8]; const bool dirY = par[9] != 0; const double gAcc = par[10];
    const int n = nfree; const double PI = 3.14159265358979323846;
    vector<double> accv(acc, acc + nst + 1), V(nst + 1, 0.0); accv[0] = 0.0;
    { double ug = 0, vg = 0, ag = 0;
      for (int k = 1; k <= nst; k++) { double dt = times[k] - times[k - 1]; double ut = ug + dt * vg + dt * dt * (0.5 - beta) * ag, vt = vg + dt * (1 - gamma) * ag; ag = accv[k]; ug = ut + beta * dt * dt * ag; vg = vt + gamma * dt * ag; V[k] = vg; } }
    // σ inicial: gravedad elástica con el E ESTÁTICO (antes de cambiar a Edyn)
    vector<double> sig0((size_t)ne * NG * 4);
    if (sig0in) sig0.assign(sig0in, sig0in + sig0.size());
    else {
      vector<double> rhs(n), u0(n), uf(ndof, 0.0);
      for (int i = 0; i < n; i++) rhs[i] = Fg2[free_[i]];
      Kel.solve(rhs.data(), u0.data()); for (int i = 0; i < n; i++) uf[free_[i]] = u0[i];
      for (int e = 0; e < ne; e++) { const double* De = &D4[(size_t)EMAT[e] * 16];
        for (int q = 0; q < NG; q++) { size_t kk = (size_t)e * NG + q; const double* B = &Bc[kk * 36]; double e0 = 0, e1 = 0, e2 = 0;
          for (int c = 0; c < 12; c++) { double v = uf[edof[e * 12 + c]]; e0 += B[c] * v; e1 += B[12 + c] * v; e2 += B[24 + c] * v; }
          double de[4] = {e0, e1, 0, e2};
          for (int i = 0; i < 4; i++) { double s = 0; for (int j = 0; j < 4; j++) s += De[i * 4 + j] * de[j]; sig0[kk * 4 + i] = s; } } }
    }
    // estado a restaurar al final
    vector<double> D4s = D4, Dinvs = Dinv, SIGs = SIG, EPLs = EPL, DEPs = DEP; vector<unsigned char> hs = hasDep; auto mcps = mcp;
    const bool gz = gDesempateZ, gxy = gEmpateXY;
    // constitutivo dinámico (Edyn) y parámetros MC (sin reducción SRF)
    if ((int)mcp.size() < nmat + 1) mcp.resize(nmat + 1);
    for (int mm = 0; mm < nmat; mm++) {
      double E = edyn ? edyn[mm] : MAT[mm * 6], nu = MAT[mm * 6 + 1], f = E / ((1 + nu) * (1 - 2 * nu));
      double* D = &D4[(size_t)(mm + 1) * 16]; for (int i = 0; i < 16; i++) D[i] = 0;
      D[0] = f * (1 - nu); D[1] = f * nu; D[2] = f * nu; D[4] = f * nu; D[5] = f * (1 - nu); D[6] = f * nu; D[8] = f * nu; D[9] = f * nu; D[10] = f * (1 - nu); D[15] = f * (1 - 2 * nu) / 2;
      inv4x4(D, &Dinv[(size_t)(mm + 1) * 16]);
      double phi = MAT[mm * 6 + 2] * PI / 180, psi = MAT[mm * 6 + 5] * PI / 180;
      mcp[mm + 1] = {phi, MAT[mm * 6 + 3], std::min(psi, phi)};
    }
    std::vector<std::array<double, 2>> ab(nmat + 1, std::array<double, 2>{0.0, 1e30});   // sin Drucker-Prager: solo MC (model=1) o elástico
    gDesempateZ = false; gEmpateXY = true;
    // masa, Rayleigh por material
    vector<double> rhoV(nmat); for (int j = 0; j < nmat; j++) rhoV[j] = rho ? rho[j] : MAT[j * 6 + 4] / gAcc;
    Band M; vector<double> m1x, m1y; massMatrix(rhoV, M, m1x, m1y);
    const vector<double>& r = dirY ? m1y : m1x;
    Band C; C.init(n, band); vector<double> Cr(n, 0.0); bool hasC = false;
    if (rayMat) for (int mm = 0; mm < nmat; mm++) if (rayMat[2 * mm] != 0 || rayMat[2 * mm + 1] != 0) hasC = true;
    if (hasC) for (int mm = 0; mm < nmat; mm++) {
      double am = rayMat[2 * mm], bm = rayMat[2 * mm + 1]; if (am == 0 && bm == 0) continue;
      vector<double> rm(nmat, 0.0); rm[mm] = rhoV[mm]; Band Mm; vector<double> a1, a2; massMatrix(rm, Mm, a1, a2);
      vector<double> saved = D4; for (int j = 0; j < nmat; j++) if (j != mm) for (int i = 0; i < 16; i++) D4[(size_t)(j + 1) * 16 + i] = 0;
      Band Km; Km.init(n, band); assembleK(Km, true); D4 = saved;
      for (size_t q = 0; q < C.a.size(); q++) C.a[q] += am * Mm.a[q] + bm * Km.a[q];
      const vector<double>& rr = dirY ? a2 : a1; for (int i = 0; i < n; i++) Cr[i] += am * rr[i];
    }
    // estado inicial
    for (size_t i = 0; i < SIG.size(); i++) SIG[i] = sig0[i];
    std::fill(EPL.begin(), EPL.end(), 0.0); std::fill(hasDep.begin(), hasDep.end(), 0);
    vector<double> Fi(ndof, 0.0), du_f(ndof, 0.0), tmp(n), f0(n), fde(n, 0.0);
    auto fintFree = [&](double* out) { fintSig(Fi.data()); for (int i = 0; i < n; i++) out[i] = Fi[free_[i]]; };
    fintFree(f0.data());
    vector<double> u(n, 0.0), v(n, 0.0), a(n, 0.0), ut(n), vt(n), rhs(n), uk(n), Rr(n), du(n), w1(n), w2(n), w3(n), gt(n), Mdu(n), uTry(n);
    Band Kef; Kef.init(n, band);
    auto Fk = [&](int k, int i) { return -r[i] * accv[k] - Cr[i] * V[k]; };   // F = −M·1·a_g − C·1·V (K·1 = 0)
    auto record = [&](int k) {
      for (int j = 0; j < nwatch; j++) { int d = watchDof[j]; outHist[(size_t)k * nwatch + j] = (d >= 0 && map_[d] >= 0) ? u[map_[d]] : 0.0; }
    };
    if (outIters) outIters[0] = 0; if (outEtaMin) outEtaMin[0] = 1.0; record(0);
    bool todoOk = true; int totIt = 0;
    for (int k = 1; k <= nst; k++) {
      const double dt = times[k] - times[k - 1], b1 = 1 / (beta * dt * dt), b4 = gamma / (beta * dt);
      for (int i = 0; i < n; i++) { ut[i] = u[i] + dt * v[i] + dt * dt * (0.5 - beta) * a[i]; vt[i] = v[i] + dt * (1 - gamma) * a[i]; }
      if (hasC) bandMul(C, v.data(), w1.data()); else std::fill(w1.begin(), w1.end(), 0.0);
      double rmax = 0;
      for (int i = 0; i < n; i++) { rhs[i] = (1 + alpha) * Fk(k, i) - alpha * Fk(k - 1, i) + alpha * (w1[i] + fde[i]); rmax = std::max(rmax, std::fabs(rhs[i])); }
      for (int i = 0; i < n; i++) uk[i] = u[i];
      std::fill(hasDep.begin(), hasDep.end(), 0);                      // flags limpios: la tangente de la 1.ª iteración es elástica
      // R = M·an + (1+α)(C·vn + fde) − rhs, con an = (uk−ut)·b1 y vn = vt + γ·dt·an
      auto residuo = [&](const double* ukv, const double* fdev, double* out) {
        for (int i = 0; i < n; i++) w1[i] = (ukv[i] - ut[i]) * b1;
        bandMul(M, w1.data(), w2.data());
        if (hasC) { for (int i = 0; i < n; i++) w1[i] = vt[i] + gamma * dt * w1[i]; bandMul(C, w1.data(), w3.data()); } else std::fill(w3.begin(), w3.end(), 0.0);
        for (int i = 0; i < n; i++) out[i] = w2[i] + (1 + alpha) * (w3[i] + fdev[i]) - rhs[i];
      };
      int it = 0; double etaMinStep = 1.0;
      for (; it < maxit; it++) {
        residuo(uk.data(), fde.data(), Rr.data());
        double mx = 0; for (int i = 0; i < n; i++) mx = std::max(mx, std::fabs(Rr[i]));
        if (mx < tolN * std::max(1.0, rmax)) break;
        assembleK(Kt, false);
        for (size_t q = 0; q < Kef.a.size(); q++) Kef.a[q] = b1 * M.a[q] + (1 + alpha) * ((hasC ? b4 * C.a[q] : 0.0) + Kt.a[q]);
        if (!Kef.factor()) { LOG(fmt("  dynamicNL: K efectiva singular en el paso %d", k)); todoOk = false; break; }
        Kef.solve(Rr.data(), du.data()); for (int i = 0; i < n; i++) du[i] = -du[i];
        double eta = 1;
        if (lsOn) {
          double gn0 = 0, s0 = 0; for (int i = 0; i < n; i++) { gn0 += Rr[i] * Rr[i]; s0 += du[i] * Rr[i]; } gn0 = std::sqrt(gn0);
          // la parte de R que varía con η por la inercia y el amortiguamiento viscoso se resta: queda CONGELADA en η = 0
          bandMul(M, du.data(), w1.data()); if (hasC) bandMul(C, du.data(), w2.data());
          for (int i = 0; i < n; i++) Mdu[i] = b1 * w1[i] + (hasC ? (1 + alpha) * b4 * w2[i] : 0.0);
          for (int i = 0; i < n; i++) uTry[i] = uk[i] + du[i];            // η = 1
          std::fill(du_f.begin(), du_f.end(), 0.0); for (int i = 0; i < n; i++) du_f[free_[i]] = du[i];
          assembleInc(du_f.data(), ab, false, Fi.data()); for (int i = 0; i < n; i++) tmp[i] = Fi[free_[i]] - f0[i];
          residuo(uTry.data(), tmp.data(), gt.data());
          double gn1 = 0, s1 = 0; for (int i = 0; i < n; i++) { gt[i] -= Mdu[i]; gn1 += gt[i] * gt[i]; s1 += du[i] * gt[i]; } gn1 = std::sqrt(gn1);
          if (gn1 / gn0 > lsTol && gn0 > 1e-12 && std::fabs(s0 - s1) > 1e-12) {
            double en = s0 / (s0 - s1);
            eta = en < etaMin ? etaMin : (en >= etaMax ? etaMax : en);
          }
        }
        etaMinStep = std::min(etaMinStep, eta);
        std::fill(du_f.begin(), du_f.end(), 0.0); for (int i = 0; i < n; i++) du_f[free_[i]] = eta * du[i];
        assembleInc(du_f.data(), ab, true, Fi.data());                    // σ guardada ← retorno(σ + De·B·η·du); DEP de esta iteración
        fintFree(tmp.data()); for (int i = 0; i < n; i++) fde[i] = tmp[i] - f0[i];
        for (int i = 0; i < n; i++) uk[i] += eta * du[i];
      }
      if (it >= maxit) { LOG(fmt("  dynamicNL: paso %d no converge en %d iteraciones", k, maxit)); todoOk = false; }
      totIt += it;
      if (outIters) outIters[k] = it; if (outEtaMin) outEtaMin[k] = etaMinStep;
      for (int i = 0; i < n; i++) { double an = (uk[i] - ut[i]) * b1; v[i] = vt[i] + gamma * dt * an; a[i] = an; u[i] = uk[i]; }
      record(k);
      if (!todoOk) break;
    }
    if (outU) { std::fill(outU, outU + ndof, 0.0); for (int i = 0; i < n; i++) outU[free_[i]] = u[i]; }
    LOG(fmt("DINAMICO no lineal (MC GEO5, C++): HHT beta=%g gamma=%g alpha=%g, %d pasos, %d iteraciones", beta, gamma, alpha, nst, totIt));
    // restaurar
    D4 = D4s; Dinv = Dinvs; mcp = mcps; SIG = SIGs; EPL = EPLs; DEP = DEPs; hasDep = hs; gDesempateZ = gz; gEmpateXY = gxy;
    return todoOk;
  }
};


// ==================== DINÁMICO LINEAL (= solver.ts massMatrix / modes / dynamic y dyn/dinamico.ts correrDinamico) ====================
// Port línea a línea del motor TS (validado contra Abaqus/Standard a 4 decimales en la columna de suelo y el muro de Manabí): mismo
// orden de sumas, misma banda, mismo Jacobi del subespacio y la misma semilla de los vectores de arranque → mismos números que TS.
static void bandMul(const Band& M, const double* x, double* y) {
  for (int i = 0; i < M.n; i++) {
    const double* rowI = &M.a[(size_t)i * M.w + (M.b - i)];
    int j0 = std::max(0, i - M.b), j1 = std::min(M.n - 1, i + M.b); double s = 0;
    for (int j = j0; j <= j1; j++) s += rowI[j] * x[j];
    y[i] = s;
  }
}
/** Math.hypot de V8 (dos argumentos): normaliza por el mayor y suma con Kahan; da el mismo bit que el navegador */
static double hypotV8(double x, double y) {
  double a = std::fabs(x), b = std::fabs(y);
  if (std::isnan(x) || std::isnan(y)) return (a == INFINITY || b == INFINITY) ? INFINITY : NAN;
  double mx = 0; if (a > mx) mx = a; if (b > mx) mx = b;
  if (mx == INFINITY) return INFINITY; if (mx == 0) return 0;
  double sum = 0, comp = 0;
  for (double v : {a, b}) { double n = v / mx, summand = n * n - comp, pre = sum + summand; comp = (pre - sum) - summand; sum = pre; }
  return std::sqrt(sum) * mx;
}
/** A·z = λ·B·z pequeño (= genEigSym de solver.ts): Cholesky de B y Jacobi cíclico sobre L⁻¹AL⁻ᵀ; λ ascendentes, Q por filas */
static void genEigSym(const vector<double>& A, const vector<double>& Bm, int q, vector<double>& ev, vector<double>& Q) {
  vector<double> L((size_t)q * q, 0.0);
  for (int j = 0; j < q; j++) {
    double s = Bm[j * q + j]; for (int k = 0; k < j; k++) s -= L[j * q + k] * L[j * q + k];
    L[j * q + j] = std::sqrt(s);
    for (int i = j + 1; i < q; i++) { double t = Bm[i * q + j]; for (int k = 0; k < j; k++) t -= L[i * q + k] * L[j * q + k]; L[i * q + j] = t / L[j * q + j]; }
  }
  vector<double> Li((size_t)q * q, 0.0);
  for (int j = 0; j < q; j++) { Li[j * q + j] = 1 / L[j * q + j]; for (int i = j + 1; i < q; i++) { double s = 0; for (int k = j; k < i; k++) s -= L[i * q + k] * Li[k * q + j]; Li[i * q + j] = s / L[i * q + i]; } }
  vector<double> T((size_t)q * q, 0.0), S((size_t)q * q, 0.0), V((size_t)q * q, 0.0);
  for (int i = 0; i < q; i++) for (int j = 0; j < q; j++) { double s = 0; for (int k = 0; k < q; k++) s += Li[i * q + k] * A[k * q + j]; T[i * q + j] = s; }
  for (int i = 0; i < q; i++) for (int j = 0; j < q; j++) { double s = 0; for (int k = 0; k < q; k++) s += T[i * q + k] * Li[j * q + k]; S[i * q + j] = s; }
  for (int i = 0; i < q; i++) V[i * q + i] = 1;
  for (int sweep = 0; sweep < 100; sweep++) {
    double off = 0, dia = 0;
    for (int i = 0; i < q; i++) for (int j = 0; j < q; j++) { double v = S[i * q + j]; if (i != j) off += v * v; else dia += v * v; }
    if (off <= 1e-30 * dia) break;
    for (int p = 0; p < q - 1; p++) for (int r = p + 1; r < q; r++) {
      double apr = S[p * q + r]; if (std::fabs(apr) < 1e-300) continue;
      double th = (S[r * q + r] - S[p * q + p]) / (2 * apr);
      double sg = (th == 0 || std::isnan(th)) ? 1.0 : (th > 0 ? 1.0 : -1.0);   // Math.sign(th || 1)
      double t = sg / (std::fabs(th) + std::sqrt(th * th + 1)), cs = 1 / std::sqrt(t * t + 1), sn = t * cs;
      for (int k = 0; k < q; k++) { double skp = S[k * q + p], skr = S[k * q + r]; S[k * q + p] = cs * skp - sn * skr; S[k * q + r] = sn * skp + cs * skr; }
      for (int k = 0; k < q; k++) { double spk = S[p * q + k], srk = S[r * q + k]; S[p * q + k] = cs * spk - sn * srk; S[r * q + k] = sn * spk + cs * srk; }
      for (int k = 0; k < q; k++) { double vkp = V[k * q + p], vkr = V[k * q + r]; V[k * q + p] = cs * vkp - sn * vkr; V[k * q + r] = sn * vkp + cs * vkr; }
    }
  }
  vector<int> idx(q); for (int i = 0; i < q; i++) idx[i] = i;
  std::stable_sort(idx.begin(), idx.end(), [&](int a, int b) { return S[a * q + a] - S[b * q + b] < 0; });
  ev.assign(q, 0.0); Q.assign((size_t)q * q, 0.0);
  for (int jj = 0; jj < q; jj++) {
    int j = idx[jj]; ev[jj] = S[j * q + j];
    for (int i = 0; i < q; i++) { double s = 0; for (int k = 0; k < q; k++) s += Li[k * q + i] * V[k * q + j]; Q[i * q + jj] = s; }
  }
}
static double vdotn(const vector<double>& a, const vector<double>& b) { double s = 0; for (size_t i = 0; i < a.size(); i++) s += a[i] * b[i]; return s; }

/** Matriz de banda en CSR con SOLO los no nulos, en orden de columna creciente: el producto da el mismo bit que bandMul (sumar
 *  0·x no cambia una suma) y lee ~10 veces menos memoria (la banda de RCM guarda muchos ceros). */
struct Csr {
  vector<int> ptr, col; vector<double> val;
  void from(const Band& M) {
    ptr.assign(M.n + 1, 0); col.clear(); val.clear();
    for (int i = 0; i < M.n; i++) {
      const double* rowI = &M.a[(size_t)i * M.w + (M.b - i)];
      int j0 = std::max(0, i - M.b), j1 = std::min(M.n - 1, i + M.b);
      for (int j = j0; j <= j1; j++) if (rowI[j] != 0.0) { col.push_back(j); val.push_back(rowI[j]); }
      ptr[i + 1] = (int)col.size();
    }
  }
  void mul(const double* x, double* y) const {
    for (int i = 0; i < (int)ptr.size() - 1; i++) { double s = 0; for (int k = ptr[i]; k < ptr[i + 1]; k++) s += val[k] * x[col[k]]; y[i] = s; }
  }
};
/** Sustitución con la LU de banda saltando los ceros EXACTOS de cada fila (perfil): mismo bit que Band::solve */
struct Sky {
  const Band* B = nullptr; vector<int> lo, hi;
  void from(const Band& K) {
    B = &K; lo.assign(K.n, 0); hi.assign(K.n, 0);
    for (int i = 0; i < K.n; i++) {
      const double* rowI = &K.a[(size_t)i * K.w + (K.b - i)];
      int j0 = std::max(0, i - K.b), j1 = std::min(K.n - 1, i + K.b), a = i, b = i;
      for (int j = j0; j < i; j++) if (rowI[j] != 0.0) { a = j; break; }
      for (int j = j1; j > i; j--) if (rowI[j] != 0.0) { b = j; break; }
      lo[i] = a; hi[i] = b;
    }
  }
  void solve(const double* rhs, double* x) const {
    const Band& K = *B; int n = K.n;
    for (int i = 0; i < n; i++) x[i] = rhs[i];
    for (int i = 0; i < n; i++) { const double* rowI = &K.a[(size_t)i * K.w + (K.b - i)]; double s = x[i]; for (int j = lo[i]; j < i; j++) s -= rowI[j] * x[j]; x[i] = s; }
    for (int i = n - 1; i >= 0; i--) { const double* rowI = &K.a[(size_t)i * K.w + (K.b - i)]; double s = x[i]; for (int j = i + 1; j <= hi[i]; j++) s -= rowI[j] * x[j]; x[i] = s / rowI[i]; }
  }
};
struct DynLin {
  Csr Ms, Cs, Ks; Sky Kefs;
  GeoFem* g; Band M, K, C, Kef; vector<double> m1x, m1y, r, u, v, a, R, w1, w2, u1, ag, uf, vf, Fw;
  double massTotal = 0, alpha, beta, gamma, dt, b1, b2, b3, b4, b5, b6, Fprev = 0, bRay = 0, signo = 1, peso = 0; bool hasC = false;
  int nst = 0, s = 0, cada = 1; vector<int> watch, empE, empN;
  vector<double> hist;          // por paso: (ux, ax) de cada nudo vigilado
  vector<double> Ed; vector<float> env, snaps; vector<double> snapT;

  void massMatrix(double gg) {
    M.init(g->nfree, g->band); m1x.assign(g->nfree, 0.0); m1y.assign(g->nfree, 0.0); massTotal = 0;
    double NS[7][6]; for (int q = 0; q < NG; q++) { double d1[6], d2[6]; t6(GP[q][0], GP[q][1], NS[q], d1, d2); }
    double Me[36];
    for (int e = 0; e < g->ne; e++) {
      double rho = g->MAT[(g->EMAT[e] - 1) * 6 + 4] / gg; std::memset(Me, 0, sizeof Me);
      for (int q = 0; q < NG; q++) { const double* N = NS[q]; double w = rho * g->dJw[(size_t)e * NG + q]; massTotal += w; for (int a = 0; a < 6; a++) for (int b = 0; b < 6; b++) Me[a * 6 + b] += N[a] * N[b] * w; }
      const int* nd = &g->ELE[e * 6];
      for (int a = 0; a < 6; a++) {
        double row = 0; for (int b = 0; b < 6; b++) row += Me[a * 6 + b];
        for (int c = 0; c < 2; c++) {
          int ia = g->map_[2 * nd[a] + c]; if (ia < 0) continue;
          if (c == 0) m1x[ia] += row; else m1y[ia] += row;
          for (int b = 0; b < 6; b++) { int ib = g->map_[2 * nd[b] + c]; if (ib >= 0) M.add(ia, ib, Me[a * 6 + b]); }
        }
      }
    }
  }
  /** fuerzas nodales internas ∫Bᵀσ de `elems` con σ = De·B·u (= elasticNodalForces) */
  void nodalForces(const double* uu, vector<double>& F) {
    F.assign(g->ndof, 0.0); double deps[4], sg[4];
    for (int e : empE) {
      const double* De = &g->D4[(size_t)g->EMAT[e] * 16];
      for (int q = 0; q < NG; q++) {
        size_t kk = (size_t)e * NG + q; const double* B = &g->Bc[kk * 36]; double e0 = 0, e1 = 0, e2 = 0;
        for (int c = 0; c < 12; c++) { double vv = uu[g->edof[e * 12 + c]]; e0 += B[c] * vv; e1 += B[12 + c] * vv; e2 += B[24 + c] * vv; }
        deps[0] = e0; deps[1] = e1; deps[2] = 0; deps[3] = e2;
        for (int i = 0; i < 4; i++) { double ss = 0; for (int j = 0; j < 4; j++) ss += De[i * 4 + j] * deps[j]; sg[i] = ss; }
        double w = g->dJw[kk];
        for (int c = 0; c < 12; c++) F[g->edof[e * 12 + c]] += (B[c] * sg[0] + B[12 + c] * sg[1] + B[24 + c] * sg[3]) * w;
      }
    }
  }
  double emp(const double* uu) { nodalForces(uu, Fw); double h = 0; for (int n : empN) h += Fw[2 * n]; return signo * h; }
  void scatter(const vector<double>& x, vector<double>& out) { for (int d = 0; d < g->ndof; d++) { int k = g->map_[d]; out[d] = k >= 0 ? x[k] : 0; } }
  void rec(int st) {
    size_t nw = watch.size();
    for (size_t j = 0; j < nw; j++) { int kx = g->map_[2 * watch[j]]; hist[((size_t)st * nw + j) * 2] = kx >= 0 ? u[kx] : 0; hist[((size_t)st * nw + j) * 2 + 1] = kx >= 0 ? a[kx] : 0; }
    scatter(u, uf); scatter(v, vf);
    if (!empE.empty()) { for (int i = 0; i < g->ndof; i++) w2[i] = uf[i] + bRay * vf[i]; Ed[st] = emp(w2.data()); }
    for (int i = 0; i < g->nn; i++) { double q = hypotV8(uf[2 * i], uf[2 * i + 1]); if (q > (double)env[i]) env[i] = (float)q; }
    if (st % cada == 0 || st == nst) { snapT.push_back(st * dt); for (int d = 0; d < g->ndof; d++) snaps.push_back((float)uf[d]); }
  }
  bool init(const double* par, const double* agArr, int nst_) {
    alpha = par[0]; dt = par[1]; double ra = par[2], rb = par[3], gg = par[4]; bRay = par[5]; signo = par[6]; cada = (int)par[7]; int dirY = (int)par[8];
    beta = alpha != 0 ? (1 - alpha) * (1 - alpha) / 4 : 0.25; gamma = alpha != 0 ? (1 - 2 * alpha) / 2 : 0.5;
    const double c = 0.5;
    b1 = 1 / beta / dt / dt; b2 = 1 / beta / dt; b3 = (1 - 2 * beta) * c / beta; b4 = gamma / beta / dt; b5 = gamma / beta - 1; b6 = (gamma - 2 * beta) * c / beta * dt;
    int n = g->nfree; nst = nst_; ag.assign(agArr, agArr + nst + 1);
    massMatrix(gg); r = dirY ? m1y : m1x;
    K.init(n, g->band); g->assembleK(K, true);
    hasC = ra != 0 || rb != 0; C.init(n, g->band);
    if (hasC) for (size_t k = 0; k < C.a.size(); k++) C.a[k] = ra * M.a[k] + rb * K.a[k];
    Kef.init(n, g->band);
    for (size_t k = 0; k < Kef.a.size(); k++) Kef.a[k] = b1 * M.a[k] + (1 + alpha) * (b4 * C.a[k] + K.a[k]);
    if (!Kef.factor()) return false;
    Ms.from(M); if (hasC) Cs.from(C); if (alpha != 0) Ks.from(K); Kefs.from(Kef);
    u.assign(n, 0.0); v.assign(n, 0.0); a.assign(n, 0.0); R.assign(n, 0.0); w1.assign(n, 0.0); u1.assign(n, 0.0);
    w2.assign(std::max(n, g->ndof), 0.0); uf.assign(g->ndof, 0.0); vf.assign(g->ndof, 0.0);
    double ag0 = ag[0];
    if (ag0 != 0) { Band Mf = M; Mf.factor(); for (int k = 0; k < n; k++) w1[k] = -r[k] * ag0; Mf.solve(w1.data(), a.data()); }
    hist.assign((size_t)(nst + 1) * watch.size() * 2, 0.0); Ed.assign(nst + 1, 0.0); env.assign(g->nn, 0.0f); snaps.clear(); snapT.clear();
    // peso del relleno sobre el trasdós (estático elástico con la gravedad Fg2): referencia del empuje dinámico
    if (!empE.empty()) { vector<double> rhs(n), x(n), full(g->ndof); for (int k = 0; k < n; k++) rhs[k] = g->Fg2[g->free_[k]]; g->Kel.solve(rhs.data(), x.data()); scatter(x, full); peso = emp(full.data()); }
    s = 0; Fprev = ag0; rec(0);
    LOG(fmt("DINÁMICO lineal (WASM): Newmark β=%g γ=%g α=%g, Δt=%g s, %d pasos", beta, gamma, alpha, dt, nst));
    return true;
  }
  int steps(int kmax) {
    int n = g->nfree;
    for (int k = 0; k < kmax && s < nst; k++) {
      s++; double agN = ag[s];
      for (int i = 0; i < n; i++) w1[i] = b1 * u[i] + b2 * v[i] + b3 * a[i];
      Ms.mul(w1.data(), R.data());
      for (int i = 0; i < n; i++) R[i] += -r[i] * ((1 + alpha) * agN - alpha * Fprev);
      if (hasC) { for (int i = 0; i < n; i++) w1[i] = (1 + alpha) * (b4 * u[i] + b5 * v[i] + b6 * a[i]) + alpha * v[i]; Cs.mul(w1.data(), w2.data()); for (int i = 0; i < n; i++) R[i] += w2[i]; }
      if (alpha != 0) { Ks.mul(u.data(), w2.data()); for (int i = 0; i < n; i++) R[i] += alpha * w2[i]; }
      Kefs.solve(R.data(), u1.data());
      for (int i = 0; i < n; i++) { double a1 = b1 * (u1[i] - u[i]) - b2 * v[i] - b3 * a[i]; v[i] += dt * ((1 - gamma) * a[i] + gamma * a1); a[i] = a1; }
      u = u1; Fprev = agN;
      rec(s);
    }
    return s;
  }
};
static vector<DynLin*> dyns;

static vector<GeoFem*> handles;

extern "C" {
EMSCRIPTEN_KEEPALIVE
int geofem_create(int nn, int ne, const double* X, const double* Y, const int* ELE, const int* EMAT, int nfixed, const int* FIXED, int nmat, const double* MAT) {
  GeoFem* g = new GeoFem();
  g->nn = nn; g->ne = ne; g->nmat = nmat;
  g->X.assign(X, X + nn); g->Y.assign(Y, Y + nn); g->ELE.assign(ELE, ELE + 6 * ne); g->EMAT.assign(EMAT, EMAT + ne);
  g->FIXED.assign(FIXED, FIXED + nfixed); g->MAT.assign(MAT, MAT + 6 * nmat);
  g->build();
  handles.push_back(g);
  return (int)handles.size() - 1;
}
// materiales RÍGIDOS (muros): 1 por material, en el mismo orden que MAT. Se llama justo tras geofem_create.
EMSCRIPTEN_KEEPALIVE void geofem_set_rigid(int h, const int* rigid, int n) { GeoFem* g = handles[h]; g->rigid.assign(rigid, rigid + n); }
// modo GEO5 por bits: 1 SRM continuada + tensiones en pasos de 0.1 + normas respecto a ‖F‖ · 2 tangente inicial con la
// resistencia reducida · 4 búsqueda lineal de 3 pasadas · 8 norma de energía con el residuo de la iteración ANTERIOR
// · 16 porPaso · 32 modo GEO5 del muro (ALoad = F_int, u0 = η·Δu del último peldaño) · 64 desempate σz delante. Muro: 115
EMSCRIPTEN_KEEPALIVE void geofem_set_apex(double a) { GeoFem::gApex = a; }
EMSCRIPTEN_KEEPALIVE void geofem_set_srm(int h, int f) { GeoFem* g = handles[h]; g->srmContinua = f & 1; g->tangIni = (f & 2) != 0; g->lsMax = (f & 4) ? 3 : 1; g->energiaPrev = (f & 8) != 0; g->porPaso = (f & 16) != 0; g->modoG5 = (f & 32) != 0; GeoFem::gDesempateZ = (f & 64) != 0; }
EMSCRIPTEN_KEEPALIVE void geofem_set_model(int h, const int* m, int n) { GeoFem* g = handles[h]; g->model.assign(m, m + n); }
EMSCRIPTEN_KEEPALIVE void geofem_set_mat(int h, const double* MAT) { GeoFem* g = handles[h]; std::memcpy(g->MAT.data(), MAT, sizeof(double) * 6 * g->nmat); }
EMSCRIPTEN_KEEPALIVE int geofem_band(int h) { return handles[h]->band; }
EMSCRIPTEN_KEEPALIVE int geofem_nfree(int h) { return handles[h]->nfree; }
EMSCRIPTEN_KEEPALIVE double* geofem_gravity(int h) { return handles[h]->Fg2.data(); }
EMSCRIPTEN_KEEPALIVE int geofem_nsteps(int h) { return handles[h]->nstepsOut; }
EMSCRIPTEN_KEEPALIVE int geofem_ngp(int h) { return handles[h]->ne * NG; }
// estado de TENSIÓN de la última etapa (SRF=1): σ (4/GP: xx yy zz xy), ε_pl (4/GP), ε (4/GP), u (ndof)
EMSCRIPTEN_KEEPALIVE void geofem_state1(int h, double* sig, double* epl, double* eps, double* u1) {
  GeoFem* g = handles[h]; size_t n = (size_t)g->ne * NG * 4;
  std::memcpy(sig, g->SIG1.data(), sizeof(double) * n); std::memcpy(epl, g->EPL1.data(), sizeof(double) * n); std::memcpy(eps, g->EPS1.data(), sizeof(double) * n);
  std::memcpy(u1, g->U1.data(), sizeof(double) * g->ndof);
}
// estado de FALLA de la última etapa (último peldaño convergido de la SRM): σ, ε_pl, ε (4/GP), plástico 0/1 por GP; devuelve su SRF
EMSCRIPTEN_KEEPALIVE double geofem_statefs(int h, double* sig, double* epl, double* eps, double* plas) {
  GeoFem* g = handles[h]; size_t n = (size_t)g->ne * NG * 4;
  if (g->SIGF.size() != n) return 0;
  std::memcpy(sig, g->SIGF.data(), sizeof(double) * n); std::memcpy(epl, g->EPLF.data(), sizeof(double) * n); std::memcpy(eps, g->EPSF.data(), sizeof(double) * n);
  for (size_t k = 0; k < n / 4; k++) plas[k] = g->PLF[k];
  return g->srfF;
}
EMSCRIPTEN_KEEPALIVE
double geofem_run_stage(int h, const double* F, double* outU, double* outUel, double* outSrf, double* outStepsU, int maxSteps) {
  return handles[h]->runStage(F, outU, outUel, outSrf, outStepsU, maxSteps);
}
EMSCRIPTEN_KEEPALIVE int geofem_run_staged(int h, const int* act, const double* F, int first, double* outU) { return handles[h]->runStaged(act, F, first != 0, outU) ? 1 : 0; }
EMSCRIPTEN_KEEPALIVE double geofem_alcanzada(int h) { return handles[h]->alcanzada; }
// etapas con cambio de material (emat: material de cada elemento en la etapa; 0 = los de la malla)
EMSCRIPTEN_KEEPALIVE int geofem_run_staged2(int h, const int* act, const double* F, int first, const int* emat, double* outU) { return handles[h]->runStaged(act, F, first != 0, outU, emat) ? 1 : 0; }
// estado inicial: modo 0 gravedad · 1 K0 · 2 K0 + paso nulo; K0 por material (NaN = Jaky / ν/(1−ν) en el rígido)
EMSCRIPTEN_KEEPALIVE void geofem_set_inicial(int h, int modo, const double* K0, int n) { GeoFem* g = handles[h]; g->inicial = modo; g->K0v.assign(K0, K0 + n); }
// u del peso propio de la fase inicial por gravedad (1 si lo hay) y desequilibrio del estado K0 (máx, Σ, paso nulo)
EMSCRIPTEN_KEEPALIVE int geofem_uini(int h, double* out) { GeoFem* g = handles[h]; if (!g->hayUIni) return 0; std::memcpy(out, g->uIni.data(), sizeof(double) * g->ndof); return 1; }
EMSCRIPTEN_KEEPALIVE void geofem_deseq(int h, double* out) { GeoFem* g = handles[h]; out[0] = g->deseqMax; out[1] = g->deseqSuma; out[2] = g->deseqNulo; }
// dinámico no lineal (MC de GEO5): ver GeoFem::dynamicNL
EMSCRIPTEN_KEEPALIVE int geofem_dynamic_nl(int h, const double* par, const double* edyn, const double* rho, const double* rayMat, const double* times, const double* acc, int nst,
                                             const double* sig0, const int* watchDof, int nwatch, double* outHist, double* outU, int* outIters, double* outEtaMin) {
  return handles[h]->dynamicNL(par, edyn, rho, rayMat, times, acc, nst, sig0, watchDof, nwatch, outHist, outU, outIters, outEtaMin) ? 1 : 0;
}

// ---- dinámico LINEAL: modos (subespacio) y Newmark/HHT por tandas (la interfaz muestra el avance y puede cancelar entre tandas) ----
/** primeros `nm` modos de K·φ = ω²·M·φ (= GeoFem.modes): outF[nm], outMef[nm] (masa efectiva en x), out[0] = masa total; devuelve iteraciones */
EMSCRIPTEN_KEEPALIVE int geofem_modes(int h, int nm, double gg, double tol, int maxit, double* outF, double* outMef, double* out) {
  GeoFem* g = handles[h]; DynLin D; D.g = g; D.massMatrix(gg);
  int n = g->nfree, p = std::min(nm, n), q = std::min(n, std::max(2 * p, p + 8));
  vector<vector<double>> X; X.push_back(D.m1x); X.push_back(D.m1y);
  double seed = 12345; auto rnd = [&]() { seed = std::fmod(seed * 1103515245.0 + 12345.0, 2147483648.0); return seed / 2147483648.0 - 0.5; };
  while ((int)X.size() < q) { vector<double> x(n); for (int k = 0; k < n; k++) x[k] = rnd(); X.push_back(x); }
  vector<double> lam(q, 0.0); int it;
  vector<vector<double>> Y(q, vector<double>(n)), Z(q, vector<double>(n)), MZ(q, vector<double>(n));
  vector<double> Kq((size_t)q * q), Mq((size_t)q * q), ev, Q;
  Csr Mc; Mc.from(D.M); Sky Ks; Ks.from(g->Kel);
  for (it = 1; it <= maxit; it++) {
    for (int j = 0; j < q; j++) { Mc.mul(X[j].data(), Y[j].data()); Ks.solve(Y[j].data(), Z[j].data()); }
    for (int j = 0; j < q; j++) Mc.mul(Z[j].data(), MZ[j].data());
    for (int i = 0; i < q; i++) for (int j = 0; j < q; j++) { Kq[i * q + j] = vdotn(Z[i], Y[j]); Mq[i * q + j] = vdotn(Z[i], MZ[j]); }
    for (int i = 0; i < q; i++) for (int j = 0; j < i; j++) { double a = (Kq[i * q + j] + Kq[j * q + i]) / 2; Kq[i * q + j] = Kq[j * q + i] = a; }
    genEigSym(Kq, Mq, q, ev, Q);
    for (int j = 0; j < q; j++) { vector<double> x(n, 0.0); for (int i = 0; i < q; i++) { double c = Q[i * q + j]; for (int k = 0; k < n; k++) x[k] += c * Z[i][k]; } X[j] = x; }
    double err = 0; for (int j = 0; j < p; j++) err = std::max(err, std::fabs(ev[j] - lam[j]) / std::fabs(ev[j]));
    lam = ev;
    if (err < tol) break;
  }
  vector<double> t(n);
  for (int j = 0; j < p; j++) {
    bandMul(D.M, X[j].data(), t.data()); double gm = vdotn(X[j], t), sc = 1 / std::sqrt(gm);
    for (int k = 0; k < n; k++) X[j][k] *= sc;
    outF[j] = std::sqrt(lam[j]) / (2 * M_PI); double dm = vdotn(X[j], D.m1x); outMef[j] = dm * dm;
  }
  out[0] = D.massTotal;
  LOG(fmt("MODOS (WASM, subespacio, %d vectores, %d iteraciones): f1=%.6f Hz | masa total %.6f t", q, it, outF[0], D.massTotal));
  return it;
}
/** par = [α, Δt, a_Rayleigh, b_Rayleigh, g, b del empuje (u + b·v), signo del empuje, cada (instantes guardados), dir y]; ag[nst+1] */
EMSCRIPTEN_KEEPALIVE int geofem_dyn_init(int h, const double* par, const double* ag, int nst, const int* watch, int nw, const int* empE, int ne_, const int* empN, int nn_) {
  DynLin* D = new DynLin(); D->g = handles[h]; D->watch.assign(watch, watch + nw); D->empE.assign(empE, empE + ne_); D->empN.assign(empN, empN + nn_);
  if (!D->init(par, ag, nst)) { delete D; return -1; }
  dyns.push_back(D); return (int)dyns.size() - 1;
}
EMSCRIPTEN_KEEPALIVE int geofem_dyn_steps(int d, int k) { return dyns[d]->steps(k); }
EMSCRIPTEN_KEEPALIVE double* geofem_dyn_hist(int d) { return dyns[d]->hist.data(); }
EMSCRIPTEN_KEEPALIVE double* geofem_dyn_ed(int d) { return dyns[d]->Ed.data(); }
EMSCRIPTEN_KEEPALIVE float* geofem_dyn_env(int d) { return dyns[d]->env.data(); }
EMSCRIPTEN_KEEPALIVE float* geofem_dyn_snaps(int d) { return dyns[d]->snaps.data(); }
EMSCRIPTEN_KEEPALIVE double* geofem_dyn_snapt(int d) { return dyns[d]->snapT.data(); }
EMSCRIPTEN_KEEPALIVE int geofem_dyn_nsnap(int d) { return (int)dyns[d]->snapT.size(); }
EMSCRIPTEN_KEEPALIVE double geofem_dyn_peso(int d) { return dyns[d]->peso; }
EMSCRIPTEN_KEEPALIVE void geofem_dyn_free(int d) { delete dyns[d]; dyns[d] = nullptr; }
EMSCRIPTEN_KEEPALIVE void geofem_destroy(int h) { delete handles[h]; handles[h] = nullptr; }
EMSCRIPTEN_KEEPALIVE double* geofem_alloc(int n) { return (double*)malloc(sizeof(double) * n); }
EMSCRIPTEN_KEEPALIVE int* geofem_alloc_i(int n) { return (int*)malloc(sizeof(int) * n); }
EMSCRIPTEN_KEEPALIVE void geofem_free(void* p) { free(p); }
}
