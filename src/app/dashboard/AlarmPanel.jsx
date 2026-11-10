"use client";
// src/app/dashboard/AlarmPanel.jsx
//
// Igual al AlarmPanel.jsx original, pero adaptado a:
//   - Next.js Client Component ("use client")
//   - La API consolidada /api/alarm (GET=status, POST con {action})
//   - Tiempo real via SSE (/api/alarm/stream) en vez de polling
//   - Sonido/notificaciones centralizados en page.jsx via onAlarmEvent

import { useState, useEffect, useCallback, useRef } from "react";

const SUB_SYS_ID = Number(process.env.NEXT_PUBLIC_ALARM_SUB_SYS_ID);

const ZONE_TYPE_ICON = {
  magneticContact: "🚪",
  other: "📟",
};

function ZoneRow({ zone }) {
  const isAlarm = !!zone.alarm;
  const isOffline = zone.status !== "online";
  const icon = ZONE_TYPE_ICON[zone.detectorType] || "📡";

  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 10, padding: "8px 10px",
      borderRadius: 8, background: isAlarm ? "rgba(255,82,82,0.08)" : "rgba(255,255,255,0.02)",
      border: `1px solid ${isAlarm ? "rgba(255,82,82,0.3)" : "rgba(255,255,255,0.06)"}`,
      transition: "background 0.3s, border-color 0.3s",
    }}>
      <span style={{ fontSize: 16, flexShrink: 0 }}>{icon}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ color: "#e8eaf6", fontWeight: 600, fontSize: 11.5 }}>{zone.name}</div>
        <div style={{ display: "flex", gap: 8, marginTop: 2 }}>
          <span style={{ fontSize: 9, color: "#546e7a" }}>{zone.zoneAttrib === "wireless" ? "Inalámbrica" : "Cableada"}</span>
          {typeof zone.chargeValue === "number" && (
            <span style={{ fontSize: 9, color: zone.chargeValue < 20 ? "#ffb74d" : "#546e7a" }}>
              🔋 {zone.chargeValue}%
            </span>
          )}
        </div>
      </div>
      <span style={{
        display: "inline-flex", alignItems: "center", gap: 4, padding: "3px 8px",
        borderRadius: 5, fontSize: 9, fontWeight: 700, whiteSpace: "nowrap",
        background: isAlarm ? "rgba(255,82,82,0.15)" : isOffline ? "rgba(120,144,156,0.12)" : "rgba(0,230,118,0.1)",
        color: isAlarm ? "#ff5252" : isOffline ? "#78909c" : "#00e676",
        border: `1px solid ${isAlarm ? "#ff5252" : isOffline ? "#546e7a" : "#00e676"}`,
      }}>
        <span style={{
          width: 5, height: 5, borderRadius: "50%",
          background: isAlarm ? "#ff5252" : isOffline ? "#78909c" : "#00e676",
          display: "inline-block", animation: isAlarm ? "blink 1s infinite" : "none",
        }} />
        {isAlarm ? "DISPARADA" : isOffline ? "OFFLINE" : "NORMAL"}
      </span>
    </div>
  );
}

export default function AlarmPanel({ onZonesChange, onAlarmEvent }) {
  const [armed, setArmed] = useState(null);
  const [sounding, setSounding] = useState(false);
  const [zones, setZones] = useState([]);
  const [loading, setLoading] = useState(false);
  const [actionMsg, setActionMsg] = useState(null);
  const [connected, setConnected] = useState(false);
  const eventSourceRef = useRef(null);

  // Notificar al padre cada vez que las zonas cambian (p.ej. para saber si la puerta esta abierta)
  useEffect(() => {
    onZonesChange?.(zones);
  }, [zones, onZonesChange]);

  // --- Carga inicial de estado: GET /api/alarm (una sola vez) ---
  const fetchStatus = useCallback(async () => {
    try {
      const r = await fetch("/api/alarm");
      const d = await r.json();
      if (!d.ok) return;

      const zoneList = (d.zones?.ZoneList || []).map(z => z.Zone || z);
      setZones(zoneList);

      const subList = d.subSystems?.SubSysList || [];
      const main = subList.find(s => (s.SubSys || s).id === SUB_SYS_ID);
      if (main) {
        const sub = main.SubSys || main;
        setArmed(sub.arming !== "disarm");
        setSounding(!!sub.alarm);
      }
    } catch (_) {
      // se reintenta cuando el SSE reconecte
    }
  }, []);

  // --- Aplicar un evento recibido por SSE al estado local ---
  const applyEvent = useCallback((event) => {
    if (event.type === "alarm_zone_event") {
      setZones(prev => prev.map(z => z.id === event.zoneId ? { ...z, alarm: event.alarm } : z));
      if (event.alarm) onAlarmEvent?.(event);
    }
    if (event.type === "alarm_arm_status") {
      setArmed(event.armed);
    }
    if (event.type === "alarm_sounding") {
      setSounding(event.sounding);
      if (event.sounding) onAlarmEvent?.(event);
    }
  }, [onAlarmEvent]);

  // --- Carga inicial + conexion SSE ---
  useEffect(() => {
    fetchStatus();

    const es = new EventSource("/api/alarm/stream");
    eventSourceRef.current = es;

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false); // EventSource reintenta solo automaticamente
    es.onmessage = (e) => {
      try {
        const event = JSON.parse(e.data);
        if (event.type === "connected") { setConnected(true); return; }
        applyEvent(event);
      } catch (_) { }
    };

    return () => es.close();
  }, [fetchStatus, applyEvent]);

  // --- Acciones: POST /api/alarm con {action, ...} ---
  const callAction = async (action, extra = {}) => {
    setLoading(true); setActionMsg(null);
    try {
      const r = await fetch("/api/alarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, subSysId: SUB_SYS_ID, ...extra }),
      });
      const d = await r.json();
      if (!d.ok) setActionMsg("Error al ejecutar la accion");
      await fetchStatus();
    } catch (_) {
      setActionMsg("Sin conexión con el servidor");
    }
    setLoading(false);
  };

  const triggeredZones = zones.filter(z => z.alarm).length;

  return (
    <div style={{
      background: "#0a1520", border: `1px solid ${sounding ? "rgba(255,82,82,0.4)" : "rgba(255,255,255,0.07)"}`,
      borderRadius: 10, display: "flex", flexDirection: "column", overflow: "hidden",
      transition: "border-color 0.3s",
    }}>
      <style>{`@keyframes blink{0%,100%{opacity:1}50%{opacity:0.3}}`}</style>

      {/* Header */}
      <div style={{
        padding: "10px 12px", borderBottom: "1px solid rgba(255,255,255,0.05)",
        display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 10, fontWeight: 700, color: "#78909c", textTransform: "uppercase", letterSpacing: "0.06em" }}>
            🛡️ Alarma — Local Principal
          </span>
          {triggeredZones > 0 && (
            <span style={{
              fontSize: 9, fontWeight: 700, color: "#ff5252", background: "rgba(255,82,82,0.12)",
              border: "1px solid #ff5252", borderRadius: 5, padding: "1px 6px",
            }}>
              {triggeredZones} disparada{triggeredZones > 1 ? "s" : ""}
            </span>
          )}
        </div>
        {sounding && (
          <span style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 10, fontWeight: 800, color: "#ff5252" }}>
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#ff5252", display: "inline-block", animation: "blink 0.8s infinite" }} />
            SONANDO
          </span>
        )}
        {!sounding && (
          <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 9, color: connected ? "#546e7a" : "#ff5252" }}>
            <span style={{ width: 5, height: 5, borderRadius: "50%", background: connected ? "#00e676" : "#ff5252", display: "inline-block" }} />
            {connected ? "En vivo" : "Reconectando…"}
          </span>
        )}
      </div>

      {/* Estado + controles */}
      <div style={{ padding: "12px", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{
              width: 9, height: 9, borderRadius: "50%",
              background: armed === null ? "#546e7a" : armed ? "#ffb74d" : "#00e676",
              display: "inline-block", flexShrink: 0,
            }} />
            <span style={{
              fontSize: 12, fontWeight: 700,
              color: armed === null ? "#546e7a" : armed ? "#ffb74d" : "#00e676",
            }}>
              {armed === null ? "Consultando…" : armed ? "ARMADA" : "DESARMADA"}
            </span>
          </div>

          <div style={{ flex: 1 }} />

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {sounding && (
              <button onClick={() => callAction("clear")} disabled={loading} style={btnStyle("rgba(255,82,82,0.9)", loading)}>
                🔇 Silenciar
              </button>
            )}
            {armed ? (
              <button onClick={() => callAction("disarm")} disabled={loading} style={btnStyle("rgba(0,150,90,0.9)", loading)}>
                🔓 Desarmar
              </button>
            ) : (
              <>
                <button onClick={() => callAction("arm", { armType: "stay" })} disabled={loading} style={btnStyle("rgba(255,152,0,0.85)", loading)}>
                  🏠 Armar (en casa)
                </button>
                <button onClick={() => callAction("arm", { armType: "away" })} disabled={loading} style={btnStyle("rgba(230,81,0,0.9)", loading)}>
                  🔒 Armar (fuera)
                </button>
              </>
            )}
          </div>
        </div>

        {actionMsg && <span style={{ fontSize: 9, color: "#ff5252" }}>{actionMsg}</span>}

        {/* Zonas */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {zones.length === 0 ? (
            <div style={{ fontSize: 10, color: "#37474f", textAlign: "center", padding: "8px 0" }}>
              Sin zonas registradas
            </div>
          ) : (
            zones.map(z => <ZoneRow key={z.id} zone={z} />)
          )}
        </div>
      </div>
    </div>
  );
}

function btnStyle(bg, loading) {
  return {
    padding: "6px 10px", borderRadius: 7, border: "none",
    cursor: loading ? "wait" : "pointer", background: bg, color: "#fff",
    fontWeight: 700, fontSize: 10.5, opacity: loading ? 0.7 : 1, whiteSpace: "nowrap",
  };
}