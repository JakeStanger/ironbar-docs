import {
  type Definition,
  type Property,
  type ResolvedReference,
  resolveReference,
  type Schema,
} from "./schema.ts";

/**
 * The shape of a property's value, or of its items if it is an array.
 *
 * `tagged` represents an enum variant which is an object wrapping a single scalar, eg `{ pixels = 10 }`.
 * Variants identified by a discriminator are never tagged, eg `{ type = "foo" size = 10 }`.
 *
 * This is independent of whether the value is an enum.
 * For example, a map of monitors is a `map` which also has `variants`.
 */
export type PropertyKind = "scalar" | "map" | "object" | "tagged";

/** Everything needed to display a property, normalised from its schema. */
export interface PropertyInfo {
  property: Property;
  kind: PropertyKind;
  isArray: boolean;
  isEnumVariant: boolean;
  isNullable: boolean;
  /** The referenced type, including where this is the type of the array items or map values. */
  reference?: ResolvedReference;
  /** The keys inside an object, excluding its discriminator. */
  keys: Record<string, Property>;
  requiredKeys: string[];
  variants: Property[];
  /** The key and value which identify an enum variant, eg `type = "custom"`. */
  discriminator?: { key: string; value: string };
}

/**
 * Resolves a schema property into the information required to display it.
 * @param schema top-level schema.
 * @param schemaProperty the property to resolve.
 * @param isVariant whether the property is a variant of an enum.
 */
export function getPropertyInfo(
  schema: Schema,
  schemaProperty: Property,
  isVariant: boolean,
): PropertyInfo {
  const { property, isNullable } = unwrapNullable(schemaProperty);

  const reference = getReference(schema, property);
  const definition = reference?.definition;

  const isArray = property.type === "array";
  const value: Property = isArray ? (property.items ?? {}) : property;

  // a list of objects is not identified by the contents of its items
  const discriminator = isArray ? undefined : getDiscriminator(value);
  const keys = getKeys(value, definition, discriminator?.key);
  // a discriminator means the variant is an object, regardless of its other keys
  const kind = getKind(
    value,
    definition,
    keys,
    isVariant && !isArray && !discriminator,
  );

  return {
    property,
    kind,
    isArray,
    isEnumVariant: isVariant,
    isNullable,
    reference,
    keys,
    requiredKeys: [
      ...new Set([...(value.required ?? []), ...(definition?.required ?? [])]),
    ],
    variants: getVariants(value, definition, kind),
    discriminator,
  };
}

/**
 * Nullable fields are either a list of types including null,
 * or an enum with the real variant and a null variant.
 * We do not care about the null variant, as this is an implementation detail.
 */
function unwrapNullable(property: Property): {
  property: Property;
  isNullable: boolean;
} {
  const { anyOf, type, description, default: defaultValue } = property;

  if (anyOf?.length === 2 && anyOf[1].type === "null") {
    return {
      property: { ...anyOf[0], description, default: defaultValue },
      isNullable: true,
    };
  }

  const isNullable = Array.isArray(type) && type.includes("null");
  const typeArray = Array.isArray(type) ? type.filter(t => t !== "null") : type;
  const newType = typeArray?.length === 1 ? typeArray[0] : typeArray;

  if(isNullable) {
    return {
      property: { ...property, type: newType },
      isNullable: true,
    };
  }

  return {
    property,
    isNullable: Array.isArray(newType) && newType.includes("null"),
  };
}

function getReference(
  schema: Schema,
  property: Property,
): ResolvedReference | undefined {
  const ref =
    property.$ref ?? property.items?.$ref ?? property.additionalProperties?.$ref;

  return ref ? resolveReference(schema, ref) : undefined;
}

/** Most enums use a required string property with a const value as their discriminator. */
function getDiscriminator(property: Property): PropertyInfo["discriminator"] {
  const entry = Object.entries(property.properties ?? {}).find(
    ([key, { type, const: value }]) =>
      property.required?.includes(key) && type === "string" && value,
  );

  return entry && { key: entry[0], value: String(entry[1].const) };
}

function getKeys(
  property: Property,
  definition: Definition | undefined,
  discriminator: string | undefined,
): Record<string, Property> {
  const withoutDiscriminator = (properties: Record<string, Property> = {}) =>
    Object.fromEntries(
      Object.entries(properties).filter(([key]) => key !== discriminator),
    );

  const keys = withoutDiscriminator(property.properties);

  // if the property has no keys of its own, other than the discriminator,
  // they come from the reference
  return Object.keys(keys).length
    ? keys
    : withoutDiscriminator(definition?.properties);
}

function getKind(
  property: Property,
  definition: Definition | undefined,
  keys: Record<string, Property>,
  canBeTagged: boolean,
): PropertyKind {
  if (property.additionalProperties || definition?.additionalProperties) {
    return "map";
  }

  const entries = Object.entries(keys);
  if (!entries.length) return "scalar";

  const [key, value] = entries[0];
  const isTagged =
    canBeTagged &&
    entries.length === 1 &&
    property.required?.includes(key) &&
    isScalar(value);

  return isTagged ? "tagged" : "object";
}

function isScalar(property: Property): boolean {
  return (
    !property.$ref &&
    !property.anyOf &&
    !property.oneOf &&
    !property.properties &&
    property.type !== "object"
  );
}

function getVariants(
  property: Property,
  definition: Definition | undefined,
  kind: PropertyKind,
): Property[] {
  const variants = property.anyOf ?? definition?.anyOf ?? definition?.oneOf ?? [];
  return kind === "map" ? variants.map(unwrapMapVariant) : variants;
}

/**
 * The schema nests each variant of a map's value inside a key with the variant name.
 * This is not present in the config, so use the inner value directly.
 */
function unwrapMapVariant(variant: Property): Property {
  const inner = variant.properties?.[variant.required?.[0] ?? ""];
  if (!inner) return variant;

  const { title, description } = variant;
  return { title, description, ...inner };
}
