import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "absen-icnt",
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-12-05",
    workersDev: true,
    domains: ["magang-iconnet.online", "www.magang-iconnet.online"],
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
    },
  }),
});
