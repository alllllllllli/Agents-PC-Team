import { mkdir, readFile, writeFile } from "node:fs/promises";
import { compile } from "json-schema-to-typescript";

const schemaFile = new URL("../../../packages/contracts-rs/schema/coordination.schema.json", import.meta.url);
const generatedDir = new URL("../src/generated/", import.meta.url);
const generatedFile = new URL("coordination-contracts.ts", generatedDir);
const schema = JSON.parse(await readFile(schemaFile, "utf8"));
const generated = await compile(schema, "CoordinationContracts", {
  additionalProperties: false,
  bannerComment: "// Generated from the Rust coordination schema. Run npm run contracts:generate to update.",
  unreachableDefinitions: true,
  style: { printWidth: 100 },
});

if (process.argv.includes("--check")) {
  const current = await readFile(generatedFile, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  if (current.replace(/\r\n/g, "\n") !== generated) {
    console.error("The coordination types are out of date. Run npm run contracts:generate.");
    process.exitCode = 1;
  }
} else {
  await mkdir(generatedDir, { recursive: true });
  await writeFile(generatedFile, generated, "utf8");
}
