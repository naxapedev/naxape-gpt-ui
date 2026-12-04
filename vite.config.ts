import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base: "/gpt-std/",
  plugins: [tailwindcss(), react()],
  server: {
    port: 5178,
    host: true,
    allowedHosts: ["app.texloud.com"],
  },
});
