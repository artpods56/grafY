import maplibregl from "maplibre-gl";

// The CSP build of MapLibre loads its worker from this file. Import this module
// before the first `new maplibregl.Map(...)`.
maplibregl.workerUrl = "/maplibre-gl-csp-worker.js";
