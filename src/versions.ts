import { getCollection } from "astro:content";
import { checkWikiLink, findPage, MASTER, pagePath, pageUrl } from "./links.ts";

export { MASTER, pagePath, pageUrl };

/** Gets all versions, with master first and then newest to oldest */
export async function getVersions(): Promise<string[]> {
  const versions = (await getCollection("schema")).map((entry) => entry.id);

  return versions.toSorted((a, b) => {
    if (a === MASTER) return -1;
    if (b === MASTER) return 1;
    return b.localeCompare(a, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  });
}

/** Gets the latest stable release. */
export async function getStableVersion(): Promise<string | undefined> {
  return (await getVersions()).find((version) => version !== MASTER);
}

/** Each version's page paths, without the version prefix. The home page is `""`. */
type PageIndex = Map<string, string[]>;

let pageIndex: Promise<PageIndex> | undefined;

function getPageIndex(): Promise<PageIndex> {
  pageIndex ??= getCollection("docs").then((docs) => {
    const index: PageIndex = new Map();

    for (const doc of docs) {
      // local pages from `src/content/docs` have no version
      const version = (doc.data as Record<string, any>).version ?? MASTER;
      const path = pagePath(doc.id, version);

      if (!index.has(version)) index.set(version, []);
      index.get(version)!.push(path);
    }

    return index;
  });

  return pageIndex;
}

/**
 * Finds the equivalent of a page in another version, as a path within that version.
 * Falls back to the home page if the page does not exist there. See {@link findPage}.
 */
export async function resolvePage(
  path: string,
  targetVersion: string,
): Promise<{ path: string; exact: boolean }> {
  const pages = await getPages(targetVersion);
  const found = findPage(pages, path);

  return { path: found ?? "", exact: found === path };
}

/** Gets every page path in a version. */
export async function getPages(version: string): Promise<string[]> {
  return (await getPageIndex()).get(version) ?? [];
}

/** Warnings already logged, as the same description can render on many pages. */
const loggedWarnings = new Set<string>();

/**
 * Gets a function which warns about wiki-style links in schema descriptions on a page.
 * Links are left as-is: schema descriptions only render on master,
 * so they should be fixed in the doc comments instead.
 * @param routeId the Starlight route ID of the page.
 * @param version the version of the page.
 */
export async function getLinkChecker(
  routeId: string,
  version: string,
): Promise<(url: string) => string> {
  const pages = await getPages(version);
  const currentPath = pagePath(routeId, version);

  const warn = (message: string) => {
    if (loggedWarnings.has(message)) return;
    loggedWarnings.add(message);
    console.warn(message);
  };

  return (url) =>
    checkWikiLink(url, pages, version, currentPath, {
      rewrite: false,
      warn,
      source: `a schema description on '${routeId}'`,
    });
}

/**
 * Gets the URL of the current page in every version.
 * @param routeId the Starlight route ID of the current page.
 * @param version the version of the current page.
 */
export async function getVersionUrls(
  routeId: string,
  version: string,
): Promise<Record<string, { url: string; exact: boolean }>> {
  const path = pagePath(routeId, version);
  const urls: Record<string, { url: string; exact: boolean }> = {};

  for (const target of await getVersions()) {
    const resolved = await resolvePage(path, target);
    urls[target] = {
      url: pageUrl(target, resolved.path),
      exact: resolved.exact,
    };
  }

  return urls;
}
