"use client";
// src/app/dashboard/AccessPanel.jsx
//
// Tabla de registro de accesos con miniaturas (estilo EventRow original),
// conectada al stream SSE de /api/access. Notifica al padre via onEvents
// (historial completo, para StatsRow) y onAccessEvent (evento nuevo individual,
// para que page.jsx centralice sonido/notificaciones).

import { useState, useEffect } from "react";

function Badge({ status }) {
  const map = {
    granted: { bg: "rgba(0,255,140,0.1)", color: "#00e676", border: "#00e676", text: "✅ Acceso OK" },
    denied: { bg: "rgba(255,82,82,0.12)", color: "#ff5252", border: "#ff5252", text: "🚫 Denegado" },
  };
  const s = map[status] || map.denied;
  return (
    <span style={{
      display: "inline-block", padding: "2px 7px", borderRadius: 4, fontSize: 9, fontWeight: 700,
      background: s.bg, color: s.color, border: `1px solid ${s.border}`,
    }}>
      {s.text}
    </span>
  );
}

const td = { padding: "6px 10px", verticalAlign: "middle" };

function EventRow({ event, isNew }) {
  const [hl, setHl] = useState(isNew);
  useEffect(() => {
    if (isNew) {
      const t = setTimeout(() => setHl(false), 2000);
      return () => clearTimeout(t);
    }
  }, [isNew]);

  const hasPic = !!event.picture;
  const initials = event.name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const hlColor = event.status === "granted" ? "rgba(0,230,118,0.07)" : "rgba(255,82,82,0.07)";

  return (
    <tr style={{ background: hl ? hlColor : "transparent", transition: "background 1.5s", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
      <td style={td}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{
            width: 32, height: 32, borderRadius: 6, overflow: "hidden", background: "#0d1f30",
            flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
          }}>
            {hasPic ? (
              <img src={event.picture} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            ) : (
              <span style={{ fontSize: 11, fontWeight: 700, color: "#90caf9" }}>{initials}</span>
            )}
          </div>
          <div style={{ color: "#e8eaf6", fontWeight: 600, fontSize: 11 }}>{event.name}</div>
        </div>
      </td>
      <td style={td}><span style={{ color: "#546e7a", fontSize: 10, fontFamily: "monospace" }}>{new Date(event.time).toLocaleTimeString("es-CO")}</span></td>
      <td style={td}><Badge status={event.status} /></td>
    </tr>
  );
}

export default function AccessPanel({ onEvents, onAccessEvent }) {
  const [history, setHistory] = useState([]);
  const [connected, setConnected] = useState(false);
  const [newId, setNewId] = useState(null);
  const [latestEvent, setLatestEvent] = useState(null);

  useEffect(() => {
    const es = new EventSource("/api/access");

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (e) => {
      try {
        const event = JSON.parse(e.data);
        if (event.type === "connected") { setConnected(true); return; }

        if (event.type === "today_events") {
          setHistory(event.events || []);
          return;
        }

        if (event.type === "access_event") {
          setHistory(prev => [event, ...prev].slice(0, 200));
          setNewId(event.id);
          setLatestEvent(event);
        }
      } catch (_) { }
    };

    return () => es.close();
  }, []);

  // Notificar al padre DESPUES del render (no durante), evitando el warning
  // de "Cannot update a component while rendering a different component".
  useEffect(() => {
    onEvents?.(history);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history]);

  useEffect(() => {
    if (latestEvent) onAccessEvent?.(latestEvent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestEvent]);

  return (
    <div style={{
      flex: 1, background: "#0a1520", border: "1px solid rgba(255,255,255,0.07)",
      borderRadius: 10, overflow: "hidden", display: "flex", flexDirection: "column", minHeight: 0,
    }}>
      <div style={{
        padding: "8px 12px", borderBottom: "1px solid rgba(255,255,255,0.05)",
        display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0,
      }}>
        <span style={{ fontSize: 10, fontWeight: 700, color: "#78909c", textTransform: "uppercase", letterSpacing: "0.06em" }}>
          Registro de accesos
        </span>
        <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 9, color: connected ? "#546e7a" : "#ff5252" }}>
          <span style={{ width: 5, height: 5, borderRadius: "50%", background: connected ? "#00e676" : "#ff5252", display: "inline-block" }} />
          {connected ? "En vivo" : "Reconectando…"}
        </span>
      </div>

      {history.length === 0 ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "#1e3a5f", fontSize: 11 }}>
          Esperando eventos…
        </div>
      ) : (
        <div style={{ flex: 1, overflowY: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead style={{ position: "sticky", top: 0, background: "#0a1520", zIndex: 1 }}>
              <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
                {["Persona", "Hora", "Estado"].map((h) => (
                  <th key={h} style={{ ...td, textAlign: "left", fontSize: 8, textTransform: "uppercase", letterSpacing: "0.08em", color: "#37474f", fontWeight: 700 }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {history.map((ev) => <EventRow key={ev.id} event={ev} isNew={ev.id === newId} />)}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}