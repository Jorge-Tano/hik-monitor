/** @type {import('next').NextConfig} */
const nextConfig = {
  // Permite acceder al dev server desde la IP de red local (no solo localhost),
  // necesario para que el HMR websocket y las fuentes no se bloqueen y la app
  // pueda hidratar correctamente en el navegador.
  allowedDevOrigins: ["172.31.7.173"],
};

export default nextConfig;
