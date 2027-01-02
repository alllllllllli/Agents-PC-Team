import { readFile, writeFile } from "node:fs/promises";

const schema = JSON.parse(await readFile(
  new URL("../packages/contracts-rs/schema/coordination.schema.json", import.meta.url),
  "utf8",
));
const check = process.argv.includes("--check");
const notice = "// Generated from the Rust coordination schema by tools/generate-roster-bindings.mjs.";
const packageName = "io.github.mangi.eta.team";
const definitions = new Map();

function resolve(ref) {
  const match = /^#\/(?:\$defs|definitions)\/([A-Za-z][A-Za-z0-9]*)$/.exec(ref);
  if (!match) throw new Error(`Unsupported Roster schema reference: ${ref}`);
  const name = match[1];
  if (!definitions.has(name)) {
    const model = (schema.$defs ?? schema.definitions)[name];
    if (!model) throw new Error(`Undefined Roster schema reference: ${ref}`);
    definitions.set(name, model);
    for (const field of Object.values(model.properties ?? {})) {
      const nestedRef = field.$ref ?? field.items?.$ref;
      if (nestedRef) resolve(nestedRef);
    }
  }
  return name;
}

const root = resolve(schema.properties.roster.$ref);
const wireName = (name) => `Wire${name}`;
const kotlinString = (value) => JSON.stringify(value).replace(/\$/g, "\\$");
const cppString = (value) => `QLatin1StringView(${JSON.stringify(value)})`;
const camelCase = (key) => key.replace(/_([a-z])/g, (_, initial) => initial.toUpperCase());

function fields(model) {
  if (model.type !== "object") throw new Error("Expected a Roster schema object");
  return Object.entries(model.properties).map(([key, field]) => {
    const types = Array.isArray(field.type) ? field.type : [field.type];
    if (types.length > 1 && (types.length !== 2 || !types.includes("null"))) {
      throw new Error(`Unsupported Roster field type: ${key}`);
    }
    return {
      key,
      field,
      type: types.find((type) => type !== "null"),
      nullable: types.includes("null"),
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
    default: throw new Error(`Unsupported Kotlin Roster field type: ${type}`);
  }
}

function kotlinField({ key, field, type, nullable, required }) {
  const name = camelCase(key);
  const hasDefault = field.default !== undefined;
  const typeName = kotlinType(type, field.$ref, field.items);
  const typeSuffix = nullable || (!required && !hasDefault) ? "?" : "";
  const defaultValue = required ? "" : ` = ${hasDefault ? JSON.stringify(field.default) : "null"}`;
  const serialName = name === key ? "" : `@SerialName(${kotlinString(key)}) `;
  return `    ${serialName}val ${name}: ${typeName}${typeSuffix}${defaultValue},`;
}

function kotlinModel(name, model) {
  if (model.enum) {
    const constants = model.enum.map((value) =>
      `    @SerialName(${kotlinString(value)}) ${value.toUpperCase()}(${kotlinString(value)}),`);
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

function cppCondition(value, type, ref, items) {
  if (ref) return `is${resolve(ref)}(${value})`;
  switch (type) {
    case "array":
      if (!items.$ref) throw new Error("Expected a Roster array of schema references");
      return `isArrayOf(${value}, is${resolve(items.$ref)})`;
    case "boolean": return `${value}.isBool()`;
    case "integer": return `isInteger(${value})`;
    case "string": return `${value}.isString()`;
    default: throw new Error(`Unsupported Qt Roster field type: ${type}`);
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
    clauses.push(cppCondition(name, type, field.$ref, field.items));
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

const entries = [...definitions];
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
  ...entries.map(([name]) => `inline bool is${name}(const QJsonValue& value);`),
  "",
  ...entries.flatMap(([name, model]) => [...cppModel(name, model), ""]),
  "} // namespace detail",
  "",
  "inline bool matchesRoster(const QJsonObject& body) {",
  `    return detail::is${root}(QJsonValue(body));`,
  "}",
  "",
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
  ...entries.flatMap(([name, model]) => [...kotlinModel(name, model), ""]),
].join("\n");

for (const [path, output] of [
  ["../apps/client/src/coordination_roster.generated.hpp", cpp],
  ["../apps/client-eta/app/src/main/kotlin/io/github/mangi/eta/team/WireRoster.generated.kt", kotlin],
]) {
  const file = new URL(path, import.meta.url);
  if (check) {
    const current = await readFile(file, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    if (current.replace(/\r\n/g, "\n") !== output) {
      console.error(`${path} is out of date. Run node tools/generate-roster-bindings.mjs.`);
      process.exitCode = 1;
    }
  } else {
    await writeFile(file, output, "utf8");
  }
}
