import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  // Relative base: the same build works at a domain root or under any
  // subpath (e.g. kuljovsky.dev/mapa/), not only mapa3d.pages.dev/.
  base: "./",
  build: {
    rolldownOptions: {
      output: {
        // Three.js changes rarely; keeping it in its own chunk means app
        // updates don't invalidate ~1 MB of cached vendor code.
        codeSplitting: {
          groups: [
            { name: "three", test: /node_modules[\\/]three[\\/]/, priority: 20 },
          ],
        },
      },
    },
  },
  plugins: [
    VitePWA({
      registerType: "autoUpdate",
      manifest: {
        name: "Čadca 3D – prechádzateľná mapa",
        short_name: "Čadca 3D",
        description:
          "Prechádzajte sa skutočnou Čadcou v 3D – budovy, ulice, rieka a kopce z dát OpenStreetMap a reálnej výšky terénu.",
        lang: "sk",
        start_url: ".",
        scope: ".",
        display: "standalone",
        orientation: "any",
        background_color: "#0a0a0a",
        theme_color: "#0a0a0a",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
        ],
      },
      workbox: {
        navigateFallback: "index.html",
        globPatterns: ["**/*.{js,css,html,ico,svg}"],
        runtimeCaching: [
          {
            // Manifest + manual overlay must never be served stale: they
            // decide which dataset generation the versioned files belong to.
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin &&
              (url.pathname.endsWith("/data/data-manifest.json") ||
                url.pathname.endsWith("/data/custom.json")),
            handler: "NetworkFirst",
            options: {
              cacheName: "cadca-data-manifest",
              networkTimeoutSeconds: 5,
              expiration: { maxEntries: 4, maxAgeSeconds: 60 * 60 * 24 * 30 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            // Generated data URLs carry ?v=<datasetId>, so a new dataset is
            // a new cache entry; old generations expire instead of piling up.
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin &&
              (url.pathname.includes("/data/") || url.pathname.includes("/models/")),
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "cadca-data",
              expiration: { maxEntries: 32, maxAgeSeconds: 60 * 60 * 24 * 30 },
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
      },
    }),
  ],
});
