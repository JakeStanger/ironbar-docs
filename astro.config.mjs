import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightChangelogs, {
  makeChangelogsSidebarLinks,
} from "starlight-changelogs";
import markdownIntegration from "astro-md-2";
import remarkDirective from "remark-directive";
import { unified } from "@astrojs/markdown-remark";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import cloudflare from "@astrojs/cloudflare";
import remarkGemoji from "remark-gemoji";
import rehypeExternalLinks from "rehype-external-links";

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

// Starlight only processes markdown inside the docs directory.
// The file does not need to exist.
const DOCS_PATH = fileURLToPath(
  new URL("./src/content/docs/schema.md", import.meta.url),
);

/**
 * `astro-md-2` uses its own module's path for the file,
 * so use a docs path while Starlight renders asides.
 * @param {import("@astrojs/markdown-remark").RemarkPlugins} plugins
 * @returns {import("@astrojs/markdown-remark").RemarkPlugins}
 */
function withDocsPath(plugins = []) {
  return [
    () => (_, file) => {
      file.data.realPath = file.path;
      file.path = DOCS_PATH;
    },
    ...plugins,
    () => (_, file) => {
      file.path = /** @type {string} */ (file.data.realPath);
    },
  ];
}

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
            markdown: {
              ...markdown,
              ...processor?.options,
              remarkPlugins: withDocsPath(processor?.options.remarkPlugins),
            },
          },
        });
      },
    },
  };
}

// `import.meta.env` only holds public variables while the config loads,
// so read private ones from `process.env`.
function plugins() {
  const plugins = [];

  if (process.env.INCLUDE_VERSIONS !== "false") {
    plugins.push(starlightChangelogs());
  }

  return plugins;
}

function sidebar() {
  const sidebar = [];

  if (process.env.INCLUDE_VERSIONS !== "false") {
    sidebar.push({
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
    });
  }

  return sidebar;
}

export default defineConfig({
  site: "https://ironb.ar",
  integrations: [
    starlight({
      plugins: plugins(),
      routeMiddleware: "./src/routeMiddleware.ts",
      title: "Ironbar",
      description:
        "Documentation site for Ironbar - a GTK4 bar for Wayland compositors",
      credits: true,
      defaultLocale: 'en',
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
      sidebar: sidebar(),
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
      remarkPlugins: [remarkDirective, remarkGemoji],
      rehypePlugins: [
        [
          rehypeExternalLinks,
          {
            target: "_blank",
            rel: ["noopener", "noreferrer"],
            content: { type: "text", value: "\uD83D\uDD17" },
          },
        ],
      ],
    }),
    shikiConfig: {
      langs: [corn],
    },
  },

  // the site has no use for sessions. without this, the adapter adds a `SESSION` KV binding
  // with no namespace ID, which the site would then need provisioned.
  session: false,

  adapter: cloudflare({
    imageService: "compile",
    prerenderEnvironment: "node",
  }),
});
