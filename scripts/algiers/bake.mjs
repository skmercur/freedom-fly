/**
 * Turns the downloads of fetch.py into what the game loads.
 *
 *   node scripts/algiers/bake.mjs <data_dir>     then open http://127.0.0.1:4180
 *
 * The page rasterises and encodes (a browser canvas is the best tool at hand)
 * and posts the results back: lib/algiers.json, public/data/algiers.bin and
 * public/textures/algiers_{albedo,mask}[_half].webp.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const data = path.resolve(process.argv[2] ?? "data");
const OUT = {
  "algiers.json": "lib/algiers.json",
  "algiers.bin": "public/data/algiers.bin",
  "algiers_albedo.webp": "public/textures/algiers_albedo.webp",
  "algiers_mask.webp": "public/textures/algiers_mask.webp",
  "algiers_albedo_half.webp": "public/textures/algiers_albedo_half.webp",
  "algiers_mask_half.webp": "public/textures/algiers_mask_half.webp",
};
http
  .createServer((req, res) => {
    const name = path.basename(decodeURIComponent(req.url.split("?")[0]));
    if (req.method === "POST") {
      const to = OUT[name] ? path.join(root, OUT[name]) : path.join(data, name);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      req.pipe(fs.createWriteStream(to)).on("finish", () => {
        console.log(name, fs.statSync(to).size);
        res.end("ok");
      });
      return;
    }
    if (name === "list") return res.end(JSON.stringify(fs.readdirSync(data)));
    const file = req.url === "/" ? path.join(import.meta.dirname, "bake.html") : path.join(data, name);
    res.setHeader("content-type", req.url === "/" ? "text/html" : "application/octet-stream");
    fs.createReadStream(file).on("error", () => res.writeHead(404).end()).pipe(res);
  })
  .listen(4180, "127.0.0.1", () => console.log("open http://127.0.0.1:4180"));
