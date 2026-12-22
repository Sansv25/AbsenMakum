import { bindings, defineConfig, defineWorker, exports } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "absen-icnt",
    entrypoint: "./src/cloudflare-worker.ts",
    compatibilityDate: "2026-12-05",
    workersDev: true,
    domains: ["magang-iconnet.online", "www.magang-iconnet.online"],
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    exports: {
      BotGateDO: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      ASSETS: bindings.assets(),
      BOT_GATE: bindings.durableObject({
        worker: "absen-icnt",
        exportName: "BotGateDO",
      }),
    },
  }),
});
