/**
 * Everything the tower can say.
 *
 * `say` is spoken once by scripts/atc-voice.mjs (ElevenLabs) into
 * public/audio/atc/<id>.mp3; `show` is the caption. A transmission strings
 * several phrases together, so real wind, headings and distances need only a
 * small set of recordings. Plain Node loads this file: no path aliases here.
 */
export interface AtcPhrase {
  readonly say: string;
  readonly show: string;
}

const DIGITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "niner"];
const spell = (n: number): string => String(n).padStart(3, "0").split("").map((d) => DIGITS[Number(d)]).join(" ");
const pad = (n: number): string => String(n).padStart(3, "0");

const WORDS: Record<number, string> = {
  1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven", 8: "eight", 9: "nine", 10: "ten",
  12: "twelve", 15: "fifteen", 20: "twenty", 25: "twenty five", 30: "thirty", 35: "thirty five", 40: "forty",
};

/** Recorded wind speeds (knots) and airfield distances (km). */
export const WIND_SPEEDS = [3, 5, 8, 10, 12, 15, 20, 25, 30, 35, 40] as const;
export const DISTANCES = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15] as const;
/** The valley wind only ever comes from this sector (degrees). */
export const WIND_FROM = [130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230] as const;

const phrases: Record<string, AtcPhrase> = {
  callsign: { say: "Freedom one two three,", show: "Freedom 123," },
  hello: { say: "Freedom tower, good day.", show: "Freedom Tower, good day." },
  radar: {
    say: "Freedom tower, radar contact. Enjoy the valley. Call me when you want to land.",
    show: "Freedom Tower, radar contact. Enjoy the valley. Call me when you want to land.",
  },
  takeoff: { say: "Runway one eight, cleared for takeoff.", show: "runway 18, cleared for takeoff." },
  airborne: { say: "You are airborne. Turn at your discretion. Have a good flight.", show: "you are airborne. Turn at your discretion. Have a good flight." },
  "turn-left": { say: "Turn left,", show: "turn left," },
  "turn-right": { say: "Turn right,", show: "turn right," },
  continue: { say: "Continue ahead,", show: "continue ahead," },
  river: { say: "Follow the river south. You will land on runway three six.", show: "Follow the river south. You will land on runway 36." },
  expect: { say: "Expect runway three six.", show: "Expect runway 36." },
  land: { say: "Runway three six, cleared to land.", show: "runway 36, cleared to land." },
  gear: { say: "Check your landing gear! It is still up.", show: "check your landing gear! It is still up." },
  around: { say: "Go around! I say again, go around. Climb, and turn left to the river.", show: "go around! I say again, go around. Climb, and turn left to the river." },
  terrain: { say: "Terrain ahead! Climb now!", show: "terrain ahead! Climb now!" },
  welcome: { say: "Welcome back. Nice landing.", show: "welcome back. Nice landing." },
  outlanding: { say: "I see you on the ground outside the airfield. Take off when you are ready.", show: "I see you on the ground outside the airfield. Take off when you are ready." },
  leaving: { say: "You are leaving my airspace. Radar service ends. Safe flight.", show: "you are leaving my airspace. Radar service ends. Safe flight." },
  returning: { say: "Radar contact again. Welcome back.", show: "radar contact again. Welcome back." },
  lost: { say: "Do you read? Freedom one two three, do you read?", show: "do you read? Freedom 123, do you read?" },
  emergency: { say: "All stations, aircraft down. Emergency services are on the way.", show: "All stations, aircraft down. Emergency services are on the way." },
  calm: { say: "Wind calm.", show: "wind calm," },
  "wind-check": { say: "New wind.", show: "new wind." },
};

for (const d of WIND_FROM) phrases[`wind-${pad(d)}`] = { say: `Wind ${spell(d)} degrees,`, show: `wind ${pad(d)}°` };
for (const k of WIND_SPEEDS) phrases[`knots-${k}`] = { say: `at ${WORDS[k]} knots.`, show: `at ${k} kt,` };
for (let h = 10; h <= 360; h += 10) phrases[`heading-${pad(h)}`] = { say: `heading ${spell(h)}.`, show: `heading ${pad(h)}°.` };
for (const d of DISTANCES) {
  phrases[`field-${d}`] = {
    say: `The airfield is ${WORDS[d]} kilometer${d === 1 ? "" : "s"} away.`,
    show: `the airfield is ${d} km away.`,
  };
}

export const ATC_PHRASES: Readonly<Record<string, AtcPhrase>> = phrases;
