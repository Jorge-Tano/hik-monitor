// src/app/api/access/route.js
//
// Ruta unica para todo lo relacionado a eventos de acceso del biometrico:
//
//   POST /api/access                         -> receptor: el biometrico llama
//                                                aqui cada vez que alguien accede
//   GET  /api/access                         -> stream SSE: el navegador escucha
//                                                eventos de acceso en tiempo real
//   GET  /api/access?photo=1&ip=..&url=..    -> proxy de foto: descarga la imagen
//                                                del dispositivo (requiere Digest Auth)

import { extractJsonFromMultipart, parseAccessEvent, accessEventBus, fetchDevicePhoto, fetchPictureUrlBySerial, readLocalPhoto } from "@/lib/access";
import { saveAccessEvent, fetchTodayEvents, initDb, updateEventPicture } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OK_RESPONSE = { statusCode: 200, statusString: "OK", subStatusCode: "ok" };

// Asegura que la tabla exista, una sola vez por proceso
let dbInitialized = false;
async function ensureDbInit() {
  if (dbInitialized) return;
  dbInitialized = true;
  await initDb();
}

// ============================================================
// POST — Receptor: el biometrico manda aqui sus eventos
// ============================================================
export async function POST(request) {
  const arrayBuffer = await request.arrayBuffer();
  const rawBuffer = Buffer.from(arrayBuffer);

  const { json: data, jpegBuffer } = extractJsonFromMultipart(rawBuffer);
  if (data) {
    const event = parseAccessEvent(data, jpegBuffer);
    if (event) {
      console.log(`✅ ACCESO | ${event.name} | ${event.status}${event.picture ? "" : " (sin foto)"}`);
      const { serialNo, ...eventToPublish } = event;
      accessEventBus.publish(eventToPublish);
      saveAccessEvent(eventToPublish); // fire-and-forget, no bloquea la respuesta al dispositivo

      // Si llego sin foto NI por URL ni embebida, intentar buscarla en el
      // historial del dispositivo tras un breve delay, igual que el bridge Python.
      if (!event.picture && event.deviceIp && serialNo) {
        setTimeout(async () => {
          const foundUrl = await fetchPictureUrlBySerial(event.deviceIp, serialNo);
          if (foundUrl) {
            const proxyUrl = `/api/access?photo=1&ip=${event.deviceIp}&url=${encodeURIComponent(foundUrl)}`;
            accessEventBus.publish({
              type: "photo_update",
              id: event.id,
              pictureURL: foundUrl,
              picture: proxyUrl,
            });
            updateEventPicture(event.name, event.time, foundUrl);
          }
        }, 3000);
      }
    }
    // Si event es null (puerta/boton/otro tipo no listado), se ignora sin error.
  }

  return Response.json(OK_RESPONSE);
}

// ============================================================
// GET — Dos casos segun query params: foto (proxy) o stream (SSE)
// ============================================================
export async function GET(request) {
  await ensureDbInit();
  const { searchParams } = new URL(request.url);

  // --- Caso 1a: foto guardada localmente (vino embebida en el POST) ---
  if (searchParams.get("localphoto")) {
    const filename = searchParams.get("localphoto");
    try {
      const buffer = readLocalPhoto(filename);
      if (!buffer) return new Response("Foto no encontrada", { status: 404 });

      return new Response(buffer, {
        headers: { "Content-Type": "image/jpeg", "Cache-Control": "max-age=86400" },
      });
    } catch (err) {
      console.error("❌ /api/access?localphoto:", err);
      return new Response(String(err), { status: 500 });
    }
  }

  // --- Caso 1b: proxy de foto remota (requiere Digest Auth) -----------------
  if (searchParams.get("photo")) {
    const ip = searchParams.get("ip");
    const picUrl = searchParams.get("url");
    if (!ip || !picUrl) {
      return new Response("Faltan parametros ip/url", { status: 400 });
    }

    try {
      const result = await fetchDevicePhoto(ip, picUrl);
      if (!result) return new Response("No se pudo obtener la foto", { status: 404 });

      return new Response(result.buffer, {
        headers: { "Content-Type": result.contentType, "Cache-Control": "max-age=3600" },
      });
    } catch (err) {
      console.error("❌ /api/access?photo:", err);
      return new Response(String(err), { status: 500 });
    }
  }

  // --- Caso 2: stream SSE de eventos de acceso ------------------
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "connected" })}\n\n`));

      // Manda el historial de hoy primero, para que la pagina no arranque vacia
      try {
        const todayEvents = await fetchTodayEvents(100);
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ type: "today_events", events: todayEvents })}\n\n`)
        );
      } catch (err) {
        console.error("❌ Error cargando historial:", err.message);
      }

      const unsubscribe = accessEventBus.subscribe((event) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch (_) { /* cliente ya desconectado */ }
      });

      const keepAlive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: keep-alive\n\n`));
        } catch (_) {
          clearInterval(keepAlive);
        }
      }, 20000);

      controller._cleanup = () => {
        unsubscribe();
        clearInterval(keepAlive);
      };
    },
    cancel() {
      if (this._cleanup) this._cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}