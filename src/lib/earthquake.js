// lib/earthquake.js
//
// Consulta sismos recientes desde el Servicio Geológico Colombiano (SGC)
// y, opcionalmente, desde USGS como respaldo/cross-check.
//
// IMPORTANTE: valida tú mismo la latencia real del endpoint del SGC antes
// de confiar en él para automatizar la apertura de puertas. El catálogo
// se describe como "revisado manualmente por analistas", lo cual puede
// implicar cierto rezago frente a un sismo que se acaba de sentir.

// Carpeta/servicio confirmados en srvags.sgc.gov.co: "catalogo_sismos/catalogo_de_sismos_2".
// El layer se llama internamente "CATS.f25_capa_sols_pref" (Capa de Soluciones
// Preferidas), que es el feed casi-en-vivo/preliminar (a diferencia del catálogo
// histórico revisado manualmente). Campos verificados contra
// .../FeatureServer/0?f=json: ESP_FECHA, ESP_FECHA_LONG, ESP_MAGNITUD,
// ESP_LATITUD, ESP_LONGITUD, ESP_PROFUNDIDAD, ESP_ID_EVENTO_TXT (coinciden con
// los que ya usa fetchSGCRecent, así que ese mapeo no necesita cambios).
const SGC_FEATURE_SERVER =
  "https://srvags.sgc.gov.co/arcgis/rest/services/catalogo_sismos/catalogo_de_sismos_2/FeatureServer/0/query";

const USGS_FEED =
  "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/significant/hour.geojson";

// Bounding box aproximado de Colombia (ajusta si tu ubicación es más específica)
const COLOMBIA_BBOX = {
  minLat: -4.3,
  maxLat: 13.5,
  minLon: -82.0,
  maxLon: -66.8,
};

// Umbral de magnitud a partir del cual se considera "sismo sentido/relevante".
// Ajusta según la sismicidad de tu zona y qué tan sensible quieres el sistema.
const MAGNITUDE_THRESHOLD = 4.0;

// Radio en km desde tu ubicación (opcional, más preciso que solo el bbox de Colombia)
const MY_LOCATION = {
  lat: 6.2442, // <-- reemplaza con tu latitud real
  lon: -75.5812, // <-- reemplaza con tu longitud real
};
const MAX_DISTANCE_KM = 150;

/**
 * Distancia aproximada entre dos puntos (fórmula de Haversine)
 */
function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Consulta los sismos más recientes del catálogo del SGC.
 * IMPORTANTE: primero verifica los nombres reales de campos con:
 *   GET {SGC_FEATURE_SERVER}?f=json  (sin el "/query")
 * Los nombres usados abajo (FECHA, MAGNITUD, LATITUD, LONGITUD, PROFUNDIDAD)
 * son un supuesto razonable pero DEBES confirmarlos.
 */
async function fetchSGCRecent({ limit = 20 } = {}) {
  const params = new URLSearchParams({
    where: "1=1",
    outFields: "*",
    // ESP_FECHA_LONG es numérico (probablemente epoch ms o similar) -> más
    // confiable para ordenar que un campo de texto/fecha con formato incierto.
    orderByFields: "ESP_FECHA_LONG DESC",
    resultRecordCount: String(limit),
    outSR: "4326", // la capa nativa está en MAGNA-SIRGAS (4686); pedimos WGS84 para que sea comparable con MY_LOCATION
    f: "json",
  });

  const res = await fetch(`${SGC_FEATURE_SERVER}?${params.toString()}`);
  if (!res.ok) {
    throw new Error(`SGC FeatureServer respondió ${res.status}`);
  }
  const data = await res.json();

  if (!data.features) return [];

  return data.features.map((f) => {
    const attrs = f.attributes || {};
    return {
      source: "SGC",
      idEvento: attrs.ESP_ID_EVENTO_TXT ?? null,
      // ESP_FECHA es esriFieldTypeDate -> típicamente epoch ms en UTC
      fecha: attrs.ESP_FECHA ?? attrs.ESP_FECHA_LONG ?? attrs.ESP_FECHA_TXT ?? null,
      magnitud: attrs.ESP_MAGNITUD ?? null,
      fuenteMagnitud: attrs.ESP_FUENTE_MAGNITUD ?? null,
      lat: attrs.ESP_LATITUD ?? null,
      lon: attrs.ESP_LONGITUD ?? null,
      profundidad: attrs.ESP_PROFUNDIDAD ?? null,
      fuenteLocalizacion: attrs.ESP_FUENTE_LOCALIZACION ?? null,
      municipioCodigo: attrs.MUN_CODIGO ?? null,
      departamentoCodigo: attrs.DEPT_CODIGO ?? null,
      raw: attrs,
    };
  });
}

/**
 * Consulta el feed público de USGS como respaldo / cross-check.
 */
async function fetchUSGSRecent() {
  const res = await fetch(USGS_FEED);
  if (!res.ok) {
    throw new Error(`USGS feed respondió ${res.status}`);
  }
  const data = await res.json();

  return (data.features || [])
    .filter((f) => {
      const [lon, lat] = f.geometry.coordinates;
      return (
        lat >= COLOMBIA_BBOX.minLat &&
        lat <= COLOMBIA_BBOX.maxLat &&
        lon >= COLOMBIA_BBOX.minLon &&
        lon <= COLOMBIA_BBOX.maxLon
      );
    })
    .map((f) => ({
      source: "USGS",
      fecha: new Date(f.properties.time).toISOString(),
      magnitud: f.properties.mag,
      lat: f.geometry.coordinates[1],
      lon: f.geometry.coordinates[0],
      profundidad: f.geometry.coordinates[2],
      raw: f.properties,
    }));
}

/**
 * Revisa si hay un sismo reciente y relevante (magnitud + distancia).
 * Devuelve el evento más fuerte que cumpla el umbral, o null si no hay nada.
 */
export async function checkRecentEarthquake() {
  const [sgcEvents, usgsEvents] = await Promise.allSettled([
    fetchSGCRecent(),
    fetchUSGSRecent(),
  ]);

  const events = [
    ...(sgcEvents.status === "fulfilled" ? sgcEvents.value : []),
    ...(usgsEvents.status === "fulfilled" ? usgsEvents.value : []),
  ];

  const relevantes = events.filter((e) => {
    if (e.magnitud == null || e.lat == null || e.lon == null) return false;
    if (e.magnitud < MAGNITUDE_THRESHOLD) return false;
    const dist = distanceKm(MY_LOCATION.lat, MY_LOCATION.lon, e.lat, e.lon);
    return dist <= MAX_DISTANCE_KM;
  });

  if (relevantes.length === 0) return null;

  // Devuelve el de mayor magnitud
  relevantes.sort((a, b) => b.magnitud - a.magnitud);
  return relevantes[0];
}

/**
 * Clave única y estable para deduplicar eventos ya procesados.
 * Prefiere el ID real del evento (ESP_ID_EVENTO_TXT) sobre fecha+magnitud,
 * que puede repetirse si el mismo evento se actualiza con una nueva "solución".
 */
export function getEventKey(evento) {
  if (evento.source === "SGC" && evento.idEvento != null) {
    return `SGC-${evento.idEvento}`;
  }
  return `${evento.source}-${evento.fecha}-${evento.magnitud}`;
}