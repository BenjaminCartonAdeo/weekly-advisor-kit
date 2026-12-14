import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = path.join(ROOT, "scripts", "install.mjs");
const MANIFEST_NAME = ".weekly-advisor-manifest.json";

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    ...options,
  });
}

function trackedFiles() {
  const raw = execFileSync("git", ["-C", ROOT, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return new Set(raw.split("\0").filter(Boolean));
}

function parseDryRunHashes(stdout) {
  const entries = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (match) entries.push({ sha256: match[1], path: match[2] });
  }
  return entries;
}

test("dry-run (--dry-run) liste assets + hashes sans rien écrire, uniquement des fichiers suivis", (t) => {
  const scratch = mkdtempSync(path.join(tmpdir(), "wa-install-dry-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const target = path.join(scratch, "target");

  const result = runCli(["--dry-run", "--target", target]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(target), false, "dry-run ne doit pas créer la cible");

  const entries = parseDryRunHashes(result.stdout);
  assert.ok(entries.length > 0, "aucun asset listé");
  assert.ok(entries.some((entry) => entry.path === "package.json"));

  const tracked = trackedFiles();
  for (const entry of entries) {
    assert.ok(tracked.has(entry.path), `asset non suivi par git : ${entry.path}`);
    assert.doesNotMatch(entry.path, /(^|\/)(node_modules|\.coverage|__pycache__)(\/|$)|\.egg-info(\/|$)/);
    const onDisk = readFileSync(path.join(ROOT, ...entry.path.split("/")));
    const expected = createHash("sha256").update(onDisk).digest("hex");
    assert.equal(entry.sha256, expected, `hash incohérent pour ${entry.path}`);
  }
});

test("install → doctor → upgrade → uninstall (manifeste sha256, cible configurable)", (t) => {
  const target = mkdtempSync(path.join(tmpdir(), "wa-install-target-"));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  writeFileSync(path.join(target, "keep.txt"), "foreign\n");

  const dry = runCli(["dry-run", "--target", target, "--json"]);
  assert.equal(dry.status, 0, dry.stderr);
  const expectedManifest = JSON.parse(dry.stdout).manifest;

  const install = runCli(["install", "--target", target]);
  assert.equal(install.status, 0, install.stderr);
  const manifestPath = path.join(target, MANIFEST_NAME);
  assert.ok(existsSync(manifestPath));
  const installed = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.deepEqual(installed.files, expectedManifest.files);
  assert.equal(readFileSync(path.join(target, "package.json"), "utf8"), readFileSync(path.join(ROOT, "package.json"), "utf8"));

  const healthy = runCli(["doctor", "--target", target, "--json"]);
  assert.equal(healthy.status, 0, healthy.stdout);
  assert.equal(JSON.parse(healthy.stdout).ok, true);

  writeFileSync(path.join(target, "package.json"), "{}\n");
  const broken = runCli(["doctor", "--target", target]);
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /hash divergent : package\.json/);

  const upgrade = runCli(["upgrade", "--target", target]);
  assert.equal(upgrade.status, 0, upgrade.stderr);
  assert.equal(readFileSync(path.join(target, "package.json"), "utf8"), readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(runCli(["doctor", "--target", target]).status, 0);

  const uninstall = runCli(["uninstall", "--target", target]);
  assert.equal(uninstall.status, 0, uninstall.stderr);
  assert.equal(existsSync(manifestPath), false);
  assert.equal(existsSync(path.join(target, "package.json")), false);
  assert.equal(readFileSync(path.join(target, "keep.txt"), "utf8"), "foreign\n");
});

test("install refuse un conflit sauf --force", (t) => {
  const target = mkdtempSync(path.join(tmpdir(), "wa-install-conflict-"));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  writeFileSync(path.join(target, "package.json"), "local\n");

  const refused = runCli(["install", "--target", target]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /CONFLIT package\.json/);
  assert.equal(existsSync(path.join(target, "README.md")), false, "aucune écriture partielle avant refus");
  assert.equal(readFileSync(path.join(target, "package.json"), "utf8"), "local\n");

  const forced = runCli(["install", "--target", target, "--force"]);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(readFileSync(path.join(target, "package.json"), "utf8"), readFileSync(path.join(ROOT, "package.json"), "utf8"));
});

test("usage invalide et double install", (t) => {
  assert.equal(runCli(["commande-inconnue"]).status, 2);
  assert.equal(runCli(["--target"]).status, 2);

  const target = mkdtempSync(path.join(tmpdir(), "wa-install-double-"));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  mkdirSync(target, { recursive: true });
  assert.equal(runCli(["install", "--target", target]).status, 0);
  const second = runCli(["install", "--target", target]);
  assert.equal(second.status, 1);
  assert.match(second.stderr, /upgrade/);
});
