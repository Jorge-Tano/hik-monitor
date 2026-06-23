// src/app/api/alarm/route.js
//
// Ruta unica para todo lo relacionado al panel de alarma:
//   GET  /api/alarm             -> estado de zonas y subsistemas
//   POST /api/alarm             -> ejecuta una accion sobre el panel
//        body: { action: "arm"|"disarm"|"clear", subSysId?: number, armType?: "away"|"stay" }

import { alarmPanel } from "../../../lib/alarm";

// ============================================================
// GET — Consultar estado actual del panel
// ============================================================
// Devuelve el listado de zonas (sensores) y de subsistemas (areas),
// igual que el dashboard web nativo del panel.
export async function GET() {
  try {
    const zones = await alarmPanel.getZonesStatus();
    const subSystems = await alarmPanel.getSubSystems();
    return Response.json({ ok: true, zones, subSystems });
  } catch (err) {
    console.error("❌ GET /api/alarm:", err);
    return Response.json({ ok: false, error: String(err) }, { status: 500 });
  }
}

// ============================================================
// POST — Ejecutar una accion sobre el panel (armar/desarmar/silenciar)
// ============================================================
// El campo "action" decide que hacer. subSysId default = 1 (Local Principal).
export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const { action, subSysId = 1, armType = "away" } = body;

  try {
    let result;

    // --- ARMAR -------------------------------------------------
    // armType: "away" (armado total) o "stay" (armado parcial, hay gente dentro)
    if (action === "arm") {
      result = await alarmPanel.arm(subSysId, armType);
      console.log(`${result.statusCode === 1 ? "✅" : "❌"} Alarma ARMADA (${armType}) area ${subSysId}`);

    // --- DESARMAR ------------------------------------------------
    } else if (action === "disarm") {
      result = await alarmPanel.disarm(subSysId);
      console.log(`${result.statusCode === 1 ? "✅" : "❌"} Alarma DESARMADA area ${subSysId}`);

    // --- SILENCIAR / LIMPIAR ALARMA -------------------------------
    // Detiene la sirena sin necesariamente desarmar el sistema.
    } else if (action === "clear") {
      result = await alarmPanel.clearAlarm(subSysId);
      console.log(`${result.statusCode === 1 ? "✅" : "❌"} Alarma SILENCIADA area ${subSysId}`);

    // --- ACCION DESCONOCIDA ---------------------------------------
    } else {
      return Response.json(
        { ok: false, error: `action invalida: '${action}'. Usa "arm", "disarm" o "clear".` },
        { status: 400 }
      );
    }

    const ok = result.statusCode === 1;
    return Response.json({ ok, result });
  } catch (err) {
    console.error(`❌ POST /api/alarm (action=${action}):`, err);
    return Response.json({ ok: false, error: String(err) }, { status: 500 });
  }
}