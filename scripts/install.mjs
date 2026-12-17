#!/usr/bin/env node
/**
 * install.mjs — installeur manifesté du kit weekly-advisor.
 *
 * Le manifeste est construit à partir de `git ls-files` : seuls les fichiers
 * suivis par git sont installés et hachés (sha256). Aucun artefact local
 * (.coverage, *.egg-info, node_modules, __pycache__, tests temporaires) ne peut
 * donc entrer dans le manifeste, même sur un arbre de travail sale.
 *
 * Sous-commandes :
 *   dry-run    liste les assets et leurs hashes, n'écrit rien
 *   install    installe le kit dans la cible + écrit le manifeste sha256
 *   upgrade    met à jour une installation existante et élague les fichiers retirés
 *   doctor     vérifie l'intégrité de l'installation (manifeste + hashes)
 *   uninstall  retire les fichiers du manifeste et le manifeste lui-même
 *
 * Usage détaillé : `scripts/install.mjs --help`.
 * Codes de sortie : 0 succès, 1 erreur/problème, 2 usage invalide.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST_NAME = ".weekly-advisor-manifest.json";
const DEFAULT_TARGET = path.resolve(KIT_ROOT, "..", "Adeo");
const COMMANDS = new Set(["dry-run", "install", "upgrade", "doctor", "uninstall"]);

class CliUsageError extends Error {}
class InstallError extends Error {}

const HELP = `install.mjs — installeur manifesté du kit weekly-advisor.

Sous-commandes :
  dry-run              liste les assets (git ls-files) et leurs sha256, n'écrit rien
  install              installe dans la cible et écrit ${MANIFEST_NAME}
  upgrade              applique les ajouts/modifications/suppressions depuis le kit
  doctor               vérifie le manifeste et les hashes de la cible
  uninstall            supprime les fichiers installés et le manifeste

Options :
  --target <dir>       cible de l'installation (défaut : $WEEKLY_INSTALL_TARGET,
                       puis $WEEKLY_SYNC_TARGET, puis ${DEFAULT_TARGET})
  --dry-run            simule l'opération demandée sans écrire
  --force              autorise install à écraser un fichier cible différent
  --json               sortie JSON (dry-run et doctor)
  -h, --help           affiche cette aide

Le manifeste ne contient QUE des fichiers suivis par git (\`git ls-files\`).
Codes de sortie : 0 succès, 1 erreur/problème, 2 usage invalide.`;

// ─────────────────────────────── utilitaires ───────────────────────────────

function fail(message) {
  throw new InstallError(message);
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function lessThan(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toFsPath(root, relPosix) {
  return path.join(root, ...relPosix.split("/"));
}

/** Valide qu'un chemin relatif de manifeste reste confiné dans la cible. */
function assertSafeRelative(rel, context) {
  if (
    typeof rel !== "string" ||
    rel.length === 0 ||
    rel.includes("\0") ||
    rel.includes("\\") ||
    rel.startsWith("/") ||
    rel.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
  ) {
    fail(`${context} : chemin relatif invalide (${JSON.stringify(rel)})`);
  }
}

function targetFilePath(target, rel) {
  assertSafeRelative(rel, "Manifeste");
  const resolved = path.resolve(target, ...rel.split("/"));
  const relBack = path.relative(target, resolved);
  if (relBack.startsWith("..") || path.isAbsolute(relBack)) {
    fail(`Chemin hors cible refusé : ${rel}`);
  }
  return resolved;
}

/** Refuse une cible égale à la racine du kit ou imbriquée avec elle. */
function assertSafeTarget(target) {
  const relKitToTarget = path.relative(KIT_ROOT, target);
  if (relKitToTarget === "" || (!relKitToTarget.startsWith("..") && !path.isAbsolute(relKitToTarget))) {
    fail(`La cible ne peut pas être le kit lui-même ou un dossier à l'intérieur : ${target}`);
  }
  const relTargetToKit = path.relative(target, KIT_ROOT);
  if (relTargetToKit === "" || (!relTargetToKit.startsWith("..") && !path.isAbsolute(relTargetToKit))) {
    fail(`La cible ne peut pas contenir le kit : ${target}`);
  }
}

// ─────────────────────────────── manifeste ──────────────────────────────────

/** Fichiers suivis par git uniquement, rel posix triés, présents sur disque. */
function gitTrackedFiles() {
  let raw;
  try {
    raw = execFileSync("git", ["-C", KIT_ROOT, "ls-files", "-z"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const detail = error?.stderr ? String(error.stderr).trim() : String(error?.message ?? error);
    fail(`git ls-files a échoué dans ${KIT_ROOT} : ${detail}`);
  }
  // Une suppression non stagée reste listée par `git ls-files` : le fichier
  // n'existe plus sur disque et ne doit pas être installé (arbre en cours de
  // migration). Le manifeste ne contient que ce qui est réellement présent.
  const files = raw
    .split("\0")
    .filter((entry) => entry.length > 0 && existsSync(toFsPath(KIT_ROOT, entry)));
  files.sort(lessThan);
  for (const rel of files) {
    assertSafeRelative(rel, "git ls-files");
    const stat = lstatSync(toFsPath(KIT_ROOT, rel));
    if (!stat.isFile()) {
      fail(`Fichier suivi non régulier (symlink/sous-module non supporté) : ${rel}`);
    }
  }
  return files;
}

function buildManifest() {
  const files = gitTrackedFiles().map((rel) => {
    const abs = toFsPath(KIT_ROOT, rel);
    return {
      path: rel,
      sha256: sha256File(abs),
      size: statSync(abs).size,
    };
  });
  return { version: 1, algorithm: "sha256", files };
}

function loadManifest(target) {
  const manifestPath = path.join(target, MANIFEST_NAME);
  if (!existsSync(manifestPath)) {
    fail(`Manifeste absent : ${manifestPath} (lancer « install » d'abord)`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    fail(`Manifeste illisible (${manifestPath}) : ${error.message}`);
  }
  if (!isPlainObject(parsed) || parsed.version !== 1) {
    fail(`Manifeste invalide (${manifestPath}) : version attendue 1`);
  }
  if (parsed.algorithm !== undefined && parsed.algorithm !== "sha256") {
    fail(`Manifeste invalide (${manifestPath}) : algorithme ${String(parsed.algorithm)} non supporté`);
  }
  if (!Array.isArray(parsed.files)) {
    fail(`Manifeste invalide (${manifestPath}) : champ « files » attendu`);
  }
  const seen = new Set();
  const files = parsed.files.map((entry) => {
    if (!isPlainObject(entry)) {
      fail(`Manifeste invalide (${manifestPath}) : entrée non objet`);
    }
    assertSafeRelative(entry.path, `Manifeste ${manifestPath}`);
    if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      fail(`Manifeste invalide (${manifestPath}) : sha256 invalide pour ${entry.path}`);
    }
    if (typeof entry.size !== "number" || !Number.isInteger(entry.size) || entry.size < 0) {
      fail(`Manifeste invalide (${manifestPath}) : taille invalide pour ${entry.path}`);
    }
    if (seen.has(entry.path)) {
      fail(`Manifeste invalide (${manifestPath}) : doublon ${entry.path}`);
    }
    seen.add(entry.path);
    return { path: entry.path, sha256: entry.sha256, size: entry.size };
  });
  return { version: 1, algorithm: "sha256", files };
}

function writeManifest(target, manifest) {
  const manifestPath = path.join(target, MANIFEST_NAME);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifestPath;
}

function copyAsset(rel, expectedSha256) {
  const src = toFsPath(KIT_ROOT, rel);
  const dst = targetFilePath(activeTarget, rel);
  mkdirSync(path.dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  chmodSync(dst, statSync(src).mode & 0o777);
  const written = sha256File(dst);
  if (written !== expectedSha256) {
    fail(`Hash inattendu après copie de ${rel} (${written} ≠ ${expectedSha256})`);
  }
}

/** Répertoire cible courant (fixé après parsing des arguments). */
let activeTarget = null;

function removeEmptyParents(target, rels) {
  const dirs = new Set();
  for (const rel of rels) {
    let dir = path.posix.dirname(rel);
    while (dir !== "." && dir !== "/" && dir.length > 0) {
      dirs.add(dir);
      dir = path.posix.dirname(dir);
    }
  }
  const sorted = [...dirs].sort((a, b) => b.split("/").length - a.split("/").length || lessThan(a, b));
  for (const relDir of sorted) {
    const abs = targetFilePath(target, relDir);
    if (!existsSync(abs)) continue;
    if (!statSync(abs).isDirectory()) continue;
    try {
      rmdirSync(abs);
    } catch {
      // répertoire non vide ou disparu : rien à faire
    }
  }
}

// ─────────────────────────────── commandes ──────────────────────────────────

function cmdDryRun(opts) {
  const manifest = buildManifest();
  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify(
        { command: "dry-run", kit: KIT_ROOT, target: opts.target, manifest },
        null,
        2,
      )}\n`,
    );
    return 0;
  }
  process.stdout.write(`Kit:    ${KIT_ROOT}\n`);
  process.stdout.write(`Cible:  ${opts.target}\n`);
  process.stdout.write(`Mode:   dry-run (aucune écriture)\n`);
  process.stdout.write(`Assets: ${manifest.files.length} fichiers suivis par git\n`);
  for (const entry of manifest.files) {
    process.stdout.write(`${entry.sha256}  ${entry.path}\n`);
  }
  return 0;
}

function cmdInstall(opts) {
  const manifestPath = path.join(opts.target, MANIFEST_NAME);
  if (existsSync(opts.target)) {
    if (!statSync(opts.target).isDirectory()) {
      fail(`La cible existe et n'est pas un répertoire : ${opts.target}`);
    }
    if (existsSync(manifestPath)) {
      fail(`Installation déjà présente dans ${opts.target} — utiliser « upgrade »`);
    }
  }

  const manifest = buildManifest();
  const conflicts = [];
  const toWrite = [];
  let unchanged = 0;
  for (const entry of manifest.files) {
    const dst = targetFilePath(opts.target, entry.path);
    if (existsSync(dst)) {
      if (!statSync(dst).isFile()) {
        conflicts.push(`${entry.path} (cible non fichier)`);
        continue;
      }
      const current = sha256File(dst);
      if (current === entry.sha256) {
        unchanged += 1;
        continue;
      }
      if (!opts.force) {
        conflicts.push(entry.path);
        continue;
      }
    }
    toWrite.push(entry);
  }
  if (conflicts.length > 0) {
    for (const rel of conflicts) process.stderr.write(`CONFLIT ${rel}\n`);
    fail(
      `${conflicts.length} fichier(s) existant(s) diffèrent dans la cible — relancer avec --force pour écraser`,
    );
  }

  if (opts.dryRun) {
    process.stdout.write(`Mode:   dry-run (aucune écriture)\n`);
    process.stdout.write(`Cible:  ${opts.target}\n`);
    process.stdout.write(
      `Plan:   ${toWrite.length} écrit(s), ${unchanged} inchangé(s), manifeste ${manifestPath}\n`,
    );
    return 0;
  }

  mkdirSync(opts.target, { recursive: true });
  for (const entry of toWrite) {
    copyAsset(entry.path, entry.sha256);
  }
  writeManifest(opts.target, manifest);
  process.stdout.write(
    `Installé ${toWrite.length} fichier(s) (${unchanged} inchangé(s)) dans ${opts.target}\n`,
  );
  process.stdout.write(`Manifeste: ${manifestPath} (${manifest.files.length} entrées sha256)\n`);
  return 0;
}

function cmdUpgrade(opts) {
  if (!existsSync(opts.target) || !statSync(opts.target).isDirectory()) {
    fail(`Cible absente ou non répertoire : ${opts.target}`);
  }
  const oldManifest = loadManifest(opts.target);
  const oldMap = new Map(oldManifest.files.map((entry) => [entry.path, entry]));
  const manifest = buildManifest();
  const newPaths = new Set(manifest.files.map((entry) => entry.path));

  const added = [];
  const updated = [];
  let unchanged = 0;
  for (const entry of manifest.files) {
    const dst = targetFilePath(opts.target, entry.path);
    if (!existsSync(dst) || !statSync(dst).isFile()) {
      added.push(entry);
      continue;
    }
    if (sha256File(dst) === entry.sha256) {
      unchanged += 1;
      continue;
    }
    updated.push(entry);
  }
  const removed = oldManifest.files
    .map((entry) => entry.path)
    .filter((rel) => !newPaths.has(rel) && oldMap.has(rel));

  if (opts.dryRun) {
    process.stdout.write(`Mode:   dry-run (aucune écriture)\n`);
    process.stdout.write(`Cible:  ${opts.target}\n`);
    process.stdout.write(
      `Plan:   ${added.length} ajout(s), ${updated.length} mise(s) à jour, ${removed.length} suppression(s), ${unchanged} inchangé(s)\n`,
    );
    for (const entry of added) process.stdout.write(`+ ${entry.path}\n`);
    for (const entry of updated) process.stdout.write(`~ ${entry.path}\n`);
    for (const rel of removed) process.stdout.write(`- ${rel}\n`);
    return 0;
  }

  for (const entry of added) copyAsset(entry.path, entry.sha256);
  for (const entry of updated) copyAsset(entry.path, entry.sha256);
  for (const rel of removed) {
    const dst = targetFilePath(opts.target, rel);
    if (existsSync(dst) && statSync(dst).isFile()) unlinkSync(dst);
  }
  removeEmptyParents(opts.target, removed);
  const manifestPath = writeManifest(opts.target, manifest);
  process.stdout.write(
    `Mis à jour dans ${opts.target} : ${added.length} ajout(s), ${updated.length} mise(s) à jour, ${removed.length} suppression(s), ${unchanged} inchangé(s)\n`,
  );
  process.stdout.write(`Manifeste: ${manifestPath} (${manifest.files.length} entrées sha256)\n`);
  return 0;
}

function cmdDoctor(opts) {
  const problems = [];
  const infos = [];

  if (!existsSync(opts.target) || !statSync(opts.target).isDirectory()) {
    problems.push(`cible absente ou non répertoire : ${opts.target}`);
  } else {
    let installed = null;
    try {
      installed = loadManifest(opts.target);
    } catch (error) {
      if (error instanceof InstallError) problems.push(error.message);
      else throw error;
    }

    const source = buildManifest();
    const sourceMap = new Map(source.files.map((entry) => [entry.path, entry]));

    if (installed !== null) {
      for (const entry of installed.files) {
        if (!sourceMap.has(entry.path)) {
          problems.push(`entrée du manifeste non suivie par git dans le kit : ${entry.path}`);
        }
        const dst = targetFilePath(opts.target, entry.path);
        if (!existsSync(dst) || !statSync(dst).isFile()) {
          problems.push(`fichier manquant : ${entry.path}`);
        } else {
          const actual = sha256File(dst);
          if (actual !== entry.sha256) {
            problems.push(`hash divergent : ${entry.path} (attendu ${entry.sha256}, obtenu ${actual})`);
          }
        }
      }

      const installedPaths = new Set(installed.files.map((entry) => entry.path));
      let pendingAdd = 0;
      let pendingUpdate = 0;
      for (const entry of source.files) {
        const old = installed.files.find((item) => item.path === entry.path);
        if (!old) pendingAdd += 1;
        else if (old.sha256 !== entry.sha256) pendingUpdate += 1;
      }
      let pendingRemove = 0;
      for (const entry of installed.files) {
        if (!sourceMap.has(entry.path)) pendingRemove += 1;
      }
      if (pendingAdd + pendingUpdate + pendingRemove > 0) {
        infos.push(
          `mise à jour disponible (${pendingAdd} ajout(s), ${pendingUpdate} modif(s), ${pendingRemove} obsolète(s))`,
        );
      }
    }
  }

  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          command: "doctor",
          target: opts.target,
          ok: problems.length === 0,
          problems,
          infos,
        },
        null,
        2,
      )}\n`,
    );
    return problems.length === 0 ? 0 : 1;
  }

  for (const message of infos) process.stdout.write(`INFO ${message}\n`);
  for (const message of problems) process.stdout.write(`PROBLEM ${message}\n`);
  if (problems.length === 0) {
    process.stdout.write(`OK installation saine dans ${opts.target}\n`);
    return 0;
  }
  process.stdout.write(`FAIL ${problems.length} problème(s) détecté(s) dans ${opts.target}\n`);
  return 1;
}

function cmdUninstall(opts) {
  if (!existsSync(opts.target) || !statSync(opts.target).isDirectory()) {
    fail(`Cible absente ou non répertoire : ${opts.target}`);
  }
  const installed = loadManifest(opts.target);
  const removed = [];
  const missing = [];
  for (const entry of installed.files) {
    const dst = targetFilePath(opts.target, entry.path);
    if (existsSync(dst) && statSync(dst).isFile()) removed.push(entry.path);
    else missing.push(entry.path);
  }
  if (opts.dryRun) {
    process.stdout.write(`Mode:   dry-run (aucune écriture)\n`);
    process.stdout.write(`Cible:  ${opts.target}\n`);
    process.stdout.write(
      `Plan:   ${removed.length} suppression(s), ${missing.length} déjà absent(s), manifeste retiré\n`,
    );
    return 0;
  }
  for (const rel of removed) {
    unlinkSync(targetFilePath(opts.target, rel));
  }
  removeEmptyParents(opts.target, removed);
  unlinkSync(path.join(opts.target, MANIFEST_NAME));
  process.stdout.write(
    `Désinstallé ${removed.length} fichier(s) de ${opts.target} (${missing.length} déjà absent(s))\n`,
  );
  return 0;
}

// ─────────────────────────────── CLI ────────────────────────────────────────

function parseArgs(argv) {
  const opts = {
    command: null,
    target: null,
    dryRun: false,
    force: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--force") {
      opts.force = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--target") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new CliUsageError("--target attend une valeur");
      }
      opts.target = value;
      i += 1;
    } else if (arg.startsWith("--target=")) {
      const value = arg.slice("--target=".length);
      if (value.length === 0) throw new CliUsageError("--target attend une valeur");
      opts.target = value;
    } else if (arg.startsWith("-")) {
      throw new CliUsageError(`Option inconnue : ${arg}`);
    } else if (opts.command === null) {
      opts.command = arg;
    } else {
      throw new CliUsageError(`Argument inattendu : ${arg}`);
    }
  }
  if (opts.help) return opts;
  if (opts.command === null) {
    if (opts.dryRun) opts.command = "dry-run";
    else throw new CliUsageError("sous-commande manquante");
  }
  if (!COMMANDS.has(opts.command)) {
    throw new CliUsageError(`sous-commande inconnue : ${opts.command}`);
  }
  return opts;
}

function resolveTarget(opts) {
  const raw =
    opts.target ??
    process.env.WEEKLY_INSTALL_TARGET ??
    process.env.WEEKLY_SYNC_TARGET ??
    DEFAULT_TARGET;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new CliUsageError("cible vide");
  }
  const resolved = path.resolve(raw);
  assertSafeTarget(resolved);
  return resolved;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    if (error instanceof CliUsageError) {
      process.stderr.write(`ERREUR ${error.message}\n\n${HELP}\n`);
      return 2;
    }
    throw error;
  }
  if (opts.help) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  try {
    opts.target = resolveTarget(opts);
    activeTarget = opts.target;
    switch (opts.command) {
      case "dry-run":
        if (opts.force) throw new CliUsageError("--force n'a pas de sens avec dry-run");
        return cmdDryRun(opts);
      case "install":
        return cmdInstall(opts);
      case "upgrade":
        if (opts.json) throw new CliUsageError("--json n'est pas supporté par upgrade");
        return cmdUpgrade(opts);
      case "doctor":
        return cmdDoctor(opts);
      case "uninstall":
        if (opts.force || opts.json) {
          throw new CliUsageError("--force/--json non supportés par uninstall");
        }
        return cmdUninstall(opts);
      default:
        throw new CliUsageError(`sous-commande inconnue : ${opts.command}`);
    }
  } catch (error) {
    if (error instanceof CliUsageError) {
      process.stderr.write(`ERREUR ${error.message}\n\n${HELP}\n`);
      return 2;
    }
    if (error instanceof InstallError) {
      process.stderr.write(`ERREUR ${error.message}\n`);
      return 1;
    }
    process.stderr.write(`ERREUR inattendue : ${error?.stack ?? String(error)}\n`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
