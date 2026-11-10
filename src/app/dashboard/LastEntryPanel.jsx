"use client";
// src/app/dashboard/LastEntryPanel.jsx
//
// Muestra la foto de la ultima persona que entro (evento "granted" mas
// reciente). Ocupa el espacio que antes tenia AlarmPanel en la columna
// izquierda, debajo de la camara.

export default function LastEntryPanel({ event }) {
  return (
    <div style={{
      position: "relative", background: "#0a1520", border: "1px solid rgba(255,255,255,0.07)",
      borderRadius: 10, overflow: "hidden", width: "100%", height: "100%",
      display: "flex", flexDirection: "column",
    }}>
      <div style={{ padding: "8px 12px", borderBottom: "1px solid rgba(255,255,255,0.05)", flexShrink: 0 }}>
        <span style={{ fontSize: 10, fontWeight: 700, color: "#78909c", textTransform: "uppercase", letterSpacing: "0.06em" }}>
          🟢 Última entrada
        </span>
      </div>

      <div style={{ flex: 1, position: "relative", minHeight: 0, background: "#000" }}>
        {event?.picture ? (
          <img src={event.picture} alt={event.name} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        ) : (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#1e3a5f", fontSize: 11, textAlign: "center", padding: "0 16px" }}>
            {event ? "Sin foto disponible" : "Esperando el primer acceso…"}
          </div>
        )}

        {event && (
          <div style={{
            position: "absolute", bottom: 0, left: 0, right: 0,
            background: "linear-gradient(transparent, rgba(0,0,0,0.85))",
            padding: "20px 12px 10px",
          }}>
            <div style={{ color: "#e8eaf6", fontWeight: 700, fontSize: 13 }}>{event.name}</div>
            <div style={{ display: "flex", gap: 8, marginTop: 2 }}>
              <span style={{ fontSize: 10, color: "#90caf9" }}>{event.door}</span>
              <span style={{ fontSize: 10, color: "#546e7a", fontFamily: "monospace" }}>
                {new Date(event.time).toLocaleTimeString("es-CO")}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
