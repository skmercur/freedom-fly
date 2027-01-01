"use client";

import dynamic from "next/dynamic";

/** Test bench for `game/water`. The `.dev.tsx` ending keeps it out of the shipped site. */
const WaterLab = dynamic(() => import("@/components/WaterLab").then((m) => m.WaterLab), { ssr: false });
export default function Page() {
  return <WaterLab />;
}
