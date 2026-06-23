// src/app/api/alarm/stream/route.js
//
// Server-Sent Events: mantiene la conexion abierta y envia cada evento
// de la alarma (zona disparada, armado cambiado, sirena sonando) en
// cuanto el worker de polling lo detecta. Reemplaza al WebSocket de Python
// para este caso de uso (solo servidor -> cliente).

import { alarmEventBus, startAlarmMonitor } from "@/lib/alarm";

// Forzamos runtime de Node (no edge) porque usamos setInterval/streams largos
export const runtime = "nodejs";
// Next.js no debe cachear ni intentar pre-renderizar esta ruta
export const dynamic = "force-dynamic";

export async function GET() {
  // Asegura que el worker de polling este corriendo (idempotente)
  startAlarmMonitor();

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      // Mensaje inicial para confirmar la conexion
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "connected" })}\n\n`));

      // Suscribirse al bus: cada evento publicado se manda al cliente
      const unsubscribe = alarmEventBus.subscribe((event) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch (err) {
          // El controller puede estar cerrado si el cliente ya se desconecto
        }
      });

      // Keep-alive: algunos proxies/navegadores cierran conexiones inactivas.
      // Mandamos un comentario SSE (ignorado por EventSource) cada 20s.
      const keepAlive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: keep-alive\n\n`));
        } catch (err) {
          clearInterval(keepAlive);
        }
      }, 20000);

      // Guardamos las funciones de limpieza para el cancel()
      controller._cleanup = () => {
        unsubscribe();
        clearInterval(keepAlive);
      };
    },
    cancel() {
      // Se llama cuando el cliente cierra la conexion (cierra la pestaña, etc.)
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