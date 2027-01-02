/**
 * Build a self-contained, subfolder-safe HTML5 package for itch.io:
 *   1. Runs `next build` with NEXT_PUBLIC_ITCH_BUILD=1 (relative `./` asset URLs).
 *   2. Stages `out/` into `dist/itch/` without non-runtime host files or unused dev assets.
 *   3. Rewrites remaining root-absolute links in `index.html` & `site.webmanifest` to `./`.
 *   4. Validates itch.io HTML5 limits (<= 1,000 files, <= 500 MB, <= 200 MB/file, <= 240-char paths).
 *   5. Compresses `dist/itch/` into `dist/freedom-fly-itch.zip` with POSIX `/` paths & root `index.html`.
 */

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "out");
const STAGE_DIR = path.join(ROOT, "dist", "itch");
const ZIP_PATH = path.join(ROOT, "dist", "freedom-fly-itch.zip");

/** Non-runtime host files and unreferenced legacy assets excluded from the itch bundle. */
const EXCLUDED_REL = new Set([
  "_headers",
  "robots.txt",
  "sitemap.xml",
  "404.html",
  "404",
  "_not-found",
  "_not-found.html",
  "_not-found.txt",
  "index.txt",
  "models/terrain.glb",
  "models/terrain2.min.glb",
  "models/runway.glb",
  "models/landmark.glb",
  "models/pine.glb",
  "models/rock.glb",
  "textures/impostor_landmark.webp",
  "textures/impostor_pine.webp",
  "textures/impostor_rock.webp",
  "textures/trim_aviation_albedo.webp",
  "textures/trim_aviation_normal.webp",
  "textures/trim_aviation_orm.webp",
]);

function walkFiles(dir, base = dir, list = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, base, list);
    else list.push({ full, rel: path.relative(base, full).replace(/\\/g, "/") });
  }
  return list;
}

// --- Pure-Node POSIX ZIP writer (DEFLATE level 9, UTF-8, forward slashes) ---
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Files already compressed (WebP, MP3, GLB, PNG, WOFF2) store faster/smaller at level 1 or 6. */
const PRECOMPRESSED = /\.(webp|png|jpg|jpeg|mp3|woff2)$/i;

function writeZip(files, destPath) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const { full, rel } of files) {
    const raw = fs.readFileSync(full);
    const nameBuf = Buffer.from(rel, "utf8");
    const crc = crc32(raw);
    const method = PRECOMPRESSED.test(rel) ? 0 : 8; // STORE already-compressed media, DEFLATE code/json/glb/bin
    const data = method === 8 ? zlib.deflateRawSync(raw, { level: 9 }) : raw;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // signature
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0x5421, 12); // mod date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localChunks.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // signature
    central.writeUInt16LE(0x0314, 4); // version made by (UNIX)
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // UTF-8 flag
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5421, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file permissions
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }

  const centralSize = centralChunks.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(destPath, Buffer.concat([...localChunks, ...centralChunks, eocd]));
}

console.log("1/4 Building Next.js static export with relative itch.io paths...");
execSync("pnpm exec next build", {
  cwd: ROOT,
  stdio: "inherit",
  env: { ...process.env, NEXT_PUBLIC_ITCH_BUILD: "1" },
});

console.log("2/4 Staging subfolder-safe build in dist/itch/...");
fs.rmSync(STAGE_DIR, { recursive: true, force: true });
fs.mkdirSync(STAGE_DIR, { recursive: true });

for (const { full, rel } of walkFiles(OUT_DIR)) {
  const top = rel.split("/")[0];
  if (EXCLUDED_REL.has(rel) || EXCLUDED_REL.has(top) || rel.startsWith("__next.")) continue;
  const target = path.join(STAGE_DIR, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(full, target);
}

// Rewrite remaining root-absolute metadata/preload hrefs in index.html & RSC payloads
const indexPath = path.join(STAGE_DIR, "index.html");
let html = fs.readFileSync(indexPath, "utf8");
const ROOT_ASSET_RE = "(_next\\/|favicon|apple-touch-icon|site\\.webmanifest|web-app-manifest|showcase\\/)";
html = html.replace(new RegExp(`(href|src)="\\/${ROOT_ASSET_RE}`, "g"), '$1="./$2');
html = html.replace(new RegExp(`\\\\"(href|src)\\\\":\\\\"\\/${ROOT_ASSET_RE}`, "g"), '\\"$1\\":\\"./$2');
html = html.replace(/"\\\/_next\\\//g, '"./_next/');
// Ensure Next's webpack/turbopack runtime chunk path uses relative ./_next/
html = html.replaceAll('"/_next/', '"./_next/');
fs.writeFileSync(indexPath, html, "utf8");

// Rewrite `/_next/` strings and patch Turbopack web worker base URLs for subfolder hosting
let patchedWorkerLauncher = false;
let patchedWorkerBootstrap = false;
for (const { full, rel } of walkFiles(path.join(STAGE_DIR, "_next"))) {
  if (!/\.(js|css)$/.test(rel)) continue;
  const src = fs.readFileSync(full, "utf8");
  let nextSrc = src;
  if (rel.endsWith(".css")) {
    nextSrc = nextSrc.replaceAll("url(/_next/", "url(../../");
    nextSrc = nextSrc.replaceAll('url("/_next/', 'url("../../');
  } else {
    nextSrc = nextSrc.replaceAll('"/_next/', '"./_next/');
    // Resolve worker script URL against document URL (location.href), not origin root
    const launcherPatched = nextSrc.replace(
      /new URL\(([a-zA-Z0-9_$.]+\([a-zA-Z0-9_$,]+\)),location\.origin\)/g,
      "new URL($1,location.href)",
    );
    if (launcherPatched !== nextSrc) {
      patchedWorkerLauncher = true;
      nextSrc = launcherPatched;
    }
    // Inside turbopack-worker-*.js, resolve chunk URLs relative to app root (3 dirs above _next/static/chunks/)
    if (/turbopack-worker-.*\.js$/.test(rel)) {
      const workerPatched = nextSrc
        .replace(
          /function ([a-zA-Z0-9_$]+)\(([a-zA-Z0-9_$]+)\)\{var ([a-zA-Z0-9_$]+)=new URL\(\2,location\.origin\);/,
          'var _ffBase=new URL("../../..",location.href);function $1($2){var $3=new URL($2,_ffBase);',
        )
        .replace(
          /TURBOPACK_CHUNK_BASE_PATH:([a-zA-Z0-9_$]+\(2\))/,
          "TURBOPACK_CHUNK_BASE_PATH:new URL($1,_ffBase).pathname",
        );
      if (workerPatched !== nextSrc) {
        patchedWorkerBootstrap = true;
        nextSrc = workerPatched;
      }
    }
  }
  if (nextSrc !== src) fs.writeFileSync(full, nextSrc, "utf8");
}
if (!patchedWorkerLauncher || !patchedWorkerBootstrap) {
  throw new Error(
    `Failed to patch Turbopack worker subfolder resolution (launcher=${patchedWorkerLauncher}, bootstrap=${patchedWorkerBootstrap})`,
  );
}

const manifestPath = path.join(STAGE_DIR, "site.webmanifest");
if (fs.existsSync(manifestPath)) {
  const m = fs.readFileSync(manifestPath, "utf8").replaceAll('"/web-app-manifest', '"./web-app-manifest');
  fs.writeFileSync(manifestPath, m, "utf8");
}

console.log("3/4 Validating itch.io HTML5 limits...");
const stagedFiles = walkFiles(STAGE_DIR);
const totalBytes = stagedFiles.reduce((s, f) => s + fs.statSync(f.full).size, 0);
const maxFileBytes = Math.max(...stagedFiles.map((f) => fs.statSync(f.full).size));
const maxPathLen = Math.max(...stagedFiles.map((f) => f.rel.length));

if (!fs.existsSync(indexPath)) throw new Error("index.html missing at build root");
if (stagedFiles.length > 1000) throw new Error(`File count ${stagedFiles.length} exceeds itch.io 1,000 limit`);
if (totalBytes > 500 * 1024 * 1024) throw new Error("Extracted size exceeds itch.io 500 MB limit");
if (maxFileBytes > 200 * 1024 * 1024) throw new Error("Single file exceeds itch.io 200 MB limit");
if (maxPathLen > 240) throw new Error(`Path length ${maxPathLen} exceeds itch.io 240-char limit`);

console.log("4/4 Compressing dist/freedom-fly-itch.zip...");
writeZip(stagedFiles, ZIP_PATH);
const zipBytes = fs.statSync(ZIP_PATH).size;

console.log(
  `\n✓ itch.io HTML5 build ready:\n` +
    `  Folder: dist/itch/ (${stagedFiles.length} files, ${(totalBytes / 1024 / 1024).toFixed(2)} MB extracted)\n` +
    `  Zip:    dist/freedom-fly-itch.zip (${(zipBytes / 1024 / 1024).toFixed(2)} MB compressed)\n` +
    `  Limits: files ${stagedFiles.length}/1000, max file ${(maxFileBytes / 1024 / 1024).toFixed(2)}/200 MB, max path ${maxPathLen}/240 chars\n`,
);
