import { AlarmPanel } from "./src/lib/alarmPanel.js";

const panel = new AlarmPanel("172.31.7.126", "2callvzla@gmail.com", "Th#J115;");

console.log("Iniciando sesion...");
await panel.login();
console.log("Login OK, cookie:", panel.cookie);

console.log("\nEstado de zonas:");
console.log(JSON.stringify(await panel.getZonesStatus(), null, 2));

console.log("\nEstado de armado:");
console.log(JSON.stringify(await panel.getSubSystems(), null, 2));