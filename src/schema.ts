export type SchemaData = {
  config: Schema;
  ipc?: Schema;
};

export type Schema = Definition &
  (
    NewSchema | OldSchema
  );

export interface NewSchema {
  $defs: Record<string, Definition>;
}

export interface OldSchema {
  definitions: Record<string, Definition>;
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type Type = string;

export interface Definition {
  description: string;
  type: string;
  properties: Record<string, Property>;
  enum?: string[];
  anyOf?: Property[];
  oneOf?: Property[];
  required?: string[];
}

export interface Property {
  $ref?: string;
  additionalProperties?: { $ref: string };
  title?: string;
  description?: string;
  type?: string | string[];
  format?: string;
  default?: JsonValue;
  anyOf?: Property[];
  oneOf?: Property[];
  items?: { $ref: string };
  const?: JsonValue;
  properties?: Record<string, Property>;
}

export interface ResolvedReference {
  typeName: Type;
  definition: Definition;
}

export const aliases: Record<string, Type> = {
  SysinfoModule: "SysInfoModule",
  "Sys-InfoModule": "SysInfoModule",
  "Network-ManagerModule": "NetworkManagerModule",
  "Network-managerModule": "NetworkManagerModule",
};

export const baseOverrides: Partial<Definition> = {
  properties: {
    locale: { default: "$LC_TIME | $LANG | 'POSIX'" },
    justify: { default: "'left'" },
    orientation: { default: "'horizontal'" },
    music_dir: { default: "$HOME/Music" },
  },
};

export function commonModuleProperties(schema: Schema) {
  return Object.keys(definitions(schema)["CommonConfig"]?.properties ?? {});
}

export function definitions(schema: Schema): Record<string, Definition> {
  if (isNewSchema(schema)) return schema.$defs;
  else return schema.definitions;
}

export function resolveReference(
  schema: Schema,
  ref: string,
): ResolvedReference {
  const typeName = ref.split("/")[2] as Type;
  const definition = definitions(schema)[typeName] as Definition;

  return {
    typeName,
    definition,
  };
}

/**
 * Gets the definition for a type to document.
 *
 * The special `root` type resolves to the top-level config options
 * (excluding bar-level options), or the list of IPC commands.
 * If the type cannot be found, a definition with no type or properties is returned.
 *
 * @param schema top-level schema.
 * @param typeName the type to look up.
 * @param schemaName which schema `schema` is.
 */
export function getStructDefinition(
  schema: Schema,
  typeName: Type,
  schemaName: keyof SchemaData,
): Definition {
  const structDef = definitions(schema)[typeName];
  if (structDef) return structDef;

  if (typeName === "root" && schemaName === "config") {
    const barProperties = definitions(schema).BarConfig.properties;

    const properties = Object.fromEntries(
      Object.entries(schema.properties).filter(
        ([key]) => !(key in barProperties) && key !== "__common",
      ),
    );

    return { type: "config", properties } as Definition;
  }

  if (typeName === "root" && schemaName === "ipc") {
    const properties = schema.oneOf?.reduce(
      (map, prop) => {
        const key = (prop as Definition).properties.command.const?.toString();
        if (!key) return map;
        map[key] = prop;
        return map;
      },
      {} as Record<string, Property>,
    );

    return { type: "ipc", properties } as Definition;
  }

  return { properties: {} } as Definition;
}

function isNewSchema(schema: Schema): schema is Definition & NewSchema {
  return !!(schema as NewSchema).$defs;
}