import { defineCollection } from "astro:content";
import { docsSchema, i18nSchema } from "@astrojs/starlight/schema";
import { z } from "astro/zod";
import type { Loader, LoaderContext } from "astro/loaders";
import { mkdirSync, readFileSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { processPage } from "./markdown.ts";
import { aliases, type Schema, type SchemaData, type Type } from "./schema.ts";
import type { DataEntry } from "astro/content/config";
import type { ContentEntryType } from "astro";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { docsLoader, i18nLoader } from "@astrojs/starlight/loaders";
import { checkWikiLink, MASTER, pagePath } from "./links.ts";
import siteConfig from "./config.ts";

interface FilesRequest {
  owner: string;
  name: string;
  object: string;
}

interface TagsRequest {
  owner: string;
  name: string;
  top: number;
}

interface ErrorResponse {
  message: string;
  documentation_url: string;
  status: string;
}

interface GraphQlResponse<T> {
  errors?: GraphQlError[];
  data: T;
}

interface GraphQlError {
  path: string[];
  message: string;
}

interface GitHubObject {
  name: string;
  path: string;
  object: GitHubDirectory | GitHubFile;
}

interface GitHubDirectory {
  entries: GitHubObject[];
}

interface GitHubFile {
  id: string;
  isTruncated: boolean;
  text: string;
}

interface GithubRefs {
  nodes: {
    name: string;
  }[];
}

const ignoredFiles = siteConfig.loader.ignored_files;

/** Where pages fetched from the Ironbar repo are written to disk. */
const REMOTE_CACHE_DIR = path.join(...siteConfig.loader.cache_dir.split("/"));

type DataStore = LoaderContext["store"];

/**
 * Checks whether an entry was created from the Ironbar repo,
 * rather than by Starlight's loader from `src/content/docs`.
 */
function isRemoteEntry(entry: ReturnType<DataStore["get"]>): boolean {
  return !!entry?.filePath?.startsWith(REMOTE_CACHE_DIR);
}

function isFile(obj: GitHubFile | GitHubDirectory): obj is GitHubFile {
  return !!(obj as GitHubFile).id;
}

function isErrorResponse(
  res: ErrorResponse | GraphQlResponse<unknown>,
): res is ErrorResponse {
  return (
    !!(res as ErrorResponse).status &&
    parseInt((res as ErrorResponse).status) >= 400
  );
}

/**
 * Gets the ID for a page from its path in the repo,
 * eg `docs/guides/Styling guide.md` -> `guides/styling-guide`.
 */
function getDocId(repoPath: string, version: string): string {
  const prefixed = version === MASTER ? repoPath : `${version}/${repoPath}`;

  return (
    prefixed
      .toLowerCase()
      .replace("docs/", "")
      .replace("home.md", "index.md")
      .replace(/\.md$/, "")
      // match Starlight, which serves `foo/index` at `foo`
      .replace(/\/index$/, "")
      .replaceAll(" ", "-")
  );
}

/** Gets the path of every page in a docs directory, within its version. */
function getPagePaths(directory: GitHubDirectory, version: string): string[] {
  return (directory.entries ?? []).flatMap((obj) => {
    if (!isFile(obj.object)) return getPagePaths(obj.object, version);
    if (!obj.name.endsWith(".md") || ignoredFiles.includes(obj.path)) return [];

    return [pagePath(getDocId(obj.path, version), version)];
  });
}

/**
 * Loads every page in a docs directory into the store.
 * @param pages every page path in the version, used to resolve links.
 */
async function getFilesRecursive(
  directory: GitHubDirectory,
  version: string,
  context: LoaderContext,
  visitedIds: Set<string>,
  pages: string[],
) {
  if (!directory.entries) return;

  const order = [];
  const orderFile = directory.entries.find((obj) => obj.name === ".order");
  if (orderFile && isFile(orderFile.object)) {
    order.push(...orderFile.object.text.split("\n"));
  }

  for (const obj of directory.entries) {
    if (isFile(obj.object)) {
      if (!obj.name.endsWith(".md")) continue;
      if (ignoredFiles.includes(obj.path)) continue;

      const id = getDocId(obj.path, version);
      if (version !== MASTER) obj.path = `${version}/${obj.path}`;

      if (visitedIds.has(id)) continue;
      visitedIds.add(id);

      // pages in `src/content/docs` take precedence
      const existing = context.store.get(id);
      if (existing && !isRemoteEntry(existing)) continue;

      context.logger.debug(obj.path + " | " + id);

      const title = obj.name.replace(".md", "");

      const isWidget = obj.path.includes("custom/widgets/");
      const suffix = isWidget ? "Widget" : "Module";

      let typeName = `${title}${suffix}` as Type;
      if (typeName in aliases)
        typeName = aliases[typeName as keyof typeof aliases];

      const currentPath = pagePath(id, version);

      const content = await processPage(
        obj.object.text,
        title,
        typeName,
        context.logger,
        // versioned docs are frozen, so can only be fixed here
        (url) =>
          checkWikiLink(url, pages, version, currentPath, {
            rewrite: version !== MASTER,
            warn: (message) => context.logger.warn(message),
            source: `'${id}'`,
          }),
      );

      const mdString = content.markdown;

      const filePath = path.join(REMOTE_CACHE_DIR, obj.path + "x");

      // anything added to the entry data must be included here,
      // otherwise cached entries will be reused with stale data.
      const digest = context.generateDigest({
        id,
        filePath,
        body: mdString,
        headerMap: content.headerMap,
        propertyBlocks: content.propertyBlocks,
      });

      // cache file in project `cache` folder
      // as mdx requires deferred rendering
      mkdirSync(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, mdString);

      // `entryTypes` is marked internal
      const entryType: ContentEntryType = (
        context as unknown as { entryTypes: Map<string, ContentEntryType> }
      ).entryTypes.get(".mdx")!;

      if (!entryType)
        throw new Error(
          "MDX entry type not found — is @astrojs/mdx installed?",
        );

      const { body, data } = await entryType.getEntryInfo({
        contents: mdString,
        fileUrl: pathToFileURL(filePath),
      });

      const parsedData = await context.parseData({ id, filePath, data });
      parsedData.version = version;
      parsedData.headerMap = content.headerMap;
      parsedData.propertyBlocks = content.propertyBlocks;
      parsedData.order = order.indexOf(title) + 1 || Number.MAX_SAFE_INTEGER;

      if (version !== MASTER) {
        parsedData.pagefind = false;
        parsedData.editUrl = false;
      }

      const dataEntry: DataEntry = {
        id,
        filePath,
        data: parsedData,
        body,
      };

      context.watcher?.add(filePath);

      const updated = context.store.set({
        ...dataEntry,
        digest,
        deferredRender: true,
      });

      // ensure the module is re-imported when the digest matches,
      // as `store.set` skips this when it does.
      // this avoids `UnknownContentCollectionError`.
      if (!updated) context.store.addModuleImport(filePath);
    } else {
      await getFilesRecursive(obj.object, version, context, visitedIds, pages);
    }
  }
}

async function getGraphqlData<TReq, TRes>(
  context: LoaderContext,
  queryFile: string,
  variables: TReq,
): Promise<TRes | undefined> {
  const ENDPOINT = siteConfig.urls.github_graphql;

  if (!import.meta.env.GITHUB_TOKEN) {
    throw new Error("Missing GITHUB_TOKEN");
  }

  const query = readFileSync(`src/assets/${queryFile}.graphql`, "utf-8");

  const data = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      authorization: `Bearer ${import.meta.env.GITHUB_TOKEN}`,
    },
    body: JSON.stringify({
      query,
      variables,
    }),
  }).then(async (r) => {
    if (r.ok) return (await r.json()) as GraphQlResponse<TRes>;
    return (await r.json()) as ErrorResponse;
  });

  if (isErrorResponse(data)) {
    throw new Error(`GraphQL request failed: ${data.message}`);
  }

  if (data.errors) {
    for (const error of data.errors) context.logger.error(error.message);
    throw new Error(
      `GraphQL request failed: ${data.errors.map((e) => e.message).join(", ")}`,
    );
  }

  return data.data;
}

async function getVersions(context: LoaderContext): Promise<string[]> {
  // only `false` disables versions, so production builds include them by default
  if (import.meta.env.INCLUDE_VERSIONS === "false") {
    return [MASTER];
  }

  const versions = await getGraphqlData<
    TagsRequest,
    { repository: { refs: GithubRefs } }
  >(context, "tags", {
    owner: siteConfig.repo.owner,
    name: siteConfig.repo.name,
    top: siteConfig.versions.release_count,
  }).then((r) => r?.repository.refs.nodes.map((n) => n.name));

  if (!versions) {
    context.logger.error("failed to fetch versions");
    return [];
  }

  // latest first
  versions.reverse();

  return [MASTER, ...versions];
}

/**
 * Reads a local docs directory into the same structure returned by GitHub.
 * @param dir the directory on disk
 * @param repoPath the path to the directory, relative to the repo root
 */
async function readDirectory(
  dir: string,
  repoPath: string,
): Promise<GitHubDirectory> {
  const entries: GitHubObject[] = [];

  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const { name } = entry;
    const diskPath = path.join(dir, name);
    const objPath = `${repoPath}/${name}`;

    if (entry.isDirectory()) {
      const object = await readDirectory(diskPath, objPath);
      entries.push({ name, path: objPath, object });
    } else if (name.endsWith(".md") || name === ".order") {
      const text = await readFile(diskPath, "utf-8");
      entries.push({
        name,
        path: objPath,
        object: { id: objPath, isTruncated: false, text },
      });
    }
  }

  // match git's tree order, as this affects the sidebar.
  // directories are sorted as though they have a trailing slash.
  const sortKey = ({ name, object }: GitHubObject) =>
    Buffer.from(isFile(object) ? name : `${name}/`);
  entries.sort((a, b) => Buffer.compare(sortKey(a), sortKey(b)));

  return { entries };
}

async function getDocsDirectory(
  context: LoaderContext,
  version: string,
): Promise<GitHubDirectory | undefined> {
  // allow loading from disk for easier debugging
  if (import.meta.env.IRONBAR_DOCS_DIR && version === MASTER) {
    return readDirectory(import.meta.env.IRONBAR_DOCS_DIR, "docs");
  }

  const reqVersion = version === MASTER ? siteConfig.repo.master_docs_ref : version;

  const data = await getGraphqlData<
    FilesRequest,
    { repository: { object: GitHubDirectory | null } }
  >(context, "files", {
    owner: siteConfig.repo.owner,
    name: siteConfig.repo.name,
    object: `${reqVersion}:docs`,
  });

  if (data && !data.repository.object) {
    throw new Error(`Docs directory not found for ${version}`);
  }

  return data?.repository.object ?? undefined;
}

function ironbarDocsLoader(): Loader {
  // use default loader to include content from this repo
  const baseLoader = docsLoader();

  if (!import.meta.env.GITHUB_TOKEN) {
    throw new Error("Missing GITHUB_TOKEN");
  }

  return {
    name: "ironbar-docs-loader",
    load: async (context) => {
      // Starlight's loader deletes every entry it did not load itself,
      // which includes the remote pages.
      // Those are cleaned up below instead.
      await baseLoader.load({
        ...context,
        store: {
          ...context.store,
          delete: (key) => {
            if (!isRemoteEntry(context.store.get(key)))
              context.store.delete(key);
          },
        },
      });

      // pages from `src/content/docs`, which only exist on master
      const localPages = context.store
        .keys()
        .filter((key) => !isRemoteEntry(context.store.get(key)))
        .map((key) => pagePath(key, MASTER));

      const versions = await getVersions(context);

      let visitedIds = new Set<string>();

      for (const version of versions) {
        const directory = await getDocsDirectory(context, version);

        if (!directory) continue;

        // all pages must be known up front to resolve links between them
        const pages = getPagePaths(directory, version);
        if (version === MASTER) pages.push(...localPages);

        await getFilesRecursive(directory, version, context, visitedIds, pages);
      }

      // handle deleted files.
      // local pages are handled by Starlight's loader.
      for (const key of context.store.keys()) {
        if (isRemoteEntry(context.store.get(key)) && !visitedIds.has(key)) {
          context.store.delete(key);
        }
      }
    },
  };
}

function schemaLoader(): Loader {
  return {
    name: "ironbar-schema-loader",
    load: async (context) => {
      const versions = await getVersions(context);

      context.logger.info(`Got versions: [${versions.join(", ")}]`);

      const schemas: SchemaData[] = await Promise.all(
        versions.map(async (tag) => {
          // allow loading from file for easier debugging
          if (import.meta.env.IRONBAR_SCHEMA_FILE && tag === MASTER) {
            const file = readFileSync(
              import.meta.env.IRONBAR_SCHEMA_FILE,
              "utf-8",
            );

            const ipcFile = readFileSync(
              import.meta.env.IRONBAR_SCHEMA_FILE.replace(
                "schema.json",
                "schema-ipc.json",
              ),
              "utf-8",
            );

            return {
              config: JSON.parse(file),
              ipc: JSON.parse(ipcFile),
            };
          }

          const file = tag === MASTER ? "schema.json" : `schema-${tag}.json`;
          const ipcFile =
            tag === MASTER ? "schema-ipc.json" : `schema-ipc-${tag}.json`;

          const url = `${siteConfig.urls.schema_host}/${file}`;
          const ipcUrl = `${siteConfig.urls.schema_host}/${ipcFile}`;

          const configRes = await fetch(url, {
            headers: { accept: "application/json" },
          });

          let config: Schema | undefined;
          if (configRes.ok) {
            config = await configRes.json();
          } else {
            const body = await configRes
              .text()
              .catch(() => "<unreadable body>");

            throw new Error(
              `Failed to load schema for ${tag}: [${configRes.status}] ${body}`,
            );
          }

          const ipcRes = await fetch(ipcUrl, {
            headers: { accept: "application/json" },
          });

          let ipc: Schema | undefined;
          if (ipcRes.ok) {
            ipc = await ipcRes.json();
          } else {
            context.logger.error(
              `Failed to load ipc schema for ${tag}: [${ipcRes.status}]`,
            );
          }

          return { config, ipc };
        }),
      );

      for (let i = 0; i < versions.length; i++) {
        const schema = schemas[i];
        const version = versions[i];

        context.logger.info(`Loaded schema for ${version}`);

        context.store.set({
          id: version,
          data: {
            ...schema,
          },
        });
      }

      // remove versions which are no longer built,
      // eg old releases, or all of them when `INCLUDE_VERSIONS=false`
      for (const key of context.store.keys()) {
        if (!versions.includes(key)) context.store.delete(key);
      }
    },
  };
}

const PROTOCOLS_URL = siteConfig.urls.protocol_support;

const protocolSupportSchema = z.object({
  compositors: z.array(z.object({ id: z.string(), name: z.string() })),
  protocols: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      supportSum: z
        .record(z.string(), z.enum(["full", "partial"]))
        .nullish()
        .transform((support) => support ?? {}),
    }),
  ),
});

/**
 * Loads which compositors support each Wayland protocol
 * from the `wayland-protocols-table` project:
 *
 * <https://absurdlysuspicious.github.io/wayland-protocols-table/>
 *
 * This is stored as a single `data` entry.
 * If the fetch fails, the previously stored data is kept.
 */
function protocolsLoader(): Loader {
  return {
    name: "wayland-protocols-loader",
    load: async (context) => {
      let json: unknown;
      try {
        const res = await fetch(PROTOCOLS_URL, {
          headers: { accept: "application/json" },
        });
        if (!res.ok) throw new Error(`[${res.status}]`);

        json = await res.json();
      } catch (err) {
        context.logger.error(
          `Failed to load protocol support data: ${(err as Error).message}`,
        );
        return;
      }

      const data = await context.parseData({
        id: "data",
        data: json as Record<string, unknown>,
      });

      context.store.set({
        id: "data",
        data,
        digest: context.generateDigest(data),
      });
    },
  };
}

export const collections = {
  docs: defineCollection({
    loader: ironbarDocsLoader(),
    schema: docsSchema({
      extend: z.object({
        required_compositors: z.array(z.string()).optional(),
        required_protocols: z.array(z.string()).optional(),
        required_services: z.array(z.string()).optional(),
      }),
    }),
  }),
  // Starlight always reads this for UI string overrides, and warns if it is not defined
  i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),
  schema: defineCollection({ loader: schemaLoader() }),
  protocols: defineCollection({
    loader: protocolsLoader(),
    schema: protocolSupportSchema,
  }),
};

if(import.meta.env.INCLUDE_VERSIONS !== "false") {
  // imported here as the loader needs the plugin's virtual config,
  // and the plugin is not loaded when versions are disabled
  const { changelogsLoader } = await import("starlight-changelogs/loader");

  // @ts-ignore
  collections.changelogs = defineCollection({
    loader: changelogsLoader([
      {
        base: "changelog",
        provider: "github",
        owner: siteConfig.repo.owner,
        repo: siteConfig.repo.name,
        token: import.meta.env.GITHUB_TOKEN,
      },
    ]),
  });
}