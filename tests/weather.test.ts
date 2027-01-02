import { describe, expect, it } from "vitest";
import { pickWeatherTier } from "@/game/systems/quality";
import {
  algeriaClockFromMs,
  computeLunarPosition,
  computeSolarPosition,
  computeSunEvents,
  evaluateSkyPalette,
  setDevHourOverride,
  stepSkyTime,
} from "@/game/systems/skyTime";
import {
  evaluateAlgeriaClimatology,
  interpretOpenMeteo,
  meteoWindToWorldRad,
  onThunder,
  resetWeatherState,
  stepWeather,
} from "@/game/systems/weather";

const ALGIERS_LAT = 36.765;
const ALGIERS_LON = 3.075;
const TAMANRASSET_LAT = 22.785;
const TAMANRASSET_LON = 5.522;

describe("astronomical Algeria day/night cycle", () => {
  it("converts UTC timestamps to Algeria CET (UTC+1, no DST)", () => {
    const winter = algeriaClockFromMs(Date.UTC(2026, 0, 15, 11, 30, 0));
    expect(winter.hours).toBeCloseTo(12.5, 4);
    expect(winter.hhmm).toBe("12:30");
    expect(winter.dayOfYear).toBe(15);

    const summer = algeriaClockFromMs(Date.UTC(2026, 6, 15, 23, 15, 0));
    expect(summer.hours).toBeCloseTo(0.25, 4);
    expect(summer.hhmm).toBe("00:15");
    expect(summer.day).toBe(16);
  });

  it("places the sun east at sunrise, south at noon, west at sunset, and below at midnight", () => {
    const events = computeSunEvents(172, ALGIERS_LAT, ALGIERS_LON);
    expect(events.sunrise).toBeGreaterThan(5);
    expect(events.sunrise).toBeLessThan(6.5);
    expect(events.sunset).toBeGreaterThan(19.5);
    expect(events.sunset).toBeLessThan(21);

    const morning = computeSolarPosition(172, events.sunrise + 0.5, ALGIERS_LAT, ALGIERS_LON);
    expect(morning.x).toBeGreaterThan(0.5); // East (+X)
    expect(morning.y).toBeGreaterThan(0);

    const noon = computeSolarPosition(172, events.noon, ALGIERS_LAT, ALGIERS_LON);
    expect(noon.y).toBeGreaterThan(0.9); // High summer sun in Algiers (~76°)
    expect(noon.z).toBeGreaterThan(0); // South (+Z)

    const evening = computeSolarPosition(172, events.sunset - 0.5, ALGIERS_LAT, ALGIERS_LON);
    expect(evening.x).toBeLessThan(-0.5); // West (-X)
    expect(evening.y).toBeGreaterThan(0);

    const midnight = computeSolarPosition(172, 1, ALGIERS_LAT, ALGIERS_LON);
    expect(midnight.y).toBeLessThan(-0.2);

    // Summer daylight in Algiers is longer than winter daylight.
    const winterEvents = computeSunEvents(355, ALGIERS_LAT, ALGIERS_LON);
    expect(events.sunset - events.sunrise).toBeGreaterThan(
      winterEvents.sunset - winterEvents.sunrise + 3,
    );
  });

  it("computes normalized lunar direction and valid illumination fraction", () => {
    const moon = computeLunarPosition(
      Date.UTC(2026, 5, 20, 22, 0, 0),
      171,
      23,
      ALGIERS_LAT,
      ALGIERS_LON,
    );
    const len = Math.hypot(moon.body.x, moon.body.y, moon.body.z);
    expect(len).toBeCloseTo(1, 4);
    expect(moon.illumination).toBeGreaterThanOrEqual(0);
    expect(moon.illumination).toBeLessThanOrEqual(1);
  });

  it("transitions sky palette realistically from midday through sunset to starry night", () => {
    const day = evaluateSkyPalette(0.8, -0.5, 0.5, 0, 0, 0, 1);
    const sunset = evaluateSkyPalette(0.03, -0.2, 0.5, 0, 0, 0, 0.5);
    const night = evaluateSkyPalette(-0.35, 0.6, 0.9, 0, 0, 0, 0);
    const storm = evaluateSkyPalette(0.8, -0.5, 0.5, 1, 0, 0.9, 1);

    expect(day.nightFactor).toBe(0);
    expect(day.starIntensity).toBe(0);
    expect(day.sunIntensity).toBeGreaterThan(4);

    // Sunset warms sun light dramatically (red > blue) and boosts twilight factor.
    expect(sunset.sunColor[0]).toBeGreaterThan(sunset.sunColor[2] * 2);
    expect(sunset.twilightFactor).toBeGreaterThan(0.5);

    // Night dims sun to zero, reveals stars, and illuminates with restrained cool moonlight.
    expect(night.sunIntensity).toBe(0);
    expect(night.nightFactor).toBe(1);
    expect(night.starIntensity).toBeGreaterThan(0.9);
    expect(night.moonIntensity).toBeGreaterThan(0.15);
    expect(night.moonIntensity).toBeLessThan(0.3);
    expect(night.moonColor[2]).toBeGreaterThan(night.moonColor[0]);

    // Overcast cuts direct sun & obscures stars; lightning boosts ambient fill.
    expect(storm.sunIntensity).toBeLessThan(day.sunIntensity * 0.35);
    expect(storm.envIntensity).toBeGreaterThan(1.5);
    expect(evaluateSkyPalette(-0.35, 0.6, 0.9, 0.9, 0, 0, 0).starIntensity).toBe(0);
  });

  it("locks front-page demo to daylight while driving live Algeria astronomy during flight", () => {
    setDevHourOverride(null);
    const midnightUtc = Date.UTC(2026, 0, 10, 23, 0, 0); // 00:00 CET in Algeria
    const demoSky = stepSkyTime(0.016, "live", true, true, ALGIERS_LAT, ALGIERS_LON, 0, 0, 0, midnightUtc);
    expect(demoSky.palette.nightFactor).toBe(0);
    expect(demoSky.sunDirection.y).toBeGreaterThan(0.4);

    const liveNight = stepSkyTime(0.016, "live", true, false, ALGIERS_LAT, ALGIERS_LON, 0, 0, 0, midnightUtc);
    expect(liveNight.isAlgeriaLive).toBe(true);
    expect(liveNight.palette.nightFactor).toBe(1);
    expect(liveNight.moonIsKey).toBe(true);
    expect(liveNight.keyLightDirection.y).toBeGreaterThanOrEqual(0.14);
  });
});

describe("Algeria real-time & diurnal weather system", () => {
  it("converts meteorological wind bearings (deg FROM north) to world flow angles", () => {
    // Wind FROM north (0°) blows toward south (+Z → sin = +1, cos = 0 → +PI/2).
    const northWind = meteoWindToWorldRad(0);
    expect(Math.cos(northWind)).toBeCloseTo(0, 4);
    expect(Math.sin(northWind)).toBeCloseTo(1, 4);

    // Wind FROM east (90°) blows toward west (-X → cos = -1, sin = 0 → PI).
    const eastWind = meteoWindToWorldRad(90);
    expect(Math.cos(eastWind)).toBeCloseTo(-1, 4);
    expect(Math.sin(eastWind)).toBeCloseTo(0, 4);
  });

  it("varies weather realistically across Algeria regions and local time of day", () => {
    const algiersSummerDawn = evaluateAlgeriaClimatology(ALGIERS_LAT, ALGIERS_LON, 195, 6.2);
    const algiersSummerNoon = evaluateAlgeriaClimatology(ALGIERS_LAT, ALGIERS_LON, 195, 12.5);
    const saharaAfternoon = evaluateAlgeriaClimatology(TAMANRASSET_LAT, TAMANRASSET_LON, 195, 15.0);

    // Coastal summer dawn has stronger marine mist haze than midday, and cooler air.
    expect(algiersSummerDawn.haze).toBeGreaterThan(algiersSummerNoon.haze);
    expect(algiersSummerNoon.temperatureC).toBeGreaterThan(algiersSummerDawn.temperatureC);
    // Sahara afternoon is drier, dustier, warmer, and less cloudy than the Mediterranean coast.
    expect(saharaAfternoon.dust).toBeGreaterThan(0.25);
    expect(saharaAfternoon.cloudCover).toBeLessThan(algiersSummerNoon.cloudCover);
    expect(saharaAfternoon.temperatureC).toBeGreaterThan(algiersSummerNoon.temperatureC);
  });

  it("maps Open-Meteo WMO codes into rain, fog, and thunderstorm targets", () => {
    const base = {
      cloudCover: 0.9,
      precipitationMm: 0,
      rainMm: 0,
      temperatureC: 16,
      humidity: 0.85,
      windSpeedMs: 8,
      windDirectionDeg: 315,
      windGustMs: 14,
    };

    const storm = interpretOpenMeteo({ ...base, weatherCode: 95, rainMm: 8 }, ALGIERS_LAT, 17);
    expect(storm.kind).toBe("storm");
    expect(storm.storm).toBeGreaterThan(0.8);
    expect(storm.rain).toBeGreaterThan(0.75);

    const fog = interpretOpenMeteo({ ...base, weatherCode: 45, cloudCover: 0.5 }, ALGIERS_LAT, 6.5);
    expect(fog.kind).toBe("mist");
    expect(fog.haze).toBeGreaterThan(3);
  });

  it("smoothly ramps rain wetness, triggers storm lightning/thunder, and dries afterward", () => {
    resetWeatherState();
    let thunderCount = 0;
    const off = onThunder(() => {
      thunderCount++;
    });

    let sawLightning = false;
    for (let i = 0; i < 400; i++) {
      const w = stepWeather(0.05, "storm", false, false, false, ALGIERS_LAT, ALGIERS_LON, 100, 16, true);
      if (w.lightning > 0.1) sawLightning = true;
    }
    expect(sawLightning).toBe(true);
    expect(thunderCount).toBeGreaterThan(0);

    const wetInStorm = stepWeather(0.05, "storm", false, false, false, ALGIERS_LAT, ALGIERS_LON, 100, 16, true).wetness;
    expect(wetInStorm).toBeGreaterThan(0.85);

    for (let i = 0; i < 400; i++) {
      stepWeather(0.05, "clear", false, false, false, ALGIERS_LAT, ALGIERS_LON, 100, 16, true);
    }
    const dryAfter = stepWeather(0.05, "clear", false, false, false, ALGIERS_LAT, ALGIERS_LON, 100, 16, true);
    expect(dryAfter.rain).toBeLessThan(0.01);
    expect(dryAfter.wetness).toBeLessThan(wetInStorm * 0.5);
    off();
  });

  it("maps auto and manual weather quality modes cleanly across LOW/MEDIUM/HIGH/ULTRA", () => {
    expect(pickWeatherTier("auto", "light")).toBe("low");
    expect(pickWeatherTier("auto", "full")).toBe("high");
    expect(pickWeatherTier("medium", "light")).toBe("medium");
    expect(pickWeatherTier("ultra", "full")).toBe("ultra");
  });
});
