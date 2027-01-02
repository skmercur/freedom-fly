import type { NextConfig } from "next";
import path from "node:path";

const isItch = process.env.NEXT_PUBLIC_ITCH_BUILD === "1";

const nextConfig: NextConfig = {
  // The game is fully client-side (one static route, no SSR/API), so build a
  // plain static export into `out/`. Any static host (Netlify, Pages, S3…)
  // can serve it without a Next.js server runtime.
  output: "export",
  // itch.io serves HTML5 games from a subfolder (/html/<id>/), so asset URLs
  // must stay relative to index.html.
  ...(isItch ? { assetPrefix: "./" } : {}),

  // Test pages end in `.dev.tsx`: they exist under `pnpm dev` and never ship.
  pageExtensions: process.env.NODE_ENV === "development" ? ["dev.tsx", "tsx", "ts"] : ["tsx", "ts"],

  // A parent directory also contains a lockfile, so Next would otherwise infer
  // the workspace root two levels up (breaking module/TS resolution). Pin the
  // root to this project.
  turbopack: {
    root: path.resolve(__dirname),
  },
};

export default nextConfig;
