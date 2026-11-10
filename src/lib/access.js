// src/lib/access.js
//
// Todo lo relacionado a eventos de ACCESO del biometrico (quien entra, con foto):
//   1. Event bus en memoria       -> distribuye eventos a las conexiones SSE
//   2. Parseo del POST multipart  -> separa el JSON del JPEG embebido
//   3. Filtro de eventos          -> SOLO accesos (granted/denied), descarta puerta/boton
//   4. Proxy de fotos             -> descarga la imagen del dispositivo (requiere Digest Auth)
//
// Equivalente a las partes de hikvision_bridge.py: parse_event(), handle_receiver(),
// MINOR_MAP (filtrado), y handle_photo_proxy() -- pero SIN guardar door_status
// (eso ya lo cubre la zona de la alarma) y SIN los eventos minor 21/22/23/24.

import crypto from "crypto";

// ============================================================
// Dispositivos conocidos (mismo diccionario que el bridge Python)
// ============================================================
export const DEVICES = {
  [process.env.DEVICE_IP]: {
    user: process.env.DEVICE_USER,
    password: process.env.DEVICE_PASSWORD,
    name: process.env.DEVICE_NAME,
  },
};

// ============================================================
// Mapa de eventos — SOLO incluye los que queremos mostrar (acceso).
// Los de puerta (21,22) y boton (23,24) se omiten a proposito:
// ese estado ya lo cubre la zona de la alarma.
// ============================================================
const MINOR_MAP = {
  1: { desc: "Autenticado por tarjeta", status: "granted" },
  75: { desc: "Autenticado por cara", status: "granted" },
  76: { desc: "Acceso por cara", status: "granted" },
  104: { desc: "Acceso por cara/tarjeta", status: "granted" },
  8: { desc: "Acceso denegado", status: "denied" },
};

// ============================================================
// 1. EVENT BUS — distribuye eventos de acceso a las conexiones SSE
// ============================================================
const g = globalThis;

class AccessEventBus {
  constructor() {
    this.listeners = new Set();
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  publish(event) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        console.error("❌ accessEventBus listener error:", err);
      }
    }
  }
}

export const accessEventBus = g.__accessEventBus__ ?? (g.__accessEventBus__ = new AccessEventBus());

// ============================================================
// 2. PARSEO DEL BODY MULTIPART (JSON + JPEG embebido)
// ============================================================
// El biometrico manda un POST cuyo body mezcla texto JSON con bytes crudos
// de una imagen JPEG pegada al final. Buscamos los bytes magicos de inicio
// de JPEG (0xFF 0xD8 0xFF) para separar el JSON del JPEG embebido.
//
// Devuelve { json, jpegBuffer } -- jpegBuffer es null si no habia imagen.
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

export function extractJsonFromMultipart(rawBuffer) {
  const bodyText = rawBuffer.toString("utf8", 0, Math.min(rawBuffer.length, 50000));

  let start = bodyText.indexOf('{"ipAddress"');
  if (start === -1) start = bodyText.indexOf('{\n\t"ipAddress"');
  if (start === -1) start = bodyText.indexOf('{\r\n\t"ipAddress"');
  if (start === -1) return { json: null, jpegBuffer: null };

  const jpegIndex = rawBuffer.indexOf(JPEG_MAGIC);
  let searchEnd;
  let jpegBuffer = null;

  if (jpegIndex !== -1) {
    searchEnd = rawBuffer.toString("utf8", 0, jpegIndex);
    // El JPEG va desde jpegIndex hasta el final del buffer (o hasta un
    // boundary multipart si lo hubiera; por simplicidad tomamos todo
    // el resto, que es lo que el dispositivo envia para un solo evento).
    jpegBuffer = rawBuffer.subarray(jpegIndex);
  } else {
    searchEnd = bodyText;
  }

  const end = searchEnd.lastIndexOf("}");
  if (end === -1 || end < start) return { json: null, jpegBuffer: null };

  const chunk = searchEnd.slice(start, end + 1);
  try {
    return { json: JSON.parse(chunk), jpegBuffer };
  } catch (err) {
    console.warn("⚠️ JSON invalido en receiver:", chunk.slice(0, 200));
    return { json: null, jpegBuffer: null };
  }
}

// ============================================================
// 3. CONSTRUCCION DEL EVENTO NORMALIZADO (con filtro)
// ============================================================
// Devuelve null si el evento no es de tipo "acceso" (es decir, si es
// puerta abierta/cerrada, boton, u otro tipo que no queremos mostrar).
export function parseAccessEvent(data, jpegBuffer = null) {
  const eventType = data.eventType || "";
  if (!eventType || eventType === "heartBeat") return null;

  const ac = data.AccessControllerEvent || {};
  const major = ac.majorEventType || 0;
  const minor = ac.subEventType || 0;

  if (major !== 5) return null; // solo eventos de control de acceso

  const info = MINOR_MAP[minor];
  if (!info) return null; // filtra puerta (21,22), boton (23,24), y cualquier otro no listado

  const eventTime = data.dateTime || new Date().toISOString();
  const deviceIp = data.ipAddress || "";

  // Descartar eventos viejos (mismo chequeo que el bridge Python: >120s)
  try {
    const etStr = eventTime.replace(/([+-]\d{2}):(\d{2})$/, "$1$2");
    const et = new Date(etStr);
    if ((Date.now() - et.getTime()) / 1000 > 120) return null;
  } catch (_) { /* si no se puede parsear, lo dejamos pasar */ }

  const name = ac.name || ac.employeeName || ac.cardNo || "—";
  const picUrl = ac.pictureURL || "";
  const serialNo = ac.serialNo ?? null;
  const id = Date.now();

  let picture = null;
  let localPhotoFile = null;

  if (picUrl) {
    // Caso 1: el dispositivo dio una URL directa (requiere Digest Auth para bajarla)
    picture = `/api/access?photo=1&ip=${deviceIp}&url=${encodeURIComponent(picUrl)}`;
  } else if (jpegBuffer && jpegBuffer.length > 100) {
    // Caso 2: la foto vino embebida en el propio POST -> la guardamos localmente
    localPhotoFile = saveLocalPhoto(id, jpegBuffer);
    picture = `/api/access?localphoto=${localPhotoFile}`;
  }

  return {
    type: "access_event",
    id,
    name,
    door: String(ac.doorName || ac.doorNo || data.channelID || "1"),
    time: eventTime,
    status: info.status,
    description: info.desc,
    deviceIp,
    serialNo,
    pictureURL: picUrl || null,
    localPhotoFile,
    picture,
    faceRect: ac.FaceRect || null,
  };
}

// ============================================================
// 4. DIGEST AUTH (reutilizado para descargar fotos del dispositivo)
// ============================================================
function md5Hex(str) {
  return crypto.createHash("md5").update(str, "utf8").digest("hex");
}

function parseDigestChallenge(headerValue) {
  const params = {};
  const regex = /(\w+)=(?:"([^"]*)"|([^,\s]+))/g;
  let match;
  while ((match = regex.exec(headerValue)) !== null) {
    params[match[1]] = match[2] !== undefined ? match[2] : match[3];
  }
  return params;
}

function buildDigestHeader({ username, password, method, uri, challenge }) {
  const { realm, nonce, qop, opaque, algorithm } = challenge;
  const nc = "00000001";
  const cnonce = crypto.randomBytes(8).toString("hex");

  const ha1 = md5Hex(`${username}:${realm}:${password}`);
  const ha2 = md5Hex(`${method}:${uri}`);

  let response;
  if (qop) {
    response = md5Hex(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`);
  } else {
    response = md5Hex(`${ha1}:${nonce}:${ha2}`);
  }

  let header = `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}"`;
  if (qop) header += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  if (opaque) header += `, opaque="${opaque}"`;
  if (algorithm) header += `, algorithm=${algorithm}`;
  return header;
}

async function digestFetch(url, { method = "GET", username, password, headers = {}, body } = {}) {
  const urlObj = new URL(url);
  const uri = urlObj.pathname + urlObj.search;

  const firstResp = await fetch(url, { method, headers, body });
  if (firstResp.status !== 401) return firstResp;

  const wwwAuth = firstResp.headers.get("www-authenticate");
  if (!wwwAuth) throw new Error("Sin header WWW-Authenticate en respuesta 401");

  const challenge = parseDigestChallenge(wwwAuth);
  const authHeader = buildDigestHeader({ username, password, method, uri, challenge });

  return fetch(url, { method, headers: { ...headers, Authorization: authHeader }, body });
}

// ============================================================
// 6. ALMACENAMIENTO LOCAL DEL JPEG EMBEBIDO
// ============================================================
// Cuando el evento llega con la foto embebida en el propio POST (en vez de
// una pictureURL del dispositivo), la guardamos en disco para poder
// servirla despues sin depender de Digest Auth ni de que el dispositivo
// siga teniendo ese archivo disponible.
import fs from "fs";
import path from "path";

const PHOTOS_DIR = path.join(process.cwd(), ".access-photos");

function ensurePhotosDir() {
  if (!fs.existsSync(PHOTOS_DIR)) {
    fs.mkdirSync(PHOTOS_DIR, { recursive: true });
  }
}

/**
 * Guarda el JPEG embebido en disco y devuelve la URL local para servirlo.
 * @returns {string} ruta relativa, ej: "/api/access?localphoto=evt_12345.jpg"
 */
export function saveLocalPhoto(eventId, jpegBuffer) {
  ensurePhotosDir();
  const filename = `evt_${eventId}.jpg`;
  const filepath = path.join(PHOTOS_DIR, filename);
  fs.writeFileSync(filepath, jpegBuffer);
  return filename;
}

export function readLocalPhoto(filename) {
  // Evita path traversal: solo permite el patron exacto que generamos
  if (!/^evt_\d+\.jpg$/.test(filename)) return null;
  const filepath = path.join(PHOTOS_DIR, filename);
  if (!fs.existsSync(filepath)) return null;
  return fs.readFileSync(filepath);
}
export async function fetchDevicePhoto(ip, pictureUrl) {
  const device = DEVICES[ip];
  if (!device) return null;

  const resp = await digestFetch(pictureUrl, {
    method: "GET",
    username: device.user,
    password: device.password,
  });

  if (!resp.ok) return null;

  const arrayBuffer = await resp.arrayBuffer();
  return { buffer: Buffer.from(arrayBuffer), contentType: "image/jpeg" };
}

// ============================================================
// 5b. SINCRONIZACION: trae los eventos de HOY desde el historial del
// dispositivo (AcsEvent). Sirve de respaldo cuando el push HTTP del
// biometrico no llega (solo manda heartbeat, no los eventos reales).
// ============================================================
export async function fetchTodayAcsEvents(ip) {
  const device = DEVICES[ip];
  if (!device) return [];

  // Colombia no tiene horario de verano -> offset fijo -05:00, igual que
  // el que ya reporta el propio dispositivo en el campo "time".
  const dateStr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const startTime = `${dateStr}T00:00:00-05:00`;
  const endTime = `${dateStr}T23:59:59-05:00`;
  const searchID = `sync-${Date.now()}`;
  const url = `http://${ip}/ISAPI/AccessControl/AcsEvent?format=json`;

  const items = [];
  let position = 0;
  const MAX_PAGES = 30; // resguardo contra loop infinito

  for (let page = 0; page < MAX_PAGES; page++) {
    const body = JSON.stringify({
      AcsEventCond: {
        searchID,
        searchResultPosition: position,
        maxResults: 30,
        major: 5,
        minor: 0, // 0 = todos los subtipos (filtramos por MINOR_MAP despues)
        startTime,
        endTime,
      },
    });

    const resp = await digestFetch(url, {
      method: "POST",
      username: device.user,
      password: device.password,
      headers: { "Content-Type": "application/json" },
      body,
    });
    if (!resp.ok) break;

    const data = await resp.json();
    const pageItems = data?.AcsEvent?.InfoList || [];
    items.push(...pageItems);

    const numOfMatches = data?.AcsEvent?.numOfMatches ?? 0;
    if (data?.AcsEvent?.responseStatusStrg !== "MORE" || numOfMatches === 0) break;
    position += numOfMatches;
  }

  // Normaliza al mismo formato que parseAccessEvent(), descartando lo que
  // no sea acceso (puerta, boton) igual que el filtro del receptor push.
  return items
    .map((item) => {
      const info = MINOR_MAP[item.minor];
      if (!info) return null;

      const picUrl = item.pictureURL || null;
      return {
        type: "access_event",
        id: item.serialNo,
        serialNo: item.serialNo,
        name: item.name || item.cardNo || "—",
        door: String(item.doorNo || "1"),
        time: item.time,
        status: info.status,
        description: info.desc,
        deviceIp: ip,
        pictureURL: picUrl,
        localPhotoFile: null,
        picture: picUrl ? `/api/access?photo=1&ip=${ip}&url=${encodeURIComponent(picUrl)}` : null,
        faceRect: item.FaceRect || null,
      };
    })
    .filter(Boolean);
}

// ============================================================
// 5. BUSQUEDA DE FOTO POR SERIAL (cuando el evento llega sin pictureURL)
// ============================================================
// Equivalente a fetch_picture_url_by_serial() del bridge Python.
// Busca en los ultimos 60s del historial del dispositivo (filtrando por
// minor=75, cara reconocida) y devuelve la foto del evento mas reciente
// que si tenga pictureURL.
export async function fetchPictureUrlBySerial(ip, serialNo) {
  const device = DEVICES[ip];
  if (!device) return null;

  const now = new Date();
  const start = new Date(now.getTime() - 60000);
  const fmt = (d) => d.toISOString().slice(0, 19); // YYYY-MM-DDTHH:mm:ss (UTC, igual de simple que el original)

  const url = `http://${ip}/ISAPI/AccessControl/AcsEvent?format=json`;
  const body = JSON.stringify({
    AcsEventCond: {
      searchID: "pic",
      searchResultPosition: 0,
      maxResults: 10,
      major: 5,
      minor: 75,
      startTime: fmt(start),
      endTime: fmt(now),
    },
  });

  try {
    const resp = await digestFetch(url, {
      method: "POST",
      username: device.user,
      password: device.password,
      headers: { "Content-Type": "application/json" },
      body,
    });

    if (!resp.ok) return null;

    const data = await resp.json();
    const items = data?.AcsEvent?.InfoList || [];

    // Recorre del mas reciente al mas antiguo, toma el primero con foto
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i]?.pictureURL) {
        console.log(`[FOTO] Encontrada por tiempo para serial≈${serialNo}`);
        return items[i].pictureURL;
      }
    }
    console.warn(`[FOTO] serial=${serialNo} ❌ no encontrada`);
    return null;
  } catch (err) {
    console.warn("[FOTO] error en busqueda:", err.message);
    return null;
  }
}