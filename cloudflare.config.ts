import { defineConfig } from "cf/config";

// the Astro adapter supplies the entrypoint and `ASSETS` binding.
// don't set an entrypoint here, as `cf previews deploy <directory>` rejects it.
export default defineConfig({
  worker: {
    name: "ironbar-docs",
    compatibilityDate: "2026-05-27",
    compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
    observability: { enabled: true },
    domains: [
      "ironb.ar",
      // serves previews at `<preview-name>.dev.ironb.ar`.
      // kept off the apex so its wildcard doesn't swallow other subdomains (eg `f.ironb.ar`)
      { hostname: "dev.ironb.ar", production: false, previews: true },
    ],
  },
});
