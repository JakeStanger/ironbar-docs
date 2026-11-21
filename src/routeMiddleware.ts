import { defineRouteMiddleware } from "@astrojs/starlight/route-data";
import {
  aliases,
  type Definition,
  definitions,
  type Property,
  type Schema,
  type Type,
} from "./schema.ts";
import type { APIContext } from "astro";
import {
  capitalise,
  getIpcCommands,
  getModuleProperties,
  type IpcCommand,
  joinIds,
  slugify,
} from "./utils.ts";
import { getCollection, getEntry } from "astro:content";

import type {
  SidebarEntry,
  SidebarGroup,
  SidebarLink,
  // @ts-ignore
} from "@astrojs/starlight/utils/routing/types.ts";
// @ts-ignore
import type { TocItem } from "@astrojs/starlight/utils/generateToC.ts";
import type { HeaderMap } from "./markdown.ts";

type Tree = { [key: string | symbol]: Tree };
const titleKey = Symbol("title");

function addBaseItems(headerMap: HeaderMap): TocItem[] {
  return headerMap.map((node) => ({
    text: node.text,
    slug: node.slug,
    depth: node.depth,
    children: addBaseItems(node.children),
  }));
}

async function addTocItems(
  context: APIContext,
  version: string,
  pageId: string,
) {
  const route = context.locals.starlightRoute;

  const items = route.toc?.items;
  if (!items) return;

  const data = route.entry.data  as Record<string, any>;
  const headerMap = data.headerMap as HeaderMap;
  const typeName = data.typeName as Type;

  const body = route.entry.body;
  if(!body) return;
  // body.matchAll(/<PropertiesDisplay .* typeName="([\w-.]+)" .* heading="([\w-.]+)" \/>/g).forEach(match => {
  //   console.log(match[1], match[2]);
  //   // TODO: We need to get the schema in here somehow
  // })

  // hydrating headers into proper anchor elements
  // causes us to lose their ToC items
  // so we need to re-add them.
  items.push(...addBaseItems(headerMap));

  // older versions use the legacy table format,
  // so there are no generated property headings to link to.
  if (!body.includes("<PropertiesDisplay")) return;

  const parts = pageId.split("/");
  const pageName = parts[parts.length - 1];

  const isIpc = pageName === "ipc";

  let schemaName = "config";
  if (isIpc) schemaName = "ipc";

  const schema: Schema = await getEntry("schema", version)?.then(
    (res) => res.data[schemaName],
  );

  if (!schema) {
    context.logger?.error(
      `failed to fetch schema ${schemaName} for ${version} version`,
    );
    return;
  }

  let structDef = definitions(schema)[typeName];
  if (!structDef && isIpc) {
    const properties = schema.oneOf?.reduce(
      (map, prop) => {
        const key = (prop as Definition).properties.command.const?.toString();
        if (!key) return map;
        map[key] = prop;
        return map;
      },
      {} as Record<string, Property>,
    );

    structDef = { type: "ipc", properties } as Definition;
  } else if (!structDef) {
    structDef = { properties: {} } as Definition;
  }

  const properties = isIpc
    ? getIpcCommands(schema, structDef)
    : getModuleProperties(schema, structDef);

  const configuration = items.find(
    (i) => i.slug === "configuration" || i.slug === "commands",
  );
  if (!configuration) return;

  configuration.children.unshift(
    ...properties.map((property) => {
      const text = isIpc ? (property as IpcCommand).name : (property as string);
      // must match the IDs generated in `PropertyDisplay`
      const slug = slugify(text);

      const children = [];
      if (isIpc) {
        children.push(
          ...(property as IpcCommand).subcommands.map(
            (sc) =>
              ({
                text: sc,
                depth: configuration.depth + 2,
                children: [],
                slug: joinIds(slug, slugify(sc)),
              }) as TocItem,
          ),
        );
      }

      return {
        text,
        depth: configuration.depth + 1,
        children,
        slug,
      };
    }),
  );
}

async function addSidebar(context: APIContext, version: string) {
  let docs;
  try {
    docs = await getCollection(
      "docs",
      (doc) => (doc.data as Record<string, any>).version === version,
    );
  } catch {
    console.error("docs catalog not initialized");
    return;
  }

  const tree: Tree = {};
  docs
    .filter((doc) => doc.data.title !== "Home")
    .map((doc) => ({ id: doc.id, title: doc.data.title }))
    .forEach(({ id, title }) =>
      id
        .split("/")
        .filter((p) => p !== version)
        .reduce(
          (obj, key, i, arr) =>
            (obj[key] =
              obj[key] || (i === arr.length - 1 ? { [titleKey]: title } : {})),
          tree,
        ),
    );

  let currentPath = context.url.pathname;
  if (currentPath.endsWith("/")) {
    currentPath = currentPath.slice(0, currentPath.length - 1);
  }

  const sidebar = context.locals.starlightRoute.sidebar;
  const versionHistory = sidebar.pop();

  for (const node of Object.keys(tree)) {
    addSidebarItem(node, tree[node], sidebar, version, currentPath);
  }

  if (versionHistory) sidebar.push(versionHistory);
}

function addSidebarItem(
  name: string,
  tree: Tree,
  sidebar: SidebarEntry[],
  version: string,
  currentPath: string,
  path: string[] = [],
) {
  if (!tree) return;
  const isLeafNode = Object.keys(tree).length === 0;

  if (isLeafNode) {
    const href =
      "/" +
      [version !== "master" && version, ...path, name]
        .filter((p) => p)
        .join("/")
        .toLowerCase()
        .replace(/index$/, "");

    const entry: SidebarLink = {
      type: "link",
      label: tree[titleKey],
      href,
      attrs: {},
      isCurrent: href === currentPath, // FIXME: Doesn't work in build
    };

    sidebar.push(entry);
  } else {
    const entry: SidebarGroup = {
      type: "group",
      label: capitalise(name.replace("-", " ")),
      entries: [],
    };

    for (const node of Object.keys(tree)) {
      addSidebarItem(node, tree[node], entry.entries, version, currentPath, [
        ...path,
        name,
      ]);
    }

    entry.entries.sort(
      (a: SidebarLink | SidebarGroup, b: SidebarLink | SidebarGroup) => {
        if (a.type === "group" && b.type === "group")
          return a.label.localeCompare(b.label);
        if (a.type === "link" && b.type === "link")
          return a.label.localeCompare(b.label);

        return a.type == "link" ? -1 : 1;
      },
    );

    sidebar.push(entry);
  }
}

export const onRequest = defineRouteMiddleware(async (context) => {
  const route = context.locals.starlightRoute;
  const pageId = route.id;

  const parts = context.url.pathname.split("/").filter((p) => p);

  const maybeVersion = parts[0];
  const isPrevVersion = /^v\d/.test(maybeVersion);
  const version = isPrevVersion ? maybeVersion : "master";

  await addTocItems(context, version, pageId);

  await addSidebar(context, version);

  if (isPrevVersion) {
    route.editUrl = undefined;
  }

  if (route.editUrl) {
    route.editUrl.pathname = route.editUrl.pathname
      .replace("node_modules/.cache/collections/", "")
      .slice(0, -1);
  }

  (context.locals as Record<string, any>).version = version;
});
