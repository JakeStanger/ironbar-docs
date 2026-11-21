import { defineCollection } from "astro:content";
import { docsSchema } from "@astrojs/starlight/schema";
import { changelogsLoader } from "starlight-changelogs/loader";
import type { Loader, LoaderContext } from "astro/loaders";
import { mkdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { processPage } from "./markdown.ts";
import { aliases, type Schema, type SchemaData, type Type } from "./schema.ts";
import type { DataEntry } from "astro/content/config";
import type { ContentEntryType } from "astro";
import { pathToFileURL } from "node:url";
import path from "node:path";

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

const ignoredFiles = ["docs/_Sidebar.md"];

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

async function getFilesRecursive(
  directory: GitHubDirectory,
  version: string,
  context: LoaderContext,
  visitedIds: Set<string>,
) {
  if (!directory.entries) return;

  for (const obj of directory.entries) {
    if (isFile(obj.object)) {
      if (!obj.name.endsWith(".md")) continue;
      if (ignoredFiles.includes(obj.path)) continue;

      if (version !== "master") obj.path = `${version}/${obj.path}`;

      const id = obj.path
        .toLowerCase()
        .replace("docs/", "")
        .replace("home.md", "index.md")
        .replace(/\.md$/, "")
        .replaceAll(" ", "-");

      visitedIds.add(id);

      context.logger.debug(obj.path + " | " + id);

      const title = obj.name.replace(".md", "");

      const isWidget = obj.path.includes("custom/widgets");
      const suffix = isWidget ? "Widget" : "Module";

      let typeName = `${title}${suffix}` as Type;
      if (typeName in aliases)
        typeName = aliases[typeName as keyof typeof aliases];

      const content = await processPage(obj.object.text, title, typeName);

      const mdString = content.markdown;

      const filePath = path.join(
        "node_modules",
        ".cache",
        "collections",
        obj.path + "x",
      );

      // anything added to the entry data must be included here,
      // otherwise cached entries will be reused with stale data.
      const digest = context.generateDigest({
        id,
        filePath,
        body: mdString,
        typeName,
        headerMap: content.headerMap,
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
      parsedData.typeName = typeName;
      parsedData.headerMap = content.headerMap;

      if (version !== "master") {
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

      // async function onChange(path: string) {
      //   const root = fileURLToPath(context.config.root);
      //   path = relative(root, path);
      //
      //   if (!(path.startsWith("cache/") && path.endsWith(".mdx"))) return;
      //
      //   console.log('CHANGE', path);
      // }
      //
      // // TODO: Handle file change events
      // context.watcher?.on('add', onChange);
      // context.watcher?.on('change', onChange);
      // context.watcher?.on('unlink', () => {});

      const updated = context.store.set({
        ...dataEntry,
        digest,
        deferredRender: true,
      });

      // ensure the module is re-imported when the digest matches,
      // as `store.set` skips this when it does.
      // this avoids `UnknownContentCollectionError`.
      if (!updated) context.store.addModuleImport(filePath);
    } else await getFilesRecursive(obj.object, version, context, visitedIds);
  }
}

async function getGraphqlData<TReq, TRes>(
  context: LoaderContext,
  queryFile: string,
  variables: TReq,
): Promise<TRes | undefined> {
  const ENDPOINT = "https://api.github.com/graphql";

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
  const versions = await getGraphqlData<
    TagsRequest,
    { repository: { refs: GithubRefs } }
  >(context, "tags", {
    owner: "JakeStanger",
    name: "ironbar",
    top: 5,
  }).then((r) => r?.repository.refs.nodes.map((n) => n.name));

  if (!versions) {
    context.logger.error("failed to fetch versions");
    return [];
  }

  // latest first
  versions.reverse();

  return ["master", ...versions];
}

function ironbarDocsLoader(): Loader {
  if (!import.meta.env.GITHUB_TOKEN) {
    throw new Error("Missing GITHUB_TOKEN");
  }

  return {
    name: "ironbar-docs-loader",
    load: async (context) => {
      const versions = await getVersions(context);

      let visitedIds = new Set<string>();

      for (const version of versions) {
        // TODO: remove once merged
        let reqVersion = version === "master" ? "docs/starlight" : version;

        const data = await getGraphqlData<
          FilesRequest,
          { repository: { object: GitHubDirectory } }
        >(context, "files", {
          owner: "JakeStanger",
          name: "ironbar",
          object: `${reqVersion}:docs`,
        });

        if (!data) continue;

        await getFilesRecursive(
          data.repository.object,
          version,
          context,
          visitedIds,
        );
      }

      // handle deleted files
      for (const key of context.store.keys()) {
        context.logger.info(key);
        if (!visitedIds.has(key)) {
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
          if (import.meta.env.IRONBAR_SCHEMA_FILE && tag === "master") {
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

          const file = tag === "master" ? "schema.json" : `schema-${tag}.json`;
          const ipcFile =
            tag === "master" ? "schema-ipc.json" : `schema-ipc-${tag}.json`;

          const url = `https://f.ironb.ar/${file}`;
          const ipcUrl = `https://f.ironb.ar/${ipcFile}`;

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
            const body = await ipcRes.text().catch(() => "<unreadable body>");
            context.logger.error(
              `Failed to load ipc schema for ${tag}: [${ipcRes.status}] ${body}`,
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
    },
  };
}

export const collections = {
  docs: defineCollection({ loader: ironbarDocsLoader(), schema: docsSchema() }),
  schema: defineCollection({ loader: schemaLoader() }),
  // versions: defineCollection({ loader: docsVersionsLoader() }),
  changelogs: defineCollection({
    loader: changelogsLoader([
      {
        base: "changelog",
        provider: "github",
        owner: "JakeStanger",
        repo: "ironbar",
      },
    ]),
  }),
};
