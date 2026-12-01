#!/usr/bin/env bash
# WASM del solver (emcc via cmd, como hekatan-struct/hekatan-fem/build_wasm.sh)
set -e
cd "$(dirname "$0")"
EMCC="${EMCC:-$USERPROFILE\emsdk\upstream\emscripten\emcc.bat}"   # EMCC=ruta\a\emcc.bat para otro usuario
cmd //c "$EMCC src/geofem/cpp/geofem.cpp -o src/geofem/built/geofem.js -O3 -s ALLOW_MEMORY_GROWTH -s STACK_SIZE=2097152 -s MODULARIZE -s EXPORT_ES6 -s ENVIRONMENT=web,worker,node -s EXPORTED_FUNCTIONS=_malloc,_free,_geofem_create,_geofem_set_mat,_geofem_set_rigid,_geofem_set_model,_geofem_set_srm,_geofem_set_apex,_geofem_band,_geofem_nfree,_geofem_gravity,_geofem_nsteps,_geofem_ngp,_geofem_state1,_geofem_statefs,_geofem_run_stage,_geofem_run_staged,_geofem_run_staged2,_geofem_set_inicial,_geofem_uini,_geofem_deseq,_geofem_modes,_geofem_dyn_init,_geofem_dyn_steps,_geofem_dyn_hist,_geofem_dyn_ed,_geofem_dyn_env,_geofem_dyn_snaps,_geofem_dyn_snapt,_geofem_dyn_nsnap,_geofem_dyn_peso,_geofem_dyn_free,_geofem_dynamic_nl,_geofem_alcanzada,_geofem_destroy,_geofem_alloc,_geofem_alloc_i,_geofem_free -s EXPORTED_RUNTIME_METHODS=HEAPF64,HEAPF32,HEAP32,UTF8ToString"
ls -la src/geofem/built/
