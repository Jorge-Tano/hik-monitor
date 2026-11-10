// src/lib/door.js
//
// Control de puerta del biometrico Hikvision via ISAPI con Digest Auth (RFC 7616).
// Equivalente a send_door_command() del bridge Python (que usaba HTTPDigestAuth de requests).
//
// fetch() de Node no soporta Digest Auth nativamente, asi que lo implementamos
// a mano: 1) pedimos sin auth, 2) leemos el challenge del header WWW-Authenticate,
// 3) calculamos la respuesta MD5 y reintentamos con el header Authorization correcto.

import crypto from "crypto";

function md5Hex(str) {
  return crypto.createHash("md5").update(str, "utf8").digest("hex");
}

// Parsea el header "WWW-Authenticate: Digest realm="...", nonce="...", qop="auth", ..."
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

  let header =
    `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", ` +
    `response="${response}"`;
  if (qop) header += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  if (opaque) header += `, opaque="${opaque}"`;
  if (algorithm) header += `, algorithm=${algorithm}`;

  return header;
}

// Hace una peticion con Digest Auth completo: primer intento sin auth,
// lee el challenge, reintenta con el header Authorization calculado.
async function digestFetch(url, { method = "GET", username, password, body, headers = {} } = {}) {
  const urlObj = new URL(url);
  const uri = urlObj.pathname + urlObj.search;

  // Primer intento: sin autenticacion, solo para obtener el challenge
  const firstResp = await fetch(url, { method, body, headers });

  if (firstResp.status !== 401) {
    return firstResp; // el dispositivo no pidio auth (raro, pero lo dejamos pasar)
  }

  const wwwAuth = firstResp.headers.get("www-authenticate");
  if (!wwwAuth) {
    throw new Error("El dispositivo respondio 401 sin header WWW-Authenticate");
  }

  const challenge = parseDigestChallenge(wwwAuth);
  const authHeader = buildDigestHeader({ username, password, method, uri, challenge });

  return fetch(url, {
    method,
    body,
    headers: { ...headers, Authorization: authHeader },
  });
}

// ============================================================
// API publica del modulo
// ============================================================

/**
 * Envia un comando a la puerta del biometrico.
 * @param {string} ip - IP del dispositivo biometrico
 * @param {string} user - usuario admin del dispositivo
 * @param {string} password - contrasena del dispositivo
 * @param {string} cmd - "open" | "close" | "alwaysOpen" | "alwaysClose" | "resume"
 * @returns {Promise<boolean>} true si el comando se ejecuto correctamente
 */
export async function sendDoorCommand(ip, user, password, cmd) {
  const url = `http://${ip}/ISAPI/AccessControl/RemoteControl/door/1`;
  const body = `<RemoteControlDoor><cmd>${cmd}</cmd></RemoteControlDoor>`;

  const resp = await digestFetch(url, {
    method: "PUT",
    username: user,
    password,
    body,
    headers: { "Content-Type": "application/xml" },
  });

  const text = await resp.text();
  const ok = text.includes("<statusCode>1</statusCode>");
  console.log(`${ok ? "✅" : "❌"} Puerta ${ip} → ${cmd} (HTTP ${resp.status})`);
  if (!ok) {
    // Sin esto no hay forma de saber si fue auth (401/403), un statusCode
    // de error distinto de 1, o el dispositivo devolviendo otra cosa.
    console.log(`   ↳ respuesta cruda del dispositivo: ${text.slice(0, 500)}`);
  }
  return ok;
}