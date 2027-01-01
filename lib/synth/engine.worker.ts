import { renderEngineLoops } from "@/lib/synth/engineModel";

/** Renders the engine loops away from the main thread, once. */
const loops = renderEngineLoops();
const transfer = [...loops.exhaust, ...loops.propeller].flatMap((l) => [l.left.buffer, l.right.buffer]);
(self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(loops, transfer);

export {};
