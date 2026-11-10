// src/app/api/access/sync/route.js
//
// POST /api/access/sync
//
// Trae los eventos de HOY directamente del historial del biometrico
// (AcsEvent via ISAPI) y guarda en la BD los que falten. Respaldo para
// cuando el push HTTP del dispositivo no llega (solo manda heartbeat).
// No transmite por SSE -- el cliente recarga tras sincronizar para traer
// el historial actualizado via el "today_events" inicial.

import { fetchTodayAcsEvents } from "@/lib/access";
import { saveAccessEvent } from "@/lib/db";

export async function POST() {
  const ip = process.env.DEVICE_IP;

  try {
    const events = await fetchTodayAcsEvents(ip);
    let inserted = 0;

    for (const event of events) {
      const id = await saveAccessEvent(event);
      if (id) inserted++;
    }

    return Response.json({ ok: true, found: events.length, inserted });
  } catch (err) {
    console.error("❌ /api/access/sync:", err);
    return Response.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
