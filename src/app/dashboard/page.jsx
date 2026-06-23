"use client";
// src/app/dashboard/page.jsx
//
// TODA la logica de conexion (fetch inicial + EventSource) vive AQUI.
// AlarmPanel, AccessPanel y CameraPanel son componentes presentacionales
// puros que solo reciben datos por props -- esto elimina los problemas de
// "setState durante render de otro componente" que aparecian antes, porque
// ya no hay actualizaciones cruzadas entre componentes hermanos.

import { useState, useCallback, useRef, useEffect } from "react";
import AlarmPanel from "./AlarmPanel";
import AccessPanel from "./AccessPanel";
import CameraPanel from "./CameraPanel";
import StatsRow from "./StatsRow";

const SUB_SYS_ID = 1;
const DOOR_ZONE_ID = 0; // id de la zona "Puerta principal" en la alarma

// --- Sonido -----------------------------------------------------------------
function playBeep(type = "access") {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
    if (type === "alarm") {
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.setValueAtTime(990, ctx.currentTime + 0.15);
      osc.frequency.setValueAtTime(660, ctx.currentTime + 0.3);
    } else if (type === "denied") {
      osc.frequency.setValueAtTime(220, ctx.currentTime);
    } else {
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.setValueAtTime(1100, ctx.currentTime + 0.1);
    }
    osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.5);
  } catch (_) { }
}

// --- Notificaciones del navegador -------------------------------------------
async function requestNotifPerm() {
  if (!("Notification" in window)) return "unsupported";
  if (Notification.permission === "granted") return "granted";
  if (Notification.permission !== "denied") return await Notification.requestPermission();
  return Notification.permission;
}

function sendNotif(title, body, tag) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  new Notification(title, { body, tag });
}

export default function DashboardPage() {
  // --- Estado de la ALARMA ---
  const [armed, setArmed] = useState(null);
  const [sounding, setSounding] = useState(false);
  const [zones, setZones] = useState([]);
  const [alarmConnected, setAlarmConnected] = useState(false);
  const [alarmLoading, setAlarmLoading] = useState(false);
  const [alarmActionMsg, setAlarmActionMsg] = useState(null);

  // --- Estado de ACCESO ---
  const [accessEvents, setAccessEvents] = useState([]);
  const [accessConnected, setAccessConnected] = useState(false);
  const [newEventId, setNewEventId] = useState(null);

  // --- Sonido / notificaciones ---
  const [soundOn, setSoundOn] = useState(true);
  const [notifPerm, setNotifPerm] = useState("default"); // mismo valor en server y cliente
  const soundRef = useRef(true);
  useEffect(() => { soundRef.current = soundOn; }, [soundOn]);

  useEffect(() => {
    setNotifPerm(typeof Notification !== "undefined" ? Notification.permission : "unsupported");
  }, []);

  // ==========================================================
  // Conexion SSE: ALARMA
  // ==========================================================
  useEffect(() => {
    let cancelled = false;

    async function fetchAlarmStatus() {
      try {
        const r = await fetch("/api/alarm");
        const d = await r.json();
        if (!d.ok || cancelled) return;

        const zoneList = (d.zones?.ZoneList || []).map((z) => z.Zone || z);
        setZones(zoneList);

        const subList = d.subSystems?.SubSysList || [];
        const main = subList.find((s) => (s.SubSys || s).id === SUB_SYS_ID);
        if (main) {
          const sub = main.SubSys || main;
          setArmed(sub.arming !== "disarm");
          setSounding(!!sub.alarm);
        }
      } catch (_) { /* se reintenta cuando el SSE reconecte */ }
    }

    fetchAlarmStatus();

    const es = new EventSource("/api/alarm/stream");
    es.onopen = () => setAlarmConnected(true);
    es.onerror = () => setAlarmConnected(false);
    es.onmessage = (e) => {
      try {
        const event = JSON.parse(e.data);
        if (event.type === "connected") { setAlarmConnected(true); return; }

        if (event.type === "alarm_zone_event") {
          setZones((prev) => prev.map((z) => (z.id === event.zoneId ? { ...z, alarm: event.alarm } : z)));
          if (event.alarm) {
            if (soundRef.current) playBeep("alarm");
            sendNotif(`🔔 ${event.name}`, "La zona se activó", `alarm-zone-${event.zoneId}`);
          }
        }
        if (event.type === "alarm_arm_status") setArmed(event.armed);
        if (event.type === "alarm_sounding") {
          setSounding(event.sounding);
          if (event.sounding) {
            if (soundRef.current) playBeep("alarm");
            sendNotif("🚨 Alarma sonando", "La sirena se activó", "alarm-sounding");
          }
        }
      } catch (_) { }
    };

    return () => { cancelled = true; es.close(); };
  }, []);

  const handleAlarmAction = useCallback(async (action, extra = {}) => {
    setAlarmLoading(true); setAlarmActionMsg(null);
    try {
      const r = await fetch("/api/alarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, subSysId: SUB_SYS_ID, ...extra }),
      });
      const d = await r.json();
      if (!d.ok) setAlarmActionMsg("Error al ejecutar la accion");
    } catch (_) {
      setAlarmActionMsg("Sin conexión con el servidor");
    }
    setAlarmLoading(false);
  }, []);

  // ==========================================================
  // Conexion SSE: ACCESO
  // ==========================================================
  useEffect(() => {
    const es = new EventSource("/api/access");
    es.onopen = () => setAccessConnected(true);
    es.onerror = () => setAccessConnected(false);
    es.onmessage = (e) => {
      try {
        const event = JSON.parse(e.data);
        if (event.type === "connected") { setAccessConnected(true); return; }

        if (event.type === "today_events") {
          setAccessEvents(event.events || []);
          return;
        }

        if (event.type === "access_event") {
          setAccessEvents((prev) => [event, ...prev].slice(0, 200));
          setNewEventId(event.id);

          const isGranted = event.status === "granted";
          if (soundRef.current) playBeep(isGranted ? "access" : "denied");
          if (isGranted) {
            sendNotif(`✅ ${event.name}`, `${event.door} · ${new Date(event.time).toLocaleTimeString("es-CO")}`, `access-${event.id}`);
          }
          return;
        }

        if (event.type === "photo_update") {
          setAccessEvents((prev) =>
            prev.map((ev) => (ev.id === event.id ? { ...ev, picture: event.picture, pictureURL: event.pictureURL } : ev))
          );
        }
      } catch (_) { }
    };

    return () => es.close();
  }, []);

  // ==========================================================
  // Derivar estado de la puerta a partir de la zona de la alarma
  // ==========================================================
  const doorZone = zones.find((z) => z.id === DOOR_ZONE_ID);
  const doorOpen = !!doorZone?.alarm;

  return (
    <div style={{
      height: "100vh", background: "#060f18",
      fontFamily: "'Inter','Segoe UI',system-ui,sans-serif",
      color: "#cfd8dc", display: "flex", flexDirection: "column", overflow: "hidden",
    }}>
      <style>{`*{box-sizing:border-box}::-webkit-scrollbar{width:3px}::-webkit-scrollbar-track{background:#060f18}::-webkit-scrollbar-thumb{background:#1e3a5f;border-radius:2px}@keyframes blink{0%,100%{opacity:1}50%{opacity:0.3}}`}</style>

      {/* Header */}
      <div style={{
        background: "#080f18", borderBottom: "1px solid rgba(255,255,255,0.06)",
        padding: "8px 16px", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{
            width: 20, height: 20, borderRadius: 7, backgroundColor: "#1565c0",
            display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14,
          }}>
            🏢
          </div>
          <span style={{ color: "#e8eaf6", fontWeight: 700, fontSize: 13 }}>Monitor de Acceso</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button
            onClick={() => setSoundOn((v) => !v)}
            style={{
              backgroundColor: soundOn ? "rgba(0,230,118,0.1)" : "rgba(255,255,255,0.04)",
              border: `1px solid ${soundOn ? "rgba(0,230,118,0.3)" : "rgba(255,255,255,0.08)"}`,
              borderRadius: 5, color: soundOn ? "#00e676" : "#546e7a",
              fontSize: 9, fontWeight: 700, padding: "3px 8px", cursor: "pointer",
            }}
          >
            {soundOn ? "🔊 ON" : "🔇 OFF"}
          </button>

          {notifPerm !== "granted" ? (
            <button
              onClick={async () => setNotifPerm(await requestNotifPerm())}
              style={{
                backgroundColor: "rgba(13,71,161,0.3)", border: "1px solid #0d47a1", borderRadius: 5,
                color: "#90caf9", fontSize: 9, fontWeight: 700, padding: "3px 8px", cursor: "pointer",
              }}
            >
              🔔 Activar
            </button>
          ) : (
            <span style={{ fontSize: 9, color: "#00e676" }}>🔔 ON</span>
          )}
        </div>
      </div>

      {/* Body: 2 columnas */}
      <div style={{ flex: 1, display: "flex", gap: 12, padding: "12px 16px", overflow: "hidden", minHeight: 0 }}>

        {/* Columna izquierda: camara + alarma */}
        <div style={{ width: "45%", flexShrink: 0, display: "flex", flexDirection: "column", gap: 10, overflow: "hidden" }}>
          <div style={{ flex: "0 0 55%", minHeight: 0 }}>
            <CameraPanel title="Biométrico 1" isOpen={doorOpen} />
          </div>
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            <AlarmPanel
              armed={armed}
              sounding={sounding}
              zones={zones}
              connected={alarmConnected}
              loading={alarmLoading}
              actionMsg={alarmActionMsg}
              onAction={handleAlarmAction}
            />
          </div>
        </div>

        {/* Columna derecha: stats + registro de accesos */}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10, minWidth: 0, overflow: "hidden" }}>
          <StatsRow events={accessEvents} />
          <AccessPanel events={accessEvents} connected={accessConnected} newId={newEventId} />
        </div>
      </div>
    </div>
  );
}