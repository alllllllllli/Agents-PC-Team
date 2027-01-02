import { readFile, writeFile } from "node:fs/promises";

const schema = JSON.parse(await readFile(
  new URL("../packages/contracts-rs/schema/coordination.schema.json", import.meta.url),
  "utf8",
));
const check = process.argv.includes("--check");
const notice = "// Generated from the Rust coordination schema by tools/generate-coordination-bindings.mjs.";
const packageName = "io.github.mangi.eta.team";
const definitions = new Map();

function resolve(ref) {
  const match = /^#\/(?:\$defs|definitions)\/([A-Za-z][A-Za-z0-9]*)$/.exec(ref);
  if (!match) throw new Error(`Unsupported coordination schema reference: ${ref}`);
  const name = match[1];
  if (!definitions.has(name)) {
    const model = (schema.$defs ?? schema.definitions)[name];
    if (!model) throw new Error(`Undefined coordination schema reference: ${ref}`);
    definitions.set(name, model);
    for (const { field } of model.enum ? [] : fields(model)) collectReferences(field);
  }
  return name;
}

function collectReferences(field) {
  if (field.$ref) resolve(field.$ref);
  if (field.items) collectReferences(field.items);
}

const wireName = (name) => `Wire${name}`;
const kotlinString = (value) => JSON.stringify(value).replace(/\$/g, "\\$");
const cppString = (value) => `QLatin1StringView(${JSON.stringify(value)})`;
const camelCase = (key) => key.replace(/_([a-z])/g, (_, initial) => initial.toUpperCase());

function fields(model) {
  if (model.type !== "object") throw new Error("Expected a coordination schema object");
  return Object.entries(model.properties).map(([key, property]) => {
    const nullableReference = property.anyOf?.length === 2
      && property.anyOf.some((variant) => variant.type === "null")
      && property.anyOf.find((variant) => variant.$ref)?.$ref;
    const ref = property.$ref ?? (property.allOf?.length === 1 ? property.allOf[0].$ref : undefined)
      ?? (nullableReference || undefined);
    if ((property.anyOf || property.allOf) && !ref) throw new Error(`Unsupported schema union: ${key}`);
    const field = ref ? { ...property, $ref: ref } : property;
    const types = Array.isArray(field.type) ? field.type : [field.type];
    if (types.length > 1 && (types.length !== 2 || !types.includes("null"))) {
      throw new Error(`Unsupported coordination field type: ${key}`);
    }
    return {
      key,
      field,
      type: types.find((type) => type !== "null"),
      nullable: Boolean(nullableReference) || types.includes("null"),
      required: (model.required ?? []).includes(key),
    };
  });
}

function kotlinType(type, ref, items) {
  if (ref) return wireName(resolve(ref));
  switch (type) {
    case "array": return `List<${kotlinType(items.type, items.$ref, items.items)}>`;
    case "boolean": return "Boolean";
    case "integer": return "Long";
    case "string": return "String";
    default: throw new Error(`Unsupported Kotlin coordination field type: ${type}`);
  }
}

function kotlinField({ key, field, type, nullable, required }) {
  const name = camelCase(key);
  const hasDefault = field.default !== undefined;
  const typeName = kotlinType(type, field.$ref, field.items);
  const typeSuffix = nullable || (!required && !hasDefault) ? "?" : "";
  let defaultValue = "";
  if (!required) {
    if (!hasDefault) defaultValue = " = null";
    else if (field.$ref) defaultValue = ` = ${typeName}.${enumConstant(field.default)}`;
    else if (Array.isArray(field.default) && field.default.length === 0) defaultValue = " = emptyList()";
    else defaultValue = ` = ${JSON.stringify(field.default)}`;
  }
  const serialName = name === key ? "" : `@SerialName(${kotlinString(key)}) `;
  return `    ${serialName}val ${name}: ${typeName}${typeSuffix}${defaultValue},`;
}

const enumConstant = (value) => value.toUpperCase().replace(/-/g, "_");

function kotlinModel(name, model) {
  if (model.enum) {
    const constants = model.enum.map((value) =>
      `    @SerialName(${kotlinString(value)}) ${enumConstant(value)}(${kotlinString(value)}),`);
    return [
      "@Serializable",
      `internal enum class ${wireName(name)}(val wireValue: String) {`,
      ...constants,
      "}",
    ];
  }
  return [
    "@Serializable",
    `internal data class ${wireName(name)}(`,
    ...fields(model).map(kotlinField),
    ")",
  ];
}

function cppCondition(value, type, field) {
  if (field.$ref) return `is${resolve(field.$ref)}(${value})`;
  switch (type) {
    case "array": return `isArrayOf(${value}, [](const QJsonValue& item) { return ${cppCondition("item", field.items.type, field.items)}; })`;
    case "boolean": return `${value}.isBool()`;
    case "integer": {
      if (field.format === "uint8") return `isInteger(${value}) && ${value}.toInteger() >= 0 && ${value}.toInteger() <= 255`;
      if (field.minimum === 0) return `isInteger(${value}) && ${value}.toInteger() >= 0`;
      return `isInteger(${value})`;
    }
    case "string": return `${value}.isString()`;
    default: throw new Error(`Unsupported Qt coordination field type: ${type}`);
  }
}

function cppModel(name, model) {
  const signature = `inline bool is${name}(const QJsonValue& value) {`;
  if (model.enum) {
    return [
      signature,
      "    if (!value.isString()) return false;",
      "    const auto text = value.toString();",
      `    return ${model.enum.map((value) => `text == ${cppString(value)}`).join("\n        || ")};`,
      "}",
    ];
  }
  const members = fields(model).map(({ key, field, type, nullable, required }) => {
    const name = camelCase(key);
    const clauses = [];
    if (!required) clauses.push(`${name}.isUndefined()`);
    if (nullable) clauses.push(`${name}.isNull()`);
    clauses.push(cppCondition(name, type, field));
    return {
      declaration: `    const auto ${name} = object.value(${cppString(key)});`,
      condition: clauses.length === 1 ? clauses[0] : `(${clauses.join(" || ")})`,
    };
  });
  return [
    signature,
    "    if (!value.isObject()) return false;",
    "    const auto object = value.toObject();",
    ...members.map(({ declaration }) => declaration),
    `    return ${members.map(({ condition }) => condition).join("\n        && ")};`,
    "}",
  ];
}

function javascriptCondition(value, type, field) {
  if (field.$ref) return `is${resolve(field.$ref)}(${value})`;
  switch (type) {
    case "array": return `Array.isArray(${value}) && ${value}.every((item) => ${javascriptCondition("item", field.items.type, field.items)})`;
    case "boolean": return `typeof ${value} === 'boolean'`;
    case "integer": {
      if (field.format === "uint8") return `Number.isInteger(${value}) && ${value} >= 0 && ${value} <= 255`;
      if (field.minimum === 0) return `Number.isInteger(${value}) && ${value} >= 0`;
      return `Number.isInteger(${value})`;
    }
    case "string": return `typeof ${value} === 'string'`;
    default: throw new Error(`Unsupported JavaScript coordination field type: ${type}`);
  }
}

function javascriptModel(name, model) {
  if (model.enum) {
    const values = serviceEnums.includes(name) ? name : JSON.stringify(model.enum);
    return [`function is${name}(value) {`, `  return ${values}.includes(value);`, "}"];
  }
  const signature = `${javascriptRoots.includes(name) ? "export " : ""}function is${name}(value) {`;
  const members = fields(model).map(({ key, field, type, nullable, required }) => {
    const name = camelCase(key);
    const clauses = [];
    if (!required) clauses.push(`${name} === undefined`);
    if (nullable) clauses.push(`${name} === null`);
    clauses.push(javascriptCondition(name, type, field));
    return {
      declaration: `  const ${name} = value[${JSON.stringify(key)}];`,
      condition: clauses.length === 1 ? clauses[0] : `(${clauses.join(" || ")})`,
    };
  });
  return [
    signature,
    "  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;",
    ...members.map(({ declaration }) => declaration),
    `  return ${members.map(({ condition }) => condition).join("\n    && ")};`,
    "}",
  ];
}

const roster = resolve(schema.properties.roster.$ref);
const detail = resolve(schema.properties.assignment_detail.$ref);
const cppEntries = [...definitions];
const workerAssignments = resolve(schema.properties.worker_assignments.$ref);
const javascriptRoots = [roster, detail, workerAssignments];
const javascriptEntries = [...definitions];
definitions.clear();
resolve(schema.properties.roster.$ref);
resolve(schema.properties.worker_assignments.$ref);
const kotlinEntries = [...definitions];
const cpp = [
  "#pragma once",
  notice,
  "",
  "#include <QJsonArray>",
  "#include <QJsonObject>",
  "#include <QString>",
  "",
  "#include <limits>",
  "",
  "namespace coordination_wire {",
  "namespace detail {",
  "",
  "inline bool isInteger(const QJsonValue& value) {",
  "    // Two different sentinels keep both endpoints of the int64 range valid.",
  "    return value.toInteger(std::numeric_limits<qint64>::min())",
  "        == value.toInteger(std::numeric_limits<qint64>::max());",
  "}",
  "",
  "inline bool isArrayOf(const QJsonValue& value, bool (*matches)(const QJsonValue&)) {",
  "    if (!value.isArray()) return false;",
  "    const auto array = value.toArray();",
  "    for (const auto& item : array) {",
  "        if (!matches(item)) return false;",
  "    }",
  "    return true;",
  "}",
  "",
  ...cppEntries.map(([name]) => `inline bool is${name}(const QJsonValue& value);`),
  "",
  ...cppEntries.flatMap(([name, model]) => [...cppModel(name, model), ""]),
  "} // namespace detail",
  "",
  ...[roster, detail].flatMap((name) => [
    `inline bool matches${name}(const QJsonObject& body) {`,
    `    return detail::is${name}(QJsonValue(body));`,
    "}",
    "",
  ]),
  "} // namespace coordination_wire",
  "",
].join("\n");

const kotlin = [
  notice,
  `package ${packageName}`,
  "",
  "import kotlinx.serialization.SerialName",
  "import kotlinx.serialization.Serializable",
  "",
  ...kotlinEntries.flatMap(([name, model]) => [...kotlinModel(name, model), ""]),
].join("\n");

const serviceEnums = [
  "AgentRole",
  "CollaborationMode",
  "EvidenceOutcome",
  "ReviewDecision",
  "Runtime",
  "TaskLifecycle",
  "VerificationMethod",
];
const javascript = [
  notice,
  "",
  ...serviceEnums.map((name) => {
    const model = (schema.$defs ?? schema.definitions)[name];
    if (model?.type !== "string" || !Array.isArray(model.enum)
        || !model.enum.length || model.enum.some((value) => typeof value !== "string")) {
      throw new Error(`Expected a string enum in the coordination schema: ${name}`);
    }
    const values = model.enum.map((value) => JSON.stringify(value)).join(", ");
    return `export const ${name} = Object.freeze([${values}]);`;
  }),
  "",
  ...javascriptEntries.flatMap(([name, model]) => [...javascriptModel(name, model), ""]),
].join("\n");

for (const [path, output] of [
  ["../apps/client/src/coordination_contracts.generated.hpp", cpp],
  ["../apps/client-eta/app/src/main/kotlin/io/github/mangi/eta/team/WireCoordination.generated.kt", kotlin],
  ["../services/coordination/src/coordination_contracts.generated.js", javascript],
]) {
  const file = new URL(path, import.meta.url);
  if (check) {
    const current = await readFile(file, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    if (current.replace(/\r\n/g, "\n") !== output) {
      console.error(`${path} is out of date. Run node tools/generate-coordination-bindings.mjs.`);
      process.exitCode = 1;
    }
  } else {
    await writeFile(file, output, "utf8");
  }
}
