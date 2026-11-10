// src/app/api/door/route.js
//
// POST /api/door
// body: { ip: "172.31.0.130", cmd: "open" | "close" | "alwaysOpen" }
//
// Controla la puerta del biometrico via Digest Auth.
// El estado de "abierta/cerrada" NO se consulta aqui -- ese dato viene
// del sensor magnetico de la zona "Puerta principal" en /api/alarm/stream.

import { sendDoorCommand } from "@/lib/door";
import { DEVICES } from "@/lib/access";

// Comandos validos del ISAPI de Hikvision para RemoteControl/door:
//   open        -> abre y vuelve a cerrar (pulso normal)
//   close       -> cierra
//   alwaysOpen  -> queda desbloqueada/libre (esto es lo que antes llamabamos "stay")
//   alwaysClose -> queda bloqueada permanentemente
//   resume      -> vuelve al modo programado, cancelando alwaysOpen/alwaysClose
// "stay" NO es un comando valido -- el dispositivo lo rechaza con
// subStatusCode: badParameters, errorMsg: cmd.
export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const { ip = process.env.DEVICE_IP, cmd = "open" } = body;

  if (!["open", "close", "alwaysOpen", "alwaysClose", "resume"].includes(cmd)) {
    return Response.json({ ok: false, error: "cmd inválido" }, { status: 400 });
  }

  const device = DEVICES[ip];
  if (!device) {
    return Response.json({ ok: false, error: `Dispositivo ${ip} no configurado` }, { status: 404 });
  }

  try {
    const ok = await sendDoorCommand(ip, device.user, device.password, cmd);
    // Antes esto siempre devolvía 200 aunque ok:false, así que
    // fetch(...).ok en el frontend daba un falso positivo.
    return Response.json({ ok }, { status: ok ? 200 : 502 });
  } catch (err) {
    console.error("❌ /api/door:", err);
    return Response.json({ ok: false, error: String(err) }, { status: 500 });
  }
}