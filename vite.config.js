import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // Solo el feed de Academia (GET de solo lectura) se proxya a producción en dev --
      // las demás /api (send-push, delete-user) NUNCA: escribirían en vivo desde local.
      "/api/academy-calendar": "https://club-pickleball.vercel.app",
    },
  },
});
