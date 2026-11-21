import { remark } from "remark";
import remarkMdx from "remark-mdx";
import { type Action, SKIP, visit } from "unist-util-visit";
import GithubSlugger from "github-slugger";
import type { Node, Parent, Literal } from "unist";
import { type HeaderDepth, MAX_HEADER_DEPTH } from "./utils.ts";
import type { SchemaData } from "./schema.ts";
import type { AstroIntegrationLogger } from "astro";

type ParserMode = "markdown" | "example" | "exampleText" | "styling";

interface RustDocMarkdownResult {
  markdown: string;
  exampleText: string;
  example: string;
  styling: string;
}

// TODO: replace with remark
export function processRustDocMarkdown(
  markdown: string | undefined,
  depth: HeaderDepth,
): RustDocMarkdownResult {
  const result = {
    markdown: "",
    exampleText: "",
    example: "",
    styling: "",
  };

  if (!markdown) return result;

  const lines = fixupAlerts(markdown).split("\n");

  let mode: ParserMode = "markdown";

  for (let line of lines) {
    if (line === "<br>") continue;

    switch (mode) {
      case "markdown":
        if (line.startsWith("# Example")) {
          mode = "exampleText";
          continue;
        }

        if (line.startsWith("# Styling")) {
          mode = "styling";
          continue;
        }

        if (line.startsWith("#")) {
          const lineParts = line.split(" ");
          const currentDepth = lineParts[0].length;
          if (currentDepth + depth > MAX_HEADER_DEPTH) {
            line = "**" + lineParts.slice(1).join(" ") + "**";
          } else {
            for (let i = 0; i < depth; i++) line = "#" + line;
          }
        }

        result.markdown += line;
        result.markdown += "\n";
        break;
      case "exampleText":
        if (line === "```corn") {
          mode = "example";
          continue;
        }

        result.exampleText += line;
        result.exampleText += "\n";

        break;
      case "example":
        if (line === "```corn") continue;
        if (line === "```") {
          mode = "markdown";
          continue;
        }

        result.example += line;
        result.example += "\n";
        break;
      case "styling": // for now we assume styling to be the last section
        result.styling += line;
        result.styling += "\n";

        break;
    }
  }

  result.markdown = result.markdown.trim();
  result.example = result.example.trim();
  result.styling = result.styling.trim();

  return result;
}

function header(title: string): string {
  return `
---
title: ${title}
---

import AnchorHeading from '@astrojs/starlight/components/AnchorHeading.astro';
import { Aside } from '@astrojs/starlight/components';
import PropertiesDisplay from "@components/PropertiesDisplay.astro";
import ConfigBlock from "@components/ConfigBlock.astro";
`;
}

function addHeader(title: string): (markdown: string) => string {
  return (markdown) => header(title) + "\n" + markdown;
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

function fixupAlerts(markdown: string): string {
  // map between GH and Starlight alert types
  const ALERT_MAP = {
    NOTE: "note",
    TIP: "tip",
    IMPORTANT: "note[Important]",
    WARNING: "caution",
    CAUTION: "danger",
  };

  const lines = markdown.split("\n");
  const result: string[] = [];

  let matching = false;
  for (const line of lines) {
    if (line.startsWith("> [!")) {
      let alertType = line.replace("> [!", "").replace("]", "");
      alertType = ALERT_MAP[alertType as keyof typeof ALERT_MAP] || "NOTE";

      result.push(":::" + alertType);
      matching = true;
    } else if (matching) {
      if (line.startsWith("> ")) {
        result.push(line.replace("> ", " "));
      } else {
        result.push(":::");
        result.push("");
        matching = false;
      }
    } else {
      result.push(line);
    }
  }

  // ensure ::: is closed if we're still in an alert
  if (matching) result.push(":::");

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
const ASIDE_MAP: Record<string, { type: string; title?: string }> = {
  NOTE: { type: "note" },
  TIP: { type: "tip" },
  IMPORTANT: { type: "note", title: "Important" },
  WARNING: { type: "caution" },
  CAUTION: { type: "danger" },
};

function isParent(node: Node): node is Parent {
  return !!(node as Parent).children;
}

function isLiteral(node: Node): node is Literal {
  return (node as Literal).value !== undefined;
}

export async function processPage(
  markdown: string,
  title: string,
  typeName: string,
  logger: AstroIntegrationLogger,
): Promise<PageMarkdownResult> {
  const preHandlers = [fixupLinks, fixupEncoding];
  const postHandlers = [addHeader(title), fixupHeadings];

  const headerMap: HeaderMap = [];
  const propertyBlocks: PropertyBlock[] = [];
  // headings are processed in document order,
  // so a page-scoped slugger de-duplicates IDs the same way GitHub does.
  const slugger = new GithubSlugger();

  markdown = preHandlers.reduce((md, func) => func(md), markdown);

  // top-level property IDs are just the property name, eg `#format`.
  // where a page has several blocks, these may collide,
  // so they are prefixed with their section heading instead.
  const prefixPropertyIds = (markdown.match(/%properties/g) ?? []).length > 1;

  markdown = await remark()
    .use(remarkMdx)
    .use(() => (tree) => {
      let currHeader: string;
      let currHeaderDepth: number;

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
