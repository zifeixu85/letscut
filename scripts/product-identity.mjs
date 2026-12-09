#!/usr/bin/env node
// Writes the product's identity (src/core/product.ts) into the files that cannot import it: electron-builder.yml
// (app ID, name, executable, icons, permission notes) and package.json (productName for the desktop shell).
//
//   node scripts/product-identity.mjs           write them
//   node scripts/product-identity.mjs --check   fail when they differ (tests/product-identity.test.ts checks the same)
//
// Node imports product.ts with its own TypeScript support (Node 24; the file uses erasable types only).

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PRODUCT } from "../src/core/product.ts";

const ROOT = join(import.meta.dirname, "..");

/** Keep existing plain YAML where safe, and quote values that could be read as syntax or non-strings. */
function yamlString(value) {
  const plain = /^[\p{L}]/u.test(value) && !/[:\s]#|:(?:\s|$)|\s$|[\r\n]/.test(value)
    && !/^(?:true|false|null|yes|no|on|off)$/i.test(value);
  return plain ? value : JSON.stringify(value);
}

/** Replace the value of one `key:` line in the YAML (the file keeps its comments and layout). */
function yamlLine(text, key, value, indent = "") {
  const re = new RegExp(`^${indent}${key}: .*$`, "m");
  if (!re.test(text)) throw new Error(`electron-builder.yml has no line "${indent}${key}:"`);
  return text.replace(re, () => `${indent}${key}: ${yamlString(value)}`);
}

/** Replace `  key:` inside one top-level section (`mac:`, `win:`), the lines indented under it. */
function sectionLine(text, section, key, value) {
  const lines = text.split("\n");
  const start = lines.indexOf(`${section}:`);
  if (start < 0) throw new Error(`electron-builder.yml has no section "${section}:"`);
  for (let i = start + 1; i < lines.length && (lines[i].startsWith(" ") || lines[i] === ""); i++) {
    if (lines[i].startsWith(`  ${key}: `)) { lines[i] = `  ${key}: ${value}`; return lines.join("\n"); }
  }
  throw new Error(`electron-builder.yml has no "  ${key}:" under "${section}:"`);
}

/** Reject the placeholder electron-builder would replace with its own generated ID. */
export function validateAppId(appId) {
  if (appId === "your.id" || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(appId)) throw new Error(`invalid app ID: ${appId}`);
}

/** electron-builder.yml with the current build's identity. */
export function identityYml(yml, product = PRODUCT) {
  validateAppId(product.appId);
  let next = yamlLine(yml, "appId", product.appId);
  next = yamlLine(next, "productName", product.name);
  next = yamlLine(next, "executableName", product.name);
  next = sectionLine(next, "mac", "icon", product.icon.app);
  // Windows: electron-builder makes its .ico from the PNG
  if (/^win:$/m.test(next)) next = sectionLine(next, "win", "icon", product.icon.window);
  next = yamlLine(next, "NSMicrophoneUsageDescription", product.microphoneUsage, "    ");
  return yamlLine(next, "NSCameraUsageDescription", product.cameraUsage, "    ");
}

function identityChanges(root, product) {
  const yml = readFileSync(join(root, "electron-builder.yml"), "utf8");
  const nextYml = identityYml(yml, product);
  const pkgText = readFileSync(join(root, "package.json"), "utf8");
  const pkg = JSON.parse(pkgText);
  const description = pkg.description?.replaceAll(pkg.productName || product.name, () => product.name);
  const nextPkg = pkg.productName === product.name && pkg.description === description
    ? pkgText : `${JSON.stringify({ ...pkg, description, productName: product.name }, null, 2)}\n`;
  return [
    ["electron-builder.yml", yml, nextYml],
    ["package.json", pkgText, nextPkg],
  ].filter(([, before, after]) => before !== after);
}

/** Set the effective identity in a staging copy, including the source imported by its runtime. */
export async function writeProductIdentity(root, overrides) {
  if (existsSync(join(root, ".git"))) throw new Error("product overrides require a staging copy");
  const path = resolve(root, "src/core/product.ts");
  const source = readFileSync(path, "utf8");
  const url = pathToFileURL(path);
  url.searchParams.set("content", createHash("sha256").update(source).digest("hex"));
  const { PRODUCT: previous } = await import(url.href);
  const product = { ...previous, ...overrides };
  for (const key of ["microphoneUsage", "cameraUsage"]) {
    if (overrides[key] === undefined) product[key] = previous[key].replaceAll(previous.name, () => product.name);
  }
  const changes = identityChanges(root, product);
  writeFileSync(path, `// Product identity for this build.\nexport const PRODUCT = ${JSON.stringify(product, null, 2)} as const;\n`);
  for (const [file, , contents] of changes) writeFileSync(join(root, file), contents);
  return product;
}

function main() {
  const check = process.argv.includes("--check");
  const changes = identityChanges(ROOT, PRODUCT);
  const changed = changes.map(([file]) => file);
  if (check) {
    if (changed.length) { console.error(`out of step with src/core/product.ts: ${changed.join(", ")} (run node scripts/product-identity.mjs)`); process.exit(1); }
    console.log("electron-builder.yml and package.json match src/core/product.ts");
  } else {
    for (const [file, , contents] of changes) writeFileSync(join(ROOT, file), contents);
    console.log(changed.length ? `wrote ${changed.join(", ")}` : "already in step");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main();
