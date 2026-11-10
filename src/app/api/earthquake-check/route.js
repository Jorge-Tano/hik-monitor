// src/app/api/earthquake-check/route.js
//
// GET /api/earthquake-check
//
// Se debe llamar periodicamente (cron externo, Vercel Cron, o un
// setInterval en un proceso backend). Revisa si hubo un sismo relevante y,
// si es asi:
//   1) Deja la puerta en modo "alwaysOpen" (remain-open) usando el MISMO modulo
//      real que usa /api/door (lib/door.js -> sendDoorCommand).
//   2) Publica un evento en el alarmEventBus que YA existe (lib/alarm.js).
//      El dashboard YA esta suscrito a ese bus via /api/alarm/stream, asi
//      que el boton de panico se "enciende" solo en pantalla, sin que
//      nadie lo presione.

import { checkRecentEarthquake, getEventKey } from "@/lib/earthquake";
import { sendDoorCommand } from "@/lib/door";
import { alarmEventBus } from "@/lib/alarm";

// Mismas variables de entorno que ya usa /api/door/route.js
const DEVICE_IP = process.env.DEVICE_IP;
const DEVICE_USER = process.env.DEVICE_USER;
const DEVICE_PASSWORD = process.env.DEVICE_PASSWORD;

// Evita reaccionar al mismo sismo mas de una vez.
// En produccion esto deberia vivir en la DB (lib/db.js), no en memoria,
// para sobrevivir reinicios del servidor -- por ahora usamos globalThis
// para sobrevivir al hot-reload de Next.js en desarrollo.
const g = globalThis;
function getState() {
  if (!g.__earthquakeCheckState__) {
    g.__earthquakeCheckState__ = { lastHandledEventKey: null };
  }
  return g.__earthquakeCheckState__;
}

export async function GET() {
  try {
    const evento = await checkRecentEarthquake();

    if (!evento) {
      return Response.json({ triggered: false });
    }

    const state = getState();
    const eventKey = getEventKey(evento);
    if (eventKey === state.lastHandledEventKey) {
      return Response.json({ triggered: false, reason: "ya procesado", evento });
    }
    state.lastHandledEventKey = eventKey;

    // 1) Dejar la puerta abierta (mismo mecanismo que /api/door)
    // "alwaysOpen" es el comando real del ISAPI de Hikvision para dejar la
    // puerta desbloqueada/libre -- "stay" no existe y el dispositivo lo
    // rechaza con subStatusCode: badParameters.
    let doorOk = false;
    try {
      doorOk = await sendDoorCommand(DEVICE_IP, DEVICE_USER, DEVICE_PASSWORD, "alwaysOpen");
    } catch (err) {
      console.error("❌ earthquake-check: fallo al abrir la puerta:", err);
    }

    // 2) Publicar el evento -- el dashboard ya escucha esto via /api/alarm/stream
    alarmEventBus.publish({
      type: "panic_triggered",
      reason: "sismo",
      doorOk,
      magnitud: evento.magnitud,
      fuente: evento.source,
      fecha: evento.fecha,
      lat: evento.lat,
      lon: evento.lon,
      time: new Date().toISOString(),
    });

    console.log(
      `🌎 Sismo detectado (M${evento.magnitud}, ${evento.source}) -> puerta ${doorOk ? "OK" : "FALLO"}`
    );

    return Response.json({ triggered: true, doorOk, evento });
  } catch (err) {
    console.error("❌ /api/earthquake-check:", err);
    return Response.json({ triggered: false, error: String(err) }, { status: 500 });
  }
}