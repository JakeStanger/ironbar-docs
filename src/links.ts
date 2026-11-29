import config from "./config.ts";

/** The version built from the latest commit. */
export const MASTER = config.versions.master;

// see `links` in `config.corn`
const PAGE_ALIASES = config.links.page_aliases;
const FOLDER_FALLBACKS = config.links.folder_fallbacks;

/**
 * Gets a page's path within its version from its ID,
 * eg `v0.19.1/modules/clock` -> `modules/clock`. The home page is `""`.
 */
export function pagePath(id: string, version: string): string {
  const parts = id.split("/").filter((part) => part);
  if (version !== MASTER && parts[0] === version) parts.shift();
  if (parts.at(-1) === "index") parts.pop();

  return parts.join("/");
}

/** Gets the URL for a page path in a version. */
export function pageUrl(version: string, path: string): string {
  return "/" + [version !== MASTER && version, path].filter((p) => p).join("/");
}

const lastSegment = (path: string) => path.split("/").at(-1)!.toLowerCase();

/** Counts the leading path segments two paths share. */
function sharedSegments(a: string, b: string): number {
  const aParts = a.split("/");
  const bParts = b.split("/");

  let count = 0;
  while (count < aParts.length && aParts[count] === bParts[count]) count++;

  return count;
}

/**
 * Finds a page as a path within its version.
 *
 * Tries, in order:
 * 1. The same path.
 * 2. A matching folder fallback.
 *    eg `modules/custom/widgets/box` -> `modules/custom`.
 * 3. A page with the same name elsewhere (where pages may have moved)
 *    eg `guides/compiling` <-> `compiling`.
 * 4. If `useAliases` is set, a page the original was renamed from or to, eg `gtk3-to-gtk4` <-> `gtk4`.
 *
 * Where several pages share a name, eg `modules/custom/label` and `modules/custom/widgets/label`,
 * the one sharing the most of `context` wins, then the shortest.
 *
 * @param pages every page path in the version.
 * @param path the page to find.
 * @param context the path to prefer matches near. Defaults to `path`.
 * @param useAliases whether to use aliases when finding the page.
 */
export function findPage(
  pages: string[],
  path: string,
  { context = path, useAliases = true } = {},
): string | undefined {
  if (pages.includes(path)) return path;
  if (!path) return undefined;

  const name = lastSegment(path);
  const folder = path.split("/").slice(0, -1).join("/");

  const fallback = FOLDER_FALLBACKS[folder];
  const hasFolder = pages.some((page) => page.startsWith(`${folder}/`));

  const candidates =
    fallback && !hasFolder
      ? [fallback]
      : [name, ...(useAliases ? (PAGE_ALIASES[name] ?? []) : [])];

  for (const candidate of candidates) {
    const matches = pages.filter((page) => lastSegment(page) === candidate);
    if (!matches.length) continue;

    return matches.toSorted(
      (a, b) =>
        sharedSegments(b, context) - sharedSegments(a, context) ||
        a.length - b.length,
    )[0];
  }
}
