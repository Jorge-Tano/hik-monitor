"use client";
// src/app/dashboard/CameraPanel.jsx
//
// Camara en vivo (HLS via MediaMTX, independiente de Next.js) + control de
// puerta (POST /api/door). El estado "abierta/cerrada" se recibe como prop
// desde el padre, derivado de la zona "Puerta principal" de la alarma.

import { useEffect, useRef, useState } from "react";

const MEDIA_HOST = process.env.NEXT_PUBLIC_MEDIA_HOST;
const MEDIA_PORT = process.env.NEXT_PUBLIC_MEDIA_PORT;
const MEDIA_STREAM = process.env.NEXT_PUBLIC_MEDIA_STREAM;
const DEVICE_IP = process.env.NEXT_PUBLIC_DEVICE_IP;

export default function CameraPanel({ title = process.env.NEXT_PUBLIC_DEVICE_NAME, isOpen = false }) {
  const videoRef = useRef(null);
  const [live, setLive] = useState(false);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errMsg, setErrMsg] = useState(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const hlsUrl = `http://${MEDIA_HOST}:${MEDIA_PORT}/${MEDIA_STREAM}/index.m3u8`;
    const script = document.createElement("script");
    script.src = "https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.4.12/hls.min.js";
    script.onload = () => {
      if (!window.Hls?.isSupported()) {
        setError(true);
        return;
      }
      const hls = new window.Hls({
        // Buffer mas generoso: prioriza estabilidad sobre latencia minima.
        // Los valores anteriores (1 y 2) dejaban casi sin margen ante
        // variaciones de red, causando congelamientos largos.
        liveSyncDurationCount: 3,
        liveMaxLatencyDurationCount: 6,
        maxBufferLength: 10,
        maxMaxBufferLength: 20,
        // Reintentos mas tolerantes ante fallos de carga de fragmentos
        fragLoadingMaxRetry: 6,
        fragLoadingRetryDelay: 500,
        manifestLoadingMaxRetry: 6,
        manifestLoadingRetryDelay: 500,
      });
      hls.loadSource(hlsUrl);
      hls.attachMedia(video);
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        setLive(true);
        video.play().catch(() => {});
      });

      // Si el buffer se estanca (congelamiento), salta al borde "en vivo"
      // en vez de quedarse esperando datos que pueden no llegar a tiempo.
      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (data.details === "bufferStalledError") {
          const liveEdge = hls.liveSyncPosition;
          if (liveEdge && video.currentTime < liveEdge - 2) {
            video.currentTime = liveEdge;
          }
          return;
        }
        if (data.fatal) setError(true);
      });
    };
    document.head.appendChild(script);

    return () => {
      try {
        document.head.removeChild(script);
      } catch (_) {}
    };
  }, []);

  const control = async (cmd) => {
    setLoading(true);
    setErrMsg(null);
    try {
      const r = await fetch("/api/door", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ip: DEVICE_IP, cmd }),
      });
      const d = await r.json();
      if (!d.ok) setErrMsg("Error");
    } catch (_) {
      setErrMsg("Sin conexión");
    }
    setLoading(false);
  };

  return (
    <div style={{
      position: "relative", background: "#000", borderRadius: 10,
      overflow: "hidden", width: "100%", height: "100%",
    }}>
      <div style={{
        position: "absolute", top: 0, left: 0, right: 0, zIndex: 2,
        padding: "8px 12px", display: "flex", alignItems: "center", justifyContent: "space-between",
        background: "linear-gradient(rgba(0,0,0,0.7),transparent)",
      }}>
        <span style={{ fontSize: 10, fontWeight: 700, color: "rgba(255,255,255,0.7)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
          📷 {title} · {DEVICE_IP}
        </span>
        {live && !error && (
          <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 9, color: "#00e676", fontWeight: 700 }}>
            <span style={{ width: 5, height: 5, borderRadius: "50%", background: "#00e676", display: "inline-block", animation: "blink 1.4s ease-in-out infinite" }} />
            EN VIVO
          </span>
        )}
      </div>

      {!live && !error && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 6, color: "#37474f", fontSize: 11 }}>
          <div style={{ fontSize: 24 }}>📡</div>Conectando…
        </div>
      )}
      {error && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 6, color: "#37474f", fontSize: 11 }}>
          <div style={{ fontSize: 24 }}>❌</div>Sin señal
        </div>
      )}

      <video ref={videoRef} muted playsInline style={{ width: "100%", height: "100%", objectFit: "cover", display: error ? "none" : "block" }} />

      <div style={{
        position: "absolute", bottom: 16, left: "50%", transform: "translateX(-50%)", zIndex: 2,
        background: "rgba(0,0,0,0.65)", backdropFilter: "blur(10px)",
        border: `1px solid ${isOpen ? "rgba(255,183,77,0.5)" : "rgba(0,230,118,0.4)"}`,
        borderRadius: 12, padding: "10px 16px", display: "flex", alignItems: "center", gap: 12, minWidth: 260,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{
            width: 8, height: 8, borderRadius: "50%",
            background: isOpen ? "#ffb74d" : "#00e676",
            display: "inline-block", animation: isOpen ? "blink 1.5s infinite" : "none", flexShrink: 0,
          }} />
          <span style={{ fontSize: 11, fontWeight: 700, color: isOpen ? "#ffb74d" : "#00e676", whiteSpace: "nowrap" }}>
            {isOpen ? "ABIERTA" : "CERRADA"}
          </span>
        </div>
        <div style={{ width: 1, height: 20, background: "rgba(255,255,255,0.2)" }} />
        <div style={{ display: "flex", gap: 8, flex: 1 }}>
          <button onClick={() => control("open")} disabled={loading} style={btnStyle("rgba(230,81,0,0.9)", loading)}>
            🔓 Abrir
          </button>
          <button onClick={() => control("close")} disabled={loading} style={btnStyle("rgba(21,101,192,0.9)", loading)}>
            🔒 Cerrar
          </button>
        </div>
        {errMsg && <span style={{ fontSize: 9, color: "#ff5252", whiteSpace: "nowrap" }}>{errMsg}</span>}
      </div>
    </div>
  );
}

function btnStyle(bg, loading) {
  return {
    flex: 1, padding: "6px 0", borderRadius: 7, border: "none",
    cursor: loading ? "wait" : "pointer", backgroundColor: bg, color: "#fff",
    fontWeight: 700, fontSize: 11, opacity: loading ? 0.7 : 1,
  };
}