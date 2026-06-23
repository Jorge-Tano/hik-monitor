// src/app/api/door/route.js
//
// POST /api/door
// body: { ip: "172.31.0.130", cmd: "open" | "close" | "stay" }
//
// Controla la puerta del biometrico via Digest Auth.
// El estado de "abierta/cerrada" NO se consulta aqui -- ese dato viene
// del sensor magnetico de la zona "Puerta principal" en /api/alarm/stream.

import { sendDoorCommand } from "@/lib/door";

// Dispositivos conocidos (igual que el diccionario DEVICES del bridge Python)
const DEVICES = {
  "172.31.0.130": { user: "admin", password: "Tattered3483", name: "Biométrico 1" },
};

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const { ip = "172.31.0.130", cmd = "open" } = body;

  if (!["open", "close", "stay"].includes(cmd)) {
    return Response.json({ ok: false, error: "cmd inválido" }, { status: 400 });
  }

  const device = DEVICES[ip];
  if (!device) {
    return Response.json({ ok: false, error: `Dispositivo ${ip} no configurado` }, { status: 404 });
  }

  try {
    const ok = await sendDoorCommand(ip, device.user, device.password, cmd);
    return Response.json({ ok });
  } catch (err) {
    console.error("❌ /api/door:", err);
    return Response.json({ ok: false, error: String(err) }, { status: 500 });
  }
}