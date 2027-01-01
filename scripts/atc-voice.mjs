/**
 * Record the tower's phrases with the ElevenLabs CLI (`elevenlabs auth login`).
 *
 *   node scripts/atc-voice.mjs --voice "<voice name>" [--only id,id] [--force] [--dry-run]
 *
 * Only phrases whose wording, voice or settings changed are recorded again, so a
 * second run costs nothing. Credentials stay in the CLI; only the MP3 files and
 * lib/atcVoice.json are part of the site.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ATC_PHRASES } from "../lib/atcPhrases.ts";

const run = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "public/audio/atc");
const MANIFEST = path.join(ROOT, "lib/atcVoice.json");
const MODEL = "eleven_multilingual_v2";
const FORMAT = "mp3_44100_64";
const SETTINGS = { stability: 0.55, similarity_boost: 0.85, style: 0.1, use_speaker_boost: true, speed: 1.08 };
const PARALLEL = 3;

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const flag = (name) => process.argv.includes(`--${name}`);
const cli = async (...args) => (await run("elevenlabs", args, { maxBuffer: 1 << 24 })).stdout;

const voiceName = arg("voice");
if (!voiceName) throw new Error('Name the voice: --voice "<voice name>"');

const { voices } = JSON.parse(await cli("voices", "search", "--search", voiceName, "--format", "json"));
const matches = voices.filter((v) => v.name.toLowerCase() === voiceName.toLowerCase());
if (matches.length !== 1) throw new Error(`${matches.length} voices are called "${voiceName}"`);
const voice = matches[0].voice_id;

const only = arg("only")?.split(",");
const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : {};
const hash = (say) =>
  createHash("sha256").update(JSON.stringify([say, voice, MODEL, FORMAT, SETTINGS])).digest("hex").slice(0, 10);

const todo = Object.entries(ATC_PHRASES).filter(([id, p]) =>
  (!only || only.includes(id)) &&
  (flag("force") || manifest[id] !== hash(p.say) || !existsSync(path.join(OUT, `${id}.mp3`))));
const cost = todo.reduce((n, [, p]) => n + p.say.length, 0);
console.log(`${todo.length} of ${Object.keys(ATC_PHRASES).length} phrases to record, ${cost} characters`);
if (flag("dry-run") || todo.length === 0) process.exit();

const plan = JSON.parse(await cli("user", "subscription", "get", "--format", "json"));
const left = plan.character_limit - plan.character_count;
if (cost > left) throw new Error(`Only ${left} characters left on the plan`);

mkdirSync(OUT, { recursive: true });
const save = () =>
  writeFileSync(MANIFEST, `${JSON.stringify(Object.fromEntries(Object.entries(manifest).sort()), null, 2)}\n`);

const queue = [...todo];
const failed = [];
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  for (let job = queue.shift(); job; job = queue.shift()) {
    const [id, { say }] = job;
    const file = path.join(OUT, `${id}.mp3`);
    try {
      await cli("text-to-speech", "convert", "--voice-id", voice, "--text", say, "--model-id", MODEL,
        "--output-format", FORMAT, "--voice-settings", JSON.stringify(SETTINGS), "--output", file);
      if (statSync(file).size < 2000) throw new Error("empty recording");
      manifest[id] = hash(say);
      save();
    } catch (e) {
      failed.push(id);
      console.error(`${id}: ${String(e.stdout || e.stderr || e.message).slice(0, 300)}`);
    }
  }
}));

// Drop recordings of phrases that no longer exist.
for (const f of readdirSync(OUT)) if (f.endsWith(".mp3") && !ATC_PHRASES[f.slice(0, -4)]) rmSync(path.join(OUT, f));
for (const id of Object.keys(manifest)) if (!ATC_PHRASES[id]) delete manifest[id];
save();
console.log(`${todo.length - failed.length} recorded, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
