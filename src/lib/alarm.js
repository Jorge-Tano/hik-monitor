// src/lib/alarm.js
//
// Todo lo relacionado al panel de alarma Hikvision AX PRO en un solo archivo:
//   1. Clase AlarmPanel       -> login + comandos ISAPI (arm/disarm/clear/status)
//   2. Instancia compartida   -> singleton para reusar la sesion entre requests
//   3. Event bus en memoria   -> distribuye eventos a las conexiones SSE
//   4. Worker de polling      -> consulta el panel cada 5s y publica cambios

import crypto from "crypto";

// ============================================================
// 1. CLASE AlarmPanel — login y comandos ISAPI
// ============================================================
function sha256Hex(str) {
  return crypto.createHash("sha256").update(str, "utf8").digest("hex");
}

function extractXmlTag(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return match ? match[1] : null;
}

export class AlarmPanel {
  constructor(ip, username, password) {
    this.ip = ip;
    this.baseUrl = `http://${ip}`;
    this.username = username;
    this.password = password;
    this.cookie = null;
    this.loggedIn = false;
  }

  // Replica exacta de encodePwd() rama if(i) del JS oficial del panel
  _encodePwd(salt, salt2, challenge, iterations) {
    let n = sha256Hex(this.username + salt + this.password);
    n = sha256Hex(this.username + salt2 + n);
    n = sha256Hex(n + challenge);
    for (let a = 2; a < iterations; a++) {
      n = sha256Hex(n);
    }
    return n;
  }

  async login() {
    const randomVal = Math.floor(Math.random() * 100000);
    const capUrl = `${this.baseUrl}/ISAPI/Security/sessionLogin/capabilities?username=${encodeURIComponent(this.username)}&random=${randomVal}`;

    const capResp = await fetch(capUrl);
    const capText = await capResp.text();

    const sessionId = extractXmlTag(capText, "sessionID");
    const challenge = extractXmlTag(capText, "challenge");
    const salt = extractXmlTag(capText, "salt");
    const salt2 = extractXmlTag(capText, "salt2");
    const iterations = parseInt(extractXmlTag(capText, "iterations") || "100", 10);

    if (!sessionId || !challenge || !salt || !salt2) {
      throw new Error(`Respuesta de capabilities incompleta: ${capText}`);
    }

    const encodedPwd = this._encodePwd(salt, salt2, challenge, iterations);

    const timeStamp = Date.now();
    const loginUrl = `${this.baseUrl}/ISAPI/Security/sessionLogin?timeStamp=${timeStamp}`;
    const body =
      `<SessionLogin>` +
      `<userName>${this.username}</userName>` +
      `<password>${encodedPwd}</password>` +
      `<sessionID>${sessionId}</sessionID>` +
      `<sessionIDVersion>2.1</sessionIDVersion>` +
      `</SessionLogin>`;

    const loginResp = await fetch(loginUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });

    const loginText = await loginResp.text();
    if (!loginText.includes("<statusValue>200</statusValue>")) {
      throw new Error(`Login fallido: ${loginText}`);
    }

    const setCookie = loginResp.headers.get("set-cookie");
    if (setCookie) {
      this.cookie = setCookie.split(";")[0];
    }

    this.loggedIn = true;
    return true;
  }

  async _ensureLogin() {
    if (!this.loggedIn) {
      await this.login();
    }
  }

  async _request(method, path, options = {}) {
    await this._ensureLogin();

    const url = `${this.baseUrl}${path}`;
    const headers = { ...(options.headers || {}) };
    if (this.cookie) headers["Cookie"] = this.cookie;

    let resp = await fetch(url, { ...options, method, headers });

    if (resp.status === 401) {
      this.loggedIn = false;
      await this.login();
      headers["Cookie"] = this.cookie;
      resp = await fetch(url, { ...options, method, headers });
    }

    return resp;
  }

  async arm(subSysId = 1, armType = "away") {
    const body = JSON.stringify({ SubSysList: [{ SubSys: { id: subSysId, armType } }] });
    const resp = await this._request("PUT", "/ISAPI/SecurityCP/control/arm?format=json", {
      headers: { "Content-Type": "application/json" },
      body,
    });
    return resp.ok ? await resp.json() : { error: resp.status, text: await resp.text() };
  }

  async disarm(subSysId = 1) {
    const body = JSON.stringify({ SubSysList: [{ SubSys: { id: subSysId } }] });
    const resp = await this._request("PUT", "/ISAPI/SecurityCP/control/disarm?format=json", {
      headers: { "Content-Type": "application/json" },
      body,
    });
    return resp.ok ? await resp.json() : { error: resp.status, text: await resp.text() };
  }

  async clearAlarm(subSysId = 1) {
    const body = JSON.stringify({ SubSysList: [{ SubSys: { id: subSysId } }] });
    const resp = await this._request("PUT", "/ISAPI/SecurityCP/control/clearAlarm?format=json", {
      headers: { "Content-Type": "application/json" },
      body,
    });
    return resp.ok ? await resp.json() : { error: resp.status, text: await resp.text() };
  }

  async getZonesStatus() {
    const resp = await this._request("GET", "/ISAPI/SecurityCP/status/zones?format=json");
    return resp.ok ? await resp.json() : { error: resp.status, text: await resp.text() };
  }

  async getSubSystems() {
    const resp = await this._request("GET", "/ISAPI/SecurityCP/status/subSystems?format=json");
    return resp.ok ? await resp.json() : { error: resp.status, text: await resp.text() };
  }

  async isArmed(subSysId = 1) {
    const data = await this.getSubSystems();
    const list = data.SubSysList || [];
    for (const item of list) {
      const subSys = item.SubSys || item;
      if (subSys.id === subSysId) return subSys.arming !== "disarm";
    }
    return null;
  }
}

// ============================================================
// CONFIGURACION — ajusta aqui tus credenciales
// ============================================================
const ALARM_PANEL_IP = process.env.ALARM_PANEL_IP;
const ALARM_PANEL_USER = process.env.ALARM_PANEL_USER;
const ALARM_PANEL_PASSWORD = process.env.ALARM_PANEL_PASSWORD;
const SUB_SYS_ID = Number(process.env.ALARM_SUB_SYS_ID); // "Local Principal"
const POLL_INTERVAL_MS = 5000;

// globalThis se usa para sobrevivir hot-reloads en modo desarrollo
// (Next.js recarga modulos al guardar, y sin esto se duplicarian
// la sesion, los listeners del bus y el worker).
const g = globalThis;

// ============================================================
// 2. INSTANCIA COMPARTIDA — una sola sesion para todas las requests
// ============================================================
export const alarmPanel =
  g.__alarmPanel__ ?? (g.__alarmPanel__ = new AlarmPanel(ALARM_PANEL_IP, ALARM_PANEL_USER, ALARM_PANEL_PASSWORD));

// ============================================================
// 3. EVENT BUS — distribuye eventos a las conexiones SSE activas
// ============================================================
class AlarmEventBus {
  constructor() {
    this.listeners = new Set();
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  publish(event) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        console.error("❌ alarmEventBus listener error:", err);
      }
    }
  }
  get clientCount() {
    return this.listeners.size;
  }
}

export const alarmEventBus = g.__alarmEventBus__ ?? (g.__alarmEventBus__ = new AlarmEventBus());

// ============================================================
// 4. WORKER DE POLLING — consulta el panel cada 5s y publica cambios
// ============================================================
function getWorkerState() {
  if (!g.__alarmWorkerState__) {
    g.__alarmWorkerState__ = {
      armed: null,
      soundingBySubSys: {},
      zoneAlarm: {},
      started: false,
    };
  }
  return g.__alarmWorkerState__;
}

async function pollOnce() {
  const state = getWorkerState();

  // --- Zonas ---
  const zonesData = await alarmPanel.getZonesStatus();
  const zoneList = zonesData.ZoneList || [];

  for (const item of zoneList) {
    const zone = item.Zone || item;
    const zoneId = zone.id;
    const name = zone.name || `Zona ${zoneId}`;
    const isAlarm = !!zone.alarm || zone.status === "trigger";
    const prev = state.zoneAlarm[zoneId];

    if (isAlarm !== prev) {
      state.zoneAlarm[zoneId] = isAlarm;
      const event = {
        type: "alarm_zone_event",
        id: Date.now(),
        zoneId,
        name,
        alarm: isAlarm,
        time: new Date().toISOString(),
        description: `Zona '${name}' ${isAlarm ? "se activo" : "volvio a la normalidad"}`,
      };
      console.log(`🔔 ${event.description}`);
      alarmEventBus.publish(event);
    }
  }

  // --- Subsistemas (armado + sirena) ---
  const subData = await alarmPanel.getSubSystems();
  const subList = subData.SubSysList || [];

  for (const item of subList) {
    const subSys = item.SubSys || item;
    if (!subSys.enabled) continue;

    const subId = subSys.id;
    if (subId !== SUB_SYS_ID) continue;

    const isArmed = subSys.arming !== "disarm";
    const isSounding = !!subSys.alarm;

    if (isArmed !== state.armed) {
      state.armed = isArmed;
      const event = { type: "alarm_arm_status", subSysId: subId, armed: isArmed, time: new Date().toISOString() };
      console.log(`🔐 Area ${subId}: ${isArmed ? "ARMADA" : "DESARMADA"}`);
      alarmEventBus.publish(event);
    }

    const prevSounding = state.soundingBySubSys[subId];
    if (isSounding !== prevSounding) {
      state.soundingBySubSys[subId] = isSounding;
      const event = { type: "alarm_sounding", subSysId: subId, sounding: isSounding, time: new Date().toISOString() };
      console.log(`🚨 Area ${subId}: alarma ${isSounding ? "SONANDO" : "silenciada"}`);
      alarmEventBus.publish(event);
    }
  }
}

async function loop() {
  while (true) {
    try {
      await pollOnce();
    } catch (err) {
      console.error("❌ alarmMonitorWorker:", err.message || err);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

// Arranca el worker UNA sola vez por proceso (idempotente ante hot-reload)
export function startAlarmMonitor() {
  const state = getWorkerState();
  if (state.started) return;
  state.started = true;

  console.log("▶️  Worker de monitoreo de alarma iniciado");
  loop(); // fire and forget — corre en background indefinidamente
}