import config from "./config.ts";

/** The version built from the latest commit. */
export const MASTER = config.versions.master;

const WIKI_URL = config.repo.wiki_url;

// see `links` in `config.corn`
const PAGE_ALIASES = config.links.page_aliases;
const SECTION_ALIASES = config.links.section_aliases;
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

export type LinkResult =
  /** Not a link to another page by name, so it is left as-is. */
  | { kind: "ignored" }
  | { kind: "resolved"; url: string }
  | { kind: "unresolved" };

/**
 * Resolves a wiki-style link,
 * which names a page as the flat GitHub wiki did, eg `(styling-guide)`.
 *
 * Handles relative links with no folder or file extension,
 * and links into the old wiki.
 *
 * @param href the link's URL.
 * @param pages every page path in the version.
 * @param version the version the link is in.
 * @param currentPath the path of the page containing the link,
 *  used to pick between pages with the same name.
 */
export function resolveWikiLink(
  href: string,
  pages: string[],
  version: string,
  currentPath: string,
): LinkResult {
  let target = href;

  if (target.startsWith(WIKI_URL)) {
    target = target.slice(WIKI_URL.length).replace(/^\//, "");
    // the wiki's home page
    if (!target || target.startsWith("#")) target = `home${target}`;
  } else if (
    /^[a-z][a-z\d+.-]*:/i.test(target) ||
    /^[/#.?]/.test(target) ||
    !target
  ) {
    return { kind: "ignored" };
  }

  const [rawName, rawSection] = target.split("#", 2);

  let name: string;
  try {
    name = decodeURIComponent(rawName);
  } catch {
    return { kind: "ignored" };
  }

  // nested paths and files are not wiki page names
  if (name.includes("/") || /\.[a-z\d]+$/i.test(name)) {
    return { kind: "ignored" };
  }

  name = name.trim().toLowerCase().replaceAll(" ", "-");
  let section = rawSection?.toLowerCase();

  if (name === "home") return resolved(version, "", section);

  const options = { context: currentPath };

  let page = findPage(pages, name, { ...options, useAliases: false });

  if (page === undefined && section) {
    const alias = SECTION_ALIASES[`${name}#${section}`];
    if (alias) {
      const [aliasName, aliasSection] = alias.split("#");
      page = findPage(pages, aliasName, options);
      section = aliasSection;
    }
  }

  page ??= findPage(pages, name, options);

  return page === undefined
    ? { kind: "unresolved" }
    : resolved(version, page, section);
}

function resolved(
  version: string,
  path: string,
  section: string | undefined,
): LinkResult {
  return {
    kind: "resolved",
    url: pageUrl(version, path) + (section ? `#${section}` : ""),
  };
}

/**
 * Checks a link for wiki-style references, eg `(styling-guide)`.
 *
 * Where the source can still be fixed (master), the link is left as-is
 * and a warning names the URL it should use.
 * Otherwise, the link is rewritten.
 *
 * @param url the link's URL.
 * @param pages every page path in the version.
 * @param version the version the link is in.
 * @param currentPath the path of the page containing the link.
 * @param options.rewrite whether to rewrite resolved links, rather than warn about them.
 * @param options.warn called with a message for each link needing attention.
 * @param options.source describes where the link is, for warnings.
 * @returns the URL to use.
 */
export function checkWikiLink(
  url: string,
  pages: string[],
  version: string,
  currentPath: string,
  options: { rewrite: boolean; warn: (message: string) => void; source: string },
): string {
  const result = resolveWikiLink(url, pages, version, currentPath);

  switch (result.kind) {
    case "ignored":
      return url;
    case "unresolved":
      options.warn(`Unresolved wiki-style link '${url}' in ${options.source}`);
      return url;
    case "resolved":
      if (options.rewrite) return result.url;

      options.warn(
        `Wiki-style link '${url}' in ${options.source} should be '${result.url}'`,
      );
      return url;
  }
}
