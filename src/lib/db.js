// src/lib/db.js
//
// Conexion a PostgreSQL para guardar el historial de eventos de acceso.
// Equivalente a get_db()/init_db()/save_event() del bridge Python.

import { Pool } from "pg";

const DB_CONFIG = {
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
};

const g = globalThis;

// Pool de conexiones (reutilizado entre requests, sobrevive hot-reload)
export const pool = g.__pgPool__ ?? (g.__pgPool__ = new Pool(DB_CONFIG));

// Crea la tabla si no existe (idempotente, igual que el bridge Python)
export async function initDb() {
  const sql = `
    CREATE TABLE IF NOT EXISTS access_events (
      id BIGSERIAL PRIMARY KEY,
      event_time TIMESTAMPTZ NOT NULL,
      received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      name TEXT NOT NULL DEFAULT 'Desconocido',
      door TEXT NOT NULL,
      status TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'access',
      device_ip INET,
      picture_url TEXT,
      local_photo_file TEXT,
      serial_no BIGINT
    );
    CREATE INDEX IF NOT EXISTS idx_access_events_time ON access_events (event_time DESC);
    CREATE INDEX IF NOT EXISTS idx_access_events_name ON access_events (name);
    DO $$ BEGIN
      ALTER TABLE access_events ADD COLUMN IF NOT EXISTS local_photo_file TEXT;
    EXCEPTION WHEN duplicate_column THEN NULL; END $$;
    DO $$ BEGIN
      ALTER TABLE access_events ADD COLUMN IF NOT EXISTS serial_no BIGINT;
    EXCEPTION WHEN duplicate_column THEN NULL; END $$;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_access_events_device_serial
      ON access_events (device_ip, serial_no) WHERE serial_no IS NOT NULL;
  `;
  try {
    await pool.query(sql);
    console.log("✅ PostgreSQL: tabla access_events lista");
  } catch (err) {
    console.error("❌ PostgreSQL init:", err.message);
    throw err;
  }
}

// Guarda un evento de acceso (fire-and-forget recomendado desde el caller).
// Si el evento trae serialNo (id del dispositivo) y ya existe uno guardado
// con el mismo device_ip+serial_no, no se duplica -- devuelve null en ese caso.
export async function saveAccessEvent(event) {
  const sql = `
    INSERT INTO access_events (event_time, name, door, status, category, device_ip, picture_url, local_photo_file, serial_no)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT (device_ip, serial_no) WHERE serial_no IS NOT NULL DO NOTHING
    RETURNING id
  `;
  try {
    const result = await pool.query(sql, [
      event.time,
      event.name || "Desconocido",
      event.door,
      event.status,
      "access", // categoria fija: este modulo solo guarda eventos de acceso (granted/denied)
      event.deviceIp || null,
      event.pictureURL || null,
      event.localPhotoFile || null,
      event.serialNo || null,
    ]);
    return result.rows[0]?.id ?? null;
  } catch (err) {
    console.error("❌ PostgreSQL save:", err.message);
    return null;
  }
}

// Actualiza el picture_url de un evento ya guardado (cuando la foto se
// encuentra despues, via fetchPictureUrlBySerial). Busca por nombre+tiempo
// aproximado ya que no tenemos un id estable compartido con el dispositivo.
export async function updateEventPicture(name, approxTime, pictureUrl) {
  const sql = `
    UPDATE access_events
    SET picture_url = $1
    WHERE name = $2
      AND event_time BETWEEN $3::timestamptz - interval '10 seconds'
                          AND $3::timestamptz + interval '10 seconds'
      AND picture_url IS NULL
  `;
  try {
    await pool.query(sql, [pictureUrl, name, approxTime]);
  } catch (err) {
    console.error("❌ PostgreSQL updatePicture:", err.message);
  }
}

// Trae los eventos del dia de hoy, mas recientes primero
export async function fetchTodayEvents(limit = 100) {
  const sql = `
    SELECT id, event_time, name, door, status, device_ip, picture_url, local_photo_file
    FROM access_events
    WHERE event_time >= date_trunc('day', NOW())
    ORDER BY event_time DESC
    LIMIT $1
  `;
  try {
    const result = await pool.query(sql, [limit]);
    return result.rows.map((row) => {
      let picture = null;
      if (row.picture_url) {
        picture = `/api/access?photo=1&ip=${row.device_ip}&url=${encodeURIComponent(row.picture_url)}`;
      } else if (row.local_photo_file) {
        picture = `/api/access?localphoto=${row.local_photo_file}`;
      }

      return {
        type: "access_event",
        id: row.id,
        name: row.name,
        door: row.door,
        time: row.event_time.toISOString(),
        status: row.status,
        deviceIp: row.device_ip,
        pictureURL: row.picture_url,
        picture,
      };
    });
  } catch (err) {
    console.error("❌ PostgreSQL fetchToday:", err.message);
    return [];
  }
}