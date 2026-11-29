import {
  type Schema,
  type Definition,
  type Property,
  type Type,
  definitions,
} from "./schema.ts";
import {
  commonModuleProperties,
  type JsonValue,
  resolveReference,
} from "./schema.ts";
import { slug } from "github-slugger";
import config from "./config.ts";

export type HeaderDepth = 1 | 2 | 3 | 4 | 5 | 6;
export const MAX_HEADER_DEPTH = 6;

type DisplayType = {
  name: string;
  details?: string;
};

/**
 * Gets the display string for a property's type.
 * @param schema
 * @param typeName
 * @param property
 */
export function getDisplayType(
  schema: Schema,
  typeName: Type,
  property: Property | Definition,
): DisplayType {
  const type = getDisplayTypePart(schema, typeName, property);
  return {
    name: Array.from(new Set(type.name.split(" | "))).join(" | "),
    details: Array.from(new Set(type.details?.split(" | "))).join(" | "),
  };
}

/**
 * Gets the display string for a property's type.
 *
 * Recursively handles arrays and reference lookups.
 * @param schema
 * @param typeName
 * @param property
 */
function getDisplayTypePart(
  schema: Schema,
  typeName: Type,
  property: Property | Definition,
): DisplayType {
  let type = property.type;

  if (Array.isArray(type)) {
    // handle option types
    if (type.length === 2 && type[1] === "null") type = type[0];
    else return { name: type.join(" | ") };
  }

  if (type === "object" && property.additionalProperties) {
    const childType = getDisplayTypePart(
      schema,
      typeName,
      property.additionalProperties,
    );
    return { name: `Map (string → ${childType.name})` };
  }

  if (type === "object" && typeName) {
    return { name: typeName };
  }

  if (type === "array") {
    const childType = getDisplayTypePart(
      schema,
      typeName,
      (property as Property).items!,
    );
    return { name: `${childType.name}[]` };
  }

  if ((property as Property).$ref) {
    const ref = resolveReference(schema, (property as Property).$ref!);
    return getDisplayTypePart(schema, ref.typeName, ref.definition);
  }

  if (property.anyOf) {
    const values = property.anyOf.map((prop) =>
      getDisplayTypePart(schema, typeName, prop),
    );
    return { name: Array.from(new Set(values.map((v) => v.name))).join(" | ") };
  }

  if ((property as Definition).enum) {
    return { name: (property as Definition).enum!.map(quote).join(" | ") };
  }

  if ((property as Property).const) {
    return { name: quote((property as Property).const!.toString()) };
  }

  if (typeof type === "string") {
    return {
      name: type,
      details: (property as Property).format,
    };
  }

  if (property.anyOf || property.oneOf) {
    return { name: typeName };
  }

  return {
    name: "",
  };
}

/**
 * Gets the display string for a JSON value.
 * This is predominantly used for the default value of a property.
 *
 * @param value The value to format
 * @param format The format (precise type) according to the JSON schema
 */
export function getDisplayValue(value: JsonValue | undefined, format?: string) {
  if (value === undefined || value === "null" || value == null) {
    return "None";
  }

  if (typeof value === "object") {
    return JSON.stringify(value, null, 2);
  }

  if (typeof value === "string" && !value.startsWith("'")) {
    return quote(value);
  }

  if (typeof value === "number" && format === "double") {
    return value.toFixed(1);
  }

  return value.toString();
}

export type ValueType =
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "array"
  | "object";

/** Gets the type of a JSON value, for syntax highlighting. */
export function getValueType(value: JsonValue | undefined): ValueType {
  if (value === undefined || value === "null" || value === null) return "null";
  if (Array.isArray(value)) return "array";

  return typeof value as ValueType;
}

/**
 * Gets a list of top-level properties for a module.
 * @param schema top-level schema.
 * @param definition the module definition.
 * @param includeCommon whether common module properties should be included.
 */
export function getModuleProperties(
  schema: Schema,
  definition: Definition,
  includeCommon = false,
): string[] {
  // enums do not have properties - see `getEnumVariants`
  return Object.keys(definition.properties ?? {}).filter((prop) => {
    // profiles are a special case
    if (prop === "profiles") return false;

    if (includeCommon) return true;

    const matchesCommon = commonModuleProperties(schema).includes(prop);

    // some modules have properties which override the common properties -
    // we assume if their descriptions don't match, they're different.
    if (matchesCommon) {
      const property = definition.properties[prop];
      const commonProp = definitions(schema).CommonConfig.properties[
        prop
      ] as Property;

      return property.description != commonProp.description;
    }

    return true;
  });
}

export type EnumVariant = {
  name: string;
  property: Property;
};

/**
 * Gets the variants for a top-level enum,
 * or an empty list if the definition is not an enum with complex variants.
 *
 * @param schema top-level schema.
 * @param definition the enum definition.
 */
export function getEnumVariants(
  schema: Schema,
  definition: Definition,
): EnumVariant[] {
  if (definition.properties) return [];

  return (definition.anyOf ?? definition.oneOf ?? []).map((property) => ({
    name: getVariantName(schema, property),
    property,
  }));
}

function getVariantName(schema: Schema, variant: Property): string {
  if (variant.title) return variant.title;

  // discriminator, eg `{ type = "foo" }` -> `foo`
  const properties = variant.properties ?? {};
  const discriminator = Object.values(properties).find((prop) => prop.const);
  if (discriminator) return String(discriminator.const);

  const keys = Object.keys(properties);
  if (keys.length) return `{ ${keys.join(", ")} }`;

  return getDisplayType(schema, "", variant).name;
}

export type IpcCommand = {
  name: string;
  subcommands: string[];
};

/**
 * Gets a list of top-level IPC commands and each of their subcommand names.
 * @param schema top-level schema.
 * @param definition the commands definition.
 */
export function getIpcCommands(
  schema: Schema,
  definition: Definition,
): IpcCommand[] {
  return Object.keys(definition.properties).map((prop) => {
    const property = definition.properties[prop];
    const children: string[] = [];
    if (property.$ref) {
      const ref = resolveReference(schema, property.$ref!);
      const subcommands: string[] | undefined = ref.definition.oneOf?.map(
        (p) => p.properties?.subcommand?.const as string,
      );

      if (subcommands) {
        children.push(...subcommands);
      }
    }

    return {
      name: prop,
      subcommands: children,
    };
  });
}

/**
 * Recursively merges `obj2` into `obj1`.
 * Arrays are overwritten.
 *
 * @returns the mutated `obj1`
 * */
export function merge(
  obj1: Record<string, unknown>,
  obj2: Record<string, unknown>,
): Record<string, unknown> {
  for (let k in obj2) {
    const key = k as keyof Definition;

    if (obj2.hasOwnProperty(key)) {
      if (obj2[key] instanceof Object && obj1[key] instanceof Object) {
        obj1[key] = merge(
          obj1[key] as Record<string, unknown>,
          obj2[key] as Record<string, unknown>,
        );
      } else {
        obj1[key] = obj2[key];
      }
    }
  }
  return obj1;
}

/** Converts the first letter of a string to capital */
export function capitalise(string: string): string {
  return string.charAt(0).toUpperCase() + string.slice(1);
}

/** Wraps a string in single quotes */
export function quote(string: string): string {
  return `'${string}'`;
}

/**
 * Converts text into a URL-safe heading ID,
 * using the same algorithm as GitHub.
 *
 * This is stateless, so does not de-duplicate.
 * Use a `GithubSlugger` instance where that is required.
 */
export function slugify(text: string): string {
  return slug(text);
}

/** Heading ID for the generated profiles section on module pages. */
export const PROFILES_ID = config.markdown.profiles_id;

/** Joins (already slugified) heading ID parts into a single ID. */
export function joinIds(...parts: (string | undefined)[]): string {
  return parts.filter((p) => p).join("-");
}

export function link(path: string, version: string): string {
  if (version === config.versions.master) return path;
  return `/${version}${path}`;
}