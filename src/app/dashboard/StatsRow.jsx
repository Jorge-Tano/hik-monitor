"use client";
// src/app/dashboard/StatsRow.jsx
//
// 5 tarjetas de estadisticas calculadas a partir del array de eventos
// de acceso que ya tiene AccessPanel. Recibe "events" como prop.

function Stat({ label, value, color }) {
  return (
    <div style={{
      background: "#0a1520", border: "1px solid rgba(255,255,255,0.07)",
      borderRadius: 8, padding: "10px 14px", flex: 1, textAlign: "center",
    }}>
      <div style={{ fontSize: 22, fontWeight: 800, color, letterSpacing: "-0.5px" }}>{value}</div>
      <div style={{ fontSize: 9, color: "#546e7a", marginTop: 2, textTransform: "uppercase", letterSpacing: "0.06em" }}>
        {label}
      </div>
    </div>
  );
}

export default function StatsRow({ events = [] }) {
  const total = events.length;
  const granted = events.filter((e) => e.status === "granted").length;
  const denied = events.filter((e) => e.status === "denied").length;
  const uniq = new Set(events.filter((e) => e.name && e.name !== "—").map((e) => e.name)).size;

  return (
    <div style={{ display: "flex", gap: 8 }}>
      <Stat label="Eventos" value={total} color="#90caf9" />
      <Stat label="Accesos" value={granted} color="#00e676" />
      <Stat label="Denegados" value={denied} color="#ff5252" />
      <Stat label="Personas" value={uniq} color="#ce93d8" />
    </div>
  );
}