import { remark } from "remark";
import remarkMdx from "remark-mdx";
import { type Action, SKIP, visit } from "unist-util-visit";
import GithubSlugger from "github-slugger";
import type { Node, Parent, Literal } from "unist";
import remarkDirective from "remark-directive";
import { type HeaderDepth, MAX_HEADER_DEPTH } from "./utils.ts";
import type { SchemaData } from "./schema.ts";
import config from "./config.ts";
import type { AstroIntegrationLogger } from "astro";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

type ParserMode = "markdown" | "exampleText" | "styling";

interface RustDocMarkdownResult {
  markdown: string;
  exampleText: string;
  example: string;
  styling: string;
}

const rustDocProcessor = remark().use(remarkDirective);
type RustDocRoot = Parameters<typeof rustDocProcessor.stringify>[0];

/**
 * Splits a rustdoc description into its main markdown,
 * the `# Example` section and the `# Styling` section.
 *
 * Headings in the main markdown are nested under `depth`,
 * and GitHub alerts are converted into Starlight asides.
 *
 * @param markdown the rustdoc description or page to split.
 * @param depth the header depth to nest headings in the main markdown.
 * @param context identifies the description in warnings, eg the property's heading ID.
 * @param rewriteLink called with the URL of each link, returning the URL to use.
 *   Used to check for wiki-style links.
 */
export function processRustDocMarkdown(
  markdown: string | undefined,
  depth: HeaderDepth,
  context?: string,
  rewriteLink?: (url: string) => string,
): RustDocMarkdownResult {
  const result = {
    markdown: "",
    exampleText: "",
    example: "",
    styling: "",
  };

  if (!markdown) return result;

  markdown = markdown
    .split("\n")
    .filter((line) => line !== "<br>")
    .join("\n");

  const tree = rustDocProcessor.parse(markdown);

  validateJsonBlocks(tree, context);

  if (rewriteLink) {
    visit(tree, ["link", "definition"], (node) => {
      const link = node as Link;
      link.url = rewriteLink(link.url);
    });
  }

  const markdownNodes: Node[] = [];
  const exampleText: string[] = [];
  const styling: string[] = [];

  let mode: ParserMode = "markdown";

  for (const node of tree.children as Node[]) {
    if (node.type === "heading" && (node as Heading).depth === 1) {
      const headingText = text(node);

      if (headingText.startsWith("Example")) {
        mode = "exampleText";
        continue;
      }

      if (headingText.startsWith("Styling")) {
        mode = "styling";
        continue;
      }
    }

    switch (mode) {
      case "markdown":
        markdownNodes.push(transformRustDocNode(node, depth));
        break;
      case "exampleText":
        if (node.type === "code" && (node as Code).lang === "corn") {
          result.example = (node as Code).value as string;
          mode = "markdown";
          break;
        }

        exampleText.push(source(markdown, node));
        break;
      case "styling": // for now we assume styling to be the last section
        styling.push(source(markdown, node));
        break;
    }
  }

  result.markdown = rustDocProcessor
    .stringify({ type: "root", children: markdownNodes } as RustDocRoot)
    .trim();
  result.exampleText = exampleText.join("\n\n");
  result.example = result.example.trim();
  result.styling = styling.join("\n\n").trim();

  return result;
}

/**
 * Nests headings under `depth`, falling back to bold text past the max depth,
 * and converts GitHub alerts into container directives.
 */
function transformRustDocNode(node: Node, depth: HeaderDepth): Node {
  if (node.type === "heading") {
    const heading = node as Heading;

    if (heading.depth + depth > MAX_HEADER_DEPTH) {
      return {
        type: "paragraph",
        children: [{ type: "strong", children: heading.children } as Node],
      } as Parent;
    }

    heading.depth += depth;
    return heading;
  }

  if (node.type === "blockquote") {
    const blockQuote = node as Parent;

    const alertMatch = /^\[!(\w+)]\s*/.exec(text(blockQuote));
    if (!alertMatch) return blockQuote;

    const { type, title } = ASIDE_MAP[alertMatch[1]] ?? ASIDE_MAP.NOTE;

    replaceText(blockQuote, alertMatch[0], "");

    // the alert marker is often on its own line
    const children = [...blockQuote.children];
    if (children[0]?.type === "paragraph" && !text(children[0]).trim()) {
      children.shift();
    }

    if (title) {
      children.unshift({
        type: "paragraph",
        data: { directiveLabel: true },
        children: [{ type: "text", value: title } as Node],
      } as Parent);
    }

    return {
      type: "containerDirective",
      name: type,
      attributes: {},
      children,
    } as Parent;
  }

  return node;
}

/** Warns about any `json` code blocks which do not contain valid JSON. */
function validateJsonBlocks(tree: Node, context = "<unknown>") {
  visit(tree, "code", (node) => {
    const code = node as Code;
    if (code.lang !== "json") return;

    try {
      JSON.parse(code.value as string);
    } catch (err) {
      console.error(
        `Invalid JSON example in '${context}': ${(err as Error).message}`,
      );
    }
  });
}

/** Gets the original source text for a node. */
function source(markdown: string, node: Node): string {
  return markdown.slice(node.position?.start.offset, node.position?.end.offset);
}

const IMPORTS = `
import AnchorHeading from '@astrojs/starlight/components/AnchorHeading.astro';
import { Aside } from '@astrojs/starlight/components';
import PropertiesDisplay from "@components/PropertiesDisplay.astro";
import ConfigBlock from "@components/ConfigBlock.astro";
`;

/**
 * Finds the frontmatter block at the very start of a document.
 * Returns its raw YAML, and the offset at which the body begins.
 */
function findFrontmatter(
  markdown: string,
): { yaml: string; bodyStart: number } | undefined {
  const lines = markdown.split("\n");
  const isDelimiter = (line: string) => line.trimEnd() === "---";

  if (!isDelimiter(lines[0])) return;

  const end = lines.findIndex((line, i) => i > 0 && isDelimiter(line));
  if (end === -1) return;

  const header = lines.slice(0, end + 1).join("\n");

  return {
    yaml: lines.slice(1, end).join("\n"),
    // skip the newline after the closing delimiter
    bodyStart: header.length + 1,
  };
}

/**
 * Splits a document into its parsed frontmatter and the remaining body.
 * If there is no frontmatter, an empty object is returned.
 */
function splitFrontmatter(markdown: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const block = findFrontmatter(markdown);
  if (!block) return { frontmatter: {}, body: markdown };

  const parsed = parseYaml(block.yaml) ?? {};
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Frontmatter must be a YAML mapping");
  }

  return {
    frontmatter: parsed as Record<string, unknown>,
    body: markdown.slice(block.bodyStart),
  };
}

/**
 * Adds a frontmatter block to the start of the document.
 * The generated title is used unless the source frontmatter sets its own.
 */
function addFrontmatter(
  title: string,
  frontmatter: Record<string, unknown>,
): (markdown: string) => string {
  const merged = { title, ...frontmatter };
  const block = `---\n${stringifyYaml(merged).trimEnd()}\n---\n`;

  return (markdown) => block + markdown;
}

/**
 * Adds the component imports used by generated MDX.
 * These are placed after any frontmatter, as that must come first.
 */
function addImports(markdown: string): string {
  const bodyStart = findFrontmatter(markdown)?.bodyStart ?? 0;

  return (
    markdown.slice(0, bodyStart) + IMPORTS + "\n" + markdown.slice(bodyStart)
  );
}

function fixupLinks(markdown: string): string {
  return markdown.replaceAll(/<(http[^>]+)>/g, (_, group) => group);
}

function fixupEncoding(markdown: string): string {
  const lines = markdown.split("\n");
  const result: string[] = [];
  let inCodeBlock = false;

  for (const line of lines) {
    if (/^```/.test(line)) {
      inCodeBlock = !inCodeBlock;
      result.push(line);
      continue;
    }

    if (inCodeBlock) {
      result.push(line);
      continue;
    }

    // Split on inline code spans, only escape outside them
    const parts = line.split(/(`[^`]*`)/g);
    result.push(
      parts
        .map((part, i) => {
          if (i % 2 === 1) return part; // inside backtick span
          return part
            .replaceAll(/<(?![a-zA-Z\/])/g, "&lt;")
            .replaceAll(/(?<!%)\{/g, "&#123;");
        })
        .join(""),
    );
  }

  return result.join("\n");
}

/**
 * Removes newlines inside anchor headings.
 *
 * This is necessary as remark's serializer puts them in children,
 * and Astro then renders the whitespace either side of the header text.
 * @param markdown
 */
function fixupHeadings(markdown: string): string {
  return markdown.replace(
    /(<AnchorHeading[^>]*>)\n\s*(.*?)\n\s*(<\/AnchorHeading>)/g,
    "$1$2$3",
  );
}

/**
 * A heading on the page, and its sub-headings.
 * Stored as an ordered list so duplicate heading text is preserved.
 */
export interface HeaderNode {
  text: string;
  /** The heading's (page-unique) anchor ID. */
  slug: string;
  depth: number;
  children: HeaderNode[];
}

export type HeaderMap = HeaderNode[];

/** A `%properties%` block on the page, rendered by `PropertiesDisplay`. */
export interface PropertyBlock {
  typeName: string;
  schema: keyof SchemaData;
  /** The anchor ID of the heading the block sits under. */
  heading: string;
  /** Prefix for the block's generated heading IDs, if any. */
  idPrefix?: string;
  includeCommon: boolean;
}

export type PageMarkdownResult = {
  markdown: string;
  headerMap: HeaderMap;
  propertyBlocks: PropertyBlock[];
};

type Heading = Parent & {
  type: "heading";
  depth: number;
};

type Code = Literal & {
  lang: string;
};

type Link = Parent & {
  url: string;
};

type JsxElementAttribute = {
  type: "mdxJsxAttribute";
  name: string;
  value: string | JsxElementAttributeValueExpression;
};

type JsxElementAttributeValueExpression = {
  type: "mdxJsxAttributeValueExpression";
  value: string;
};

type JsxElement = Parent & {
  type: "mdxJsxFlowElement";
  name: string;
  attributes: JsxElementAttribute[];
};

/** Map between GH alert types and Starlight `<Aside>` props */
const ASIDE_MAP = config.markdown.asides;

function isParent(node: Node): node is Parent {
  return !!(node as Parent).children;
}

function isLiteral(node: Node): node is Literal {
  return (node as Literal).value !== undefined;
}

/**
 * @param markdown the rustdoc description or page to split.
 * @param title the title of the page.
 * @param typeName the associated type name this page is rendering.
 * @param logger the build logger.
 * @param rewriteLink called with the URL of each link on the page, returning the URL to use.
 *   Used to check for, and resolve, wiki-style links.
 */
export async function processPage(
  markdown: string,
  title: string,
  typeName: string,
  logger: AstroIntegrationLogger,
  rewriteLink?: (url: string) => string,
): Promise<PageMarkdownResult> {
  // frontmatter must be removed before parsing,
  // as remark would otherwise treat it as a break/heading.
  const { frontmatter, body } = splitFrontmatter(markdown);

  const preHandlers = [fixupLinks, fixupEncoding];
  const postHandlers = [
    addFrontmatter(title, frontmatter),
    addImports,
    fixupHeadings,
  ];

  const headerMap: HeaderMap = [];
  const propertyBlocks: PropertyBlock[] = [];
  // headings are processed in document order,
  // so a page-scoped slugger de-duplicates IDs the same way GitHub does.
  const slugger = new GithubSlugger();

  markdown = preHandlers.reduce((md, func) => func(md), body);

  // top-level property IDs are just the property name, eg `#format`.
  // where a page has several blocks, these may collide,
  // so they are prefixed with their section heading instead.
  const prefixPropertyIds = (markdown.match(/%properties/g) ?? []).length > 1;

  markdown = await remark()
    .use(remarkMdx)
    .use(() => (tree) => {
      let currHeader: string;
      let currHeaderDepth: number = 0;

      return visit(tree, (node, index, parent: Parent) => {
        switch (node.type) {
          case "heading": {
            const heading = node as Heading;
            const headingText = text(heading);

            const depth = heading.depth;

            const id = slugger.slug(headingText);

            currHeader = id;
            currHeaderDepth = heading.depth;

            mapHeader(headerMap, {
              text: headingText,
              slug: id,
              depth,
              children: [],
            });

            const anchorHeading: JsxElement = {
              type: "mdxJsxFlowElement",
              name: "AnchorHeading",
              attributes: [
                { type: "mdxJsxAttribute", name: "id", value: id },
                {
                  type: "mdxJsxAttribute",
                  name: "level",
                  value: depth.toString(),
                },
              ],
              children: heading.children,
            };

            return replace(index!, parent, anchorHeading);
          }
          case "blockquote": {
            const blockQuote = node as Parent;
            const quoteText = text(blockQuote);

            const asideMatch = /^\[!(\w+)]/.exec(quoteText);
            if (!asideMatch) {
              break;
            }
            const { type: asideType, title: asideTitle } =
              ASIDE_MAP[asideMatch[1]] ?? ASIDE_MAP.NOTE;

            replaceText(blockQuote, asideMatch[0], "");

            const aside: JsxElement = {
              type: "mdxJsxFlowElement",
              name: "Aside",
              attributes: [
                { type: "mdxJsxAttribute", name: "type", value: asideType },
                ...(asideTitle
                  ? [
                      {
                        type: "mdxJsxAttribute",
                        name: "title",
                        value: asideTitle,
                      } as const,
                    ]
                  : []),
              ],
              children: blockQuote.children,
            };

            return replace(index!, parent, aside);
          }
          case "text": {
            const textExpression = node as Literal;
            const matcher = textExpression.value;

            if (
              !(
                typeof matcher === "string" && matcher.startsWith("%properties")
              )
            ) {
              break;
            }

            const propertiesData = properties(matcher, typeName);
            if (!propertiesData) {
              logger.error(
                `Invalid properties syntax on page '${title}': ${matcher}`,
              );
              break;
            }

            const block: PropertyBlock = {
              typeName: propertiesData.typeName,
              schema: propertiesData.schema,
              heading: currHeader,
              idPrefix: prefixPropertyIds ? currHeader : undefined,
              includeCommon: propertiesData.typeName === "CommonConfig",
            };
            propertyBlocks.push(block);

            const propertiesDisplay: JsxElement = {
              type: "mdxJsxFlowElement",
              name: "PropertiesDisplay",
              attributes: [
                {
                  type: "mdxJsxAttribute",
                  name: "depth",
                  value: {
                    type: "mdxJsxAttributeValueExpression",
                    value: String(currHeaderDepth + 1),
                  },
                },
                {
                  type: "mdxJsxAttribute",
                  name: "typeName",
                  value: block.typeName,
                },
                {
                  type: "mdxJsxAttribute",
                  name: "schema",
                  value: block.schema,
                },
                {
                  type: "mdxJsxAttribute",
                  name: "includeCommon",
                  value: {
                    type: "mdxJsxAttributeValueExpression",
                    value: String(block.includeCommon),
                  },
                },
                {
                  type: "mdxJsxAttribute",
                  name: "heading",
                  value: block.heading,
                },
                ...(block.idPrefix
                  ? [
                      {
                        type: "mdxJsxAttribute",
                        name: "idPrefix",
                        value: block.idPrefix,
                      } as const,
                    ]
                  : []),
              ],
              children: [],
            };

            return replace(index!, parent, propertiesDisplay);
          }
          case "code": {
            const code = node as Code;
            if (code.lang !== "corn") break;

            const configBlock: JsxElement = {
              type: "mdxJsxFlowElement",
              name: "ConfigBlock",
              attributes: [
                {
                  type: "mdxJsxAttribute",
                  name: "corn",
                  // passing the string directly preserves whitespace inside the attribute,
                  // which astro then strips out.
                  // by converting to json, we encode the whitespace & it's preserved on deserialization
                  value: {
                    type: "mdxJsxAttributeValueExpression",
                    value: JSON.stringify(code.value),
                  },
                },
              ],
              children: [],
            };

            return replace(index!, parent, configBlock);
          }
          case "link":
          case "definition": {
            if (rewriteLink) {
              const link = node as Link;
              link.url = rewriteLink(link.url);
            }
            break;
          }
        }
      });
    })
    .process(markdown)
    .then(String);

  markdown = postHandlers.reduce((md, func) => func(md), markdown);

  return {
    markdown,
    headerMap,
    propertyBlocks,
  };
}

function text(node: Node): string {
  if (isLiteral(node)) return (node.value as { toString(): string }).toString();

  if (isParent(node)) {
    return node.children.map(text).join("");
  }

  return "";
}

/**
 * Searches recursively for a textual value
 * in the node and its children,
 * replacing all instances of it.
 * @param node
 * @param search
 * @param replace
 */
function replaceText(node: Node, search: string, replace: string) {
  if (isLiteral(node) && typeof node.value === "string") {
    node.value = node.value.replaceAll(search, replace);
  }

  if (isParent(node)) {
    for (const child of node.children) {
      replaceText(child, search, replace);
    }
  }
}

function replace(
  index: number,
  parent: Parent,
  element: Node,
): [Action, number] {
  parent.children.splice(index, 1, element);
  return [SKIP, index];
}

type PropertiesData = {
  typeName: string;
  schema: keyof SchemaData;
};

function properties(
  matcher: string,
  typeName: string,
): PropertiesData | undefined {
  if (matcher === "%properties%") {
    return { typeName, schema: "config" };
  }

  let match = /properties:ipc:(\w+)/.exec(matcher);
  if (match) {
    return { typeName: match[1], schema: "ipc" };
  }

  match = /properties:(\w+)/g.exec(matcher);
  if (match) {
    return { typeName: match[1], schema: "config" };
  }
}

/**
 * Adds the header to the header map,
 * nesting it under the most recent header with a lower depth.
 * @param headerMap
 * @param node
 */
function mapHeader(headerMap: HeaderMap, node: HeaderNode) {
  let siblings = headerMap;
  while (siblings.length) {
    const last = siblings[siblings.length - 1];
    if (last.depth >= node.depth) break;
    siblings = last.children;
  }

  siblings.push(node);
}
