import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    VitePWA({
      registerType: "autoUpdate",
      manifest: {
        name: "Čadca 3D – prechádzateľná mapa",
        short_name: "Čadca 3D",
        description:
          "Prechádzajte sa skutočnou Čadcou v 3D – budovy, ulice, rieka a kopce z dát OpenStreetMap a reálnej výšky terénu.",
        lang: "sk",
        start_url: "/",
        scope: "/",
        display: "standalone",
        orientation: "any",
        background_color: "#0a0a0a",
        theme_color: "#0a0a0a",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
        ],
      },
      workbox: {
        navigateFallback: "/index.html",
        globPatterns: ["**/*.{js,css,html,ico,svg}"],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin &&
              (url.pathname.startsWith("/data/") || url.pathname.startsWith("/models/")),
            handler: "StaleWhileRevalidate",
            options: { cacheName: "cadca-data" },
          },
        ],
      },
    }),
  ],
});
