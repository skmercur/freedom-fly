# Freedom Fly — itch.io Licensing, Attribution & Compliance Sheet

Keep this checklist alongside your itch.io project settings so every store rule, open-source license, and data attribution stays compliant.

---

## 1. Pricing & Commercial Terms (IMPORTANT)

- **Freedom Fly codebase**: MIT License (open-source, Sofiane KHOUDOUR).
- **JSBSim Cessna 182 aerodynamic data** (`game/systems/c182.ts`): carries an upstream author notice:
  > *"This simulation model is not endorsed by the manufacturer. This model is not to be sold."*
- **Action for itch.io**: Keep pricing at **`$0 or donate`** (free to play). If you ever plan to sell a paid build on itch.io, replace `game/systems/c182.ts` with independently authored/licensed flight tables first (and keep `game/systems/turbulence.ts` compliant with **LGPL-2.1+**).

---

## 2. itch.io AI Generation Disclosure

itch.io requires creators to disclose generative AI usage accurately (missing disclosures can result in search delisting):

- **What uses generative AI**: Pre-recorded Air Traffic Control (ATC) radio voice clips (`public/audio/atc/*.mp3`), recorded offline with **ElevenLabs**.
- **What does NOT use generative AI**:
  - Codebase & 6-DoF physics engine
  - Procedural terrain, clouds, water, rain, and Web Audio engine/wind/thunder synthesis *(traditional procedural generation requires no AI tag)*
  - 3D models & PBR textures (Blender scripts + Poly Haven CC0)
  - Real-world map, elevation, satellite, and weather data

---

## 3. Required Third-Party Credits (Include on itch.io Page & In-Game)

Keep these attributions visible on the itch.io description (already included in [STORE_PAGE.md](./STORE_PAGE.md)) and in `THIRD_PARTY_NOTICES.md`:

| Source | Used For | License / Terms |
| :--- | :--- | :--- |
| **JSBSim** (`turbulence.ts`, `c182.ts`) | MIL-F-8785C turbulence & C182 aero/prop tables | LGPL-2.1+ (`licenses/LGPL-2.1.txt`) & non-commercial C182 notice |
| **OpenStreetMap contributors** | Algiers & Algeria buildings, roads, coastlines, towns | ODbL 1.0 |
| **OpenFreeMap / OpenMapTiles** | Live vector map tiles over Algeria | CC BY 4.0 |
| **EOX Sentinel-2 cloudless** | Ground satellite colour imagery (`s2maps.eu`) | CC BY 4.0 |
| **Mapzen / AWS Terrain Tiles** | Real elevation relief (SRTM / GMTED2010 / ETOPO1) | Open Data attribution |
| **Open-Meteo** | Live regional weather for Algeria (`open-meteo.com`) | CC BY 4.0 (non-commercial free tier) |
| **Wikipedia** | Civil airports list in Algeria | CC BY-SA 4.0 |
| **Wikidata** | Algerian landmarks & stadium metadata | CC0 1.0 |
| **Poly Haven** | Terrain, bark, asphalt & airfield PBR materials | CC0 1.0 |
| **ElevenLabs** | Pre-recorded ATC tower radio phrases | Offline pre-recorded audio; no runtime API key |

---

## 4. Network & External HTTPS Requests (itch.io Sandbox)

itch.io HTML5 embeds run over HTTPS and allow only **HTTPS** requests to external domains. Freedom Fly's external data calls (all centralized in `game/systems/openMap.ts`) already use HTTPS and degrade gracefully if blocked or offline:

- `https://tiles.openfreemap.org/planet` (vector map tiles)
- `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/...` (elevation tiles)
- `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/...` (Sentinel-2 imagery)
- `https://api.open-meteo.com/v1/forecast` (live Algeria weather)

No user tracking, no analytics cookies, no accounts, and no backend API keys are shipped.
