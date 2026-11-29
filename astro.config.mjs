// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightChangelogs, {
  makeChangelogsSidebarLinks,
} from "starlight-changelogs";
import markdownIntegration from "astro-md-2";
import remarkDirective from "remark-directive";
import { unified } from "@astrojs/markdown-remark";
import fs from "node:fs";

import cloudflare from "@astrojs/cloudflare";

const grammar = JSON.parse(
  fs.readFileSync("./src/assets/corn.tmLanguage.json", "utf8"),
);

const corn = {
  name: "corn",
  scopeName: "source.corn",
  patterns: [],
  id: "corn",

  displayName: "Corn",
  path: "",
  ...grammar,
};

/**
 * `astro-md-2` only reads the legacy top-level markdown plugin lists,
 * so pass it the processor's plugins (incl. Starlight's expressive-code).
 * @returns {import("astro").AstroIntegration}
 */
function markdownComponentIntegration() {
  const integration = markdownIntegration();
  return {
    ...integration,
    hooks: {
      "astro:config:done": (options) => {
        const { processor, ...markdown } = options.config.markdown;
        integration.hooks["astro:config:done"]?.({
          ...options,
          config: {
            ...options.config,
            markdown: { ...markdown, ...processor?.options },
          },
        });
      },
    },
  };
}

// https://astro.build/config
export default defineConfig({
  site: "https://ironb.ar",
  integrations: [
    starlight({
      plugins: [starlightChangelogs()],
      routeMiddleware: "./src/routeMiddleware.ts",
      title: "Ironbar",
      description:
        "Documentation site for Ironbar - a GTK4 bar for Wayland compositors",
      credits: true,
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/jakestanger/ironbar",
        },
      ],
      pagination: true,
      editLink: {
        baseUrl: "https://github.com/jakestanger/ironbar/edit/master",
      },
      components: {
        Banner: "./src/overrides/Banner.astro",
        ThemeSelect: "./src/overrides/ThemeSelect.astro",
      },
      sidebar: [
        {
          label: "Version history",
          items: [
            ...makeChangelogsSidebarLinks([
              {
                type: "recent",
                base: "changelog",
                count: 5,
              },
            ]),
          ],
        },
      ],
      tableOfContents: { maxHeadingLevel: 4 },
      expressiveCode: {
        shiki: {
          langs: [corn],
        },
      },
      customCss: ["./src/styles/global.css"],
    }),
    markdownComponentIntegration(),
  ],

  markdown: {
    processor: unified({
      remarkPlugins: [remarkDirective],
    }),
    shikiConfig: {
      langs: [corn],
    },
  },

  adapter: cloudflare({
    imageService: "compile",
    prerenderEnvironment: "node",
  }),
});
