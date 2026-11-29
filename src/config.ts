/**
 * Site configuration, loaded from `config.corn`.
 *
 * This is parsed once and validated on import,
 * so a mistake in the file fails the build with a clear error.
 */
import { parse } from "@cornjs/parser";
import { z } from "astro/zod";
import source from "./config.corn?raw";

const stringMap = z.record(z.string(), z.string());

const configSchema = z.object({
  repo: z.object({
    owner: z.string(),
    name: z.string(),
    master_docs_ref: z.string(),
    wiki_url: z.url(),
  }),
  versions: z.object({
    master: z.string(),
    release_count: z.number().int().positive(),
  }),
  urls: z.object({
    github_graphql: z.url(),
    schema_host: z.url(),
    protocol_support: z.url(),
  }),
  loader: z.object({
    ignored_files: z.array(z.string()),
    cache_dir: z.string(),
  }),
  schema: z.object({
    type_aliases: stringMap,
    default_overrides: stringMap,
    common_types: z.array(z.string()),
    ignored_types: z.array(z.string()),
  }),
  markdown: z.object({
    profiles_id: z.string(),
    asides: z.record(
      z.string(),
      z.object({ type: z.string(), title: z.string().optional() }),
    ),
    badge_links: z.object({
      dynamic_string: z.string(),
      arrays: z.string(),
      enums: z.string(),
    }),
  }),
  links: z.object({
    page_aliases: z.record(z.string(), z.array(z.string())),
    section_aliases: stringMap,
    folder_fallbacks: stringMap,
  }),
});

export type Config = z.infer<typeof configSchema>;

function loadConfig(): Config {
  const result = parse(source);
  if (!result.ok) {
    throw new Error(`Failed to parse src/config.corn: ${String(result.error)}`);
  }

  const config = configSchema.safeParse(result.value);
  if (!config.success) {
    throw new Error(`Invalid src/config.corn: ${config.error.message}`);
  }

  return config.data;
}

const config = loadConfig();

export default config;
