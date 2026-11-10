"use client";
// src/app/dashboard/AccessPanel.jsx
//
// Tabla de registro de accesos con miniaturas (estilo EventRow original),
// conectada al stream SSE de /api/access. Notifica al padre via onEvents
// (historial completo, para StatsRow) y onAccessEvent (evento nuevo individual,
// para que page.jsx centralice sonido/notificaciones).

import { useState, useEffect } from "react";

// Nombres "placeholder" que el dispositivo/backend manda cuando no pudo
// identificar a la persona (rostro no matcheado con nadie registrado).
function isUnidentified(name) {
  if (!name) return true;
  const n = String(name).trim();
  return n === "" || n === "—" || n === "-" || n.toLowerCase() === "unknown" || n.toLowerCase() === "desconocido";
}

function Badge({ status, unidentified }) {
  const map = {
    granted: { bg: "rgba(0,255,140,0.1)", color: "#00e676", border: "#00e676", text: "✅ Acceso OK" },
    denied: { bg: "rgba(255,82,82,0.12)", color: "#ff5252", border: "#ff5252", text: "🚫 Denegado" },
    unidentified: { bg: "rgba(255,193,7,0.12)", color: "#ffca28", border: "#ffca28", text: "⚠️ No identificado" },
  };
  const s = unidentified ? map.unidentified : (map[status] || map.denied);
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

function EventRow({ event, isNew, onView }) {
  const [hl, setHl] = useState(isNew);
  useEffect(() => {
    if (isNew) {
      const t = setTimeout(() => setHl(false), 2000);
      return () => clearTimeout(t);
    }
  }, [isNew]);

  const hasPic = !!event.picture;
  const unidentified = isUnidentified(event.name);
  const displayName = unidentified ? "No identificado" : event.name;
  const initials = unidentified
    ? "?"
    : event.name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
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
              <span style={{ fontSize: 11, fontWeight: 700, color: unidentified ? "#78909c" : "#90caf9" }}>{initials}</span>
            )}
          </div>
          <div style={{ color: unidentified ? "#78909c" : "#e8eaf6", fontWeight: unidentified ? 500 : 600, fontSize: 11, fontStyle: unidentified ? "italic" : "normal" }}>
            {displayName}
          </div>
        </div>
      </td>
      <td style={td}><span style={{ color: "#546e7a", fontSize: 10, fontFamily: "monospace" }}>{new Date(event.time).toLocaleTimeString("es-CO")}</span></td>
      <td style={td}><Badge status={event.status} unidentified={unidentified} /></td>
      <td style={{ ...td, textAlign: "center" }}>
        {hasPic ? (
          <button
            onClick={() => onView(event)}
            title="Ver foto"
            style={{
              background: "rgba(144,202,249,0.1)", border: "1px solid rgba(144,202,249,0.3)",
              borderRadius: 5, color: "#90caf9", fontSize: 12, padding: "3px 8px",
              cursor: "pointer", lineHeight: 1,
            }}
          >
            👁
          </button>
        ) : (
          <span style={{ color: "#37474f", fontSize: 10 }}>—</span>
        )}
      </td>
    </tr>
  );
}

function PhotoModal({ event, onClose }) {
  if (!event) return null;
  const unidentified = isUnidentified(event.name);
  const displayName = unidentified ? "No identificado" : event.name;
  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed", inset: 0, background: "rgba(0,0,0,0.8)", zIndex: 50,
        display: "flex", alignItems: "center", justifyContent: "center", padding: 24,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "#0a1520", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 12,
          overflow: "hidden", maxWidth: "min(90vw, 480px)", maxHeight: "90vh",
          display: "flex", flexDirection: "column",
        }}
      >
        <img src={event.picture} alt={displayName} style={{ width: "100%", maxHeight: "70vh", objectFit: "contain", background: "#000" }} />
        <div style={{ padding: "12px 16px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <div>
            <div style={{ color: unidentified ? "#78909c" : "#e8eaf6", fontWeight: 700, fontSize: 13, fontStyle: unidentified ? "italic" : "normal" }}>
              {displayName}
            </div>
            <div style={{ fontSize: 10, color: "#546e7a", marginTop: 2 }}>
              {event.door} · {new Date(event.time).toLocaleTimeString("es-CO")}
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.1)",
              borderRadius: 6, color: "#cfd8dc", fontSize: 11, padding: "5px 10px", cursor: "pointer",
            }}
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}

export default function AccessPanel({ onEvents, onAccessEvent }) {
  const [history, setHistory] = useState([]);
  const [connected, setConnected] = useState(false);
  const [newId, setNewId] = useState(null);
  const [latestEvent, setLatestEvent] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState(null);

  const handleSync = async () => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const r = await fetch("/api/access/sync", { method: "POST" });
      const d = await r.json();
      if (d.ok) {
        setSyncMsg(`+${d.inserted} nuevos de ${d.found}`);
        setTimeout(() => window.location.reload(), 900);
      } else {
        setSyncMsg("Error al sincronizar");
        setSyncing(false);
      }
    } catch (_) {
      setSyncMsg("Sin conexión");
      setSyncing(false);
    }
  };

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
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {syncMsg && <span style={{ fontSize: 9, color: "#78909c" }}>{syncMsg}</span>}
          <button
            onClick={handleSync}
            disabled={syncing}
            title="Traer eventos de hoy desde el dispositivo"
            style={{
              background: "rgba(144,202,249,0.1)", border: "1px solid rgba(144,202,249,0.3)",
              borderRadius: 5, color: "#90caf9", fontSize: 9, fontWeight: 700,
              padding: "3px 8px", cursor: syncing ? "wait" : "pointer", opacity: syncing ? 0.7 : 1,
            }}
          >
            {syncing ? "Sincronizando…" : "🔄 Sincronizar"}
          </button>
          <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 9, color: connected ? "#546e7a" : "#ff5252" }}>
            <span style={{ width: 5, height: 5, borderRadius: "50%", background: connected ? "#00e676" : "#ff5252", display: "inline-block" }} />
            {connected ? "En vivo" : "Reconectando…"}
          </span>
        </div>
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
                {["Persona", "Hora", "Estado", "Foto"].map((h) => (
                  <th key={h} style={{ ...td, textAlign: "left", fontSize: 8, textTransform: "uppercase", letterSpacing: "0.08em", color: "#37474f", fontWeight: 700 }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {history.map((ev) => <EventRow key={ev.id} event={ev} isNew={ev.id === newId} onView={setViewing} />)}
            </tbody>
          </table>
        </div>
      )}

      <PhotoModal event={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}