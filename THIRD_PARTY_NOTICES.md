# Third-party notices

## JSBSim

Source: https://github.com/JSBSim-Team/jsbsim, commit `498e1d0ce37b892dd0ee0d1836b1e15c6b8e963b`.

### Turbulence and gust model

`game/systems/turbulence.ts` is a modified TypeScript port of `src/models/atmosphere/FGWinds.cpp`,
Copyright (C) 2011 Jon S. Berndt. It is licensed under the GNU Lesser General Public License,
version 2.1 or later, and stays under that license here. The full text is in
[`licenses/LGPL-2.1.txt`](licenses/LGPL-2.1.txt).

### Cessna 182 and propeller data

`game/systems/c182.ts` contains coefficients from `aircraft/c182/c182.xml` (author listed as
unknown) and `engine/prop_81in2v.xml`. The propeller file carries no note of its own. The aircraft file says:

> This model was created using publicly available data, publicly available technical reports,
> textbooks, and guesses. It contains no proprietary or restricted data. If this model has been
> validated at all, it would be only to the extent that it seems to "fly right", and that it
> possibly complies with published, publicly known, performance data (maximum speed, endurance,
> etc.). Thus, this model is meant for educational and entertainment purposes only.
>
> This simulation model is not endorsed by the manufacturer. This model is not to be sold.

Anyone who wants to sell a product built on this repository should replace that data first.

## Algiers

- **Buildings, streets, coast and river**: © OpenStreetMap contributors, https://www.openstreetmap.org/copyright.
  `public/data/algiers.bin`, `public/textures/algiers_mask*.webp` and the coast, green and river tables in
  `lib/algiers.json` are derived from OpenStreetMap and are available under the
  [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Building heights that
  OpenStreetMap does not have are estimates. `scripts/algiers/` shows how the files are made.
- **Ground colours** (`public/textures/algiers_albedo*.webp`): Sentinel-2 cloudless - https://s2maps.eu by
  EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Regraded and cropped.
- **Relief** (`relief` in `lib/algiers.json`): Terrain Tiles by Mapzen, https://registry.opendata.aws/terrain-tiles/.
  Elevation from SRTM and GMTED2010, courtesy of the U.S. Geological Survey, and ETOPO1, courtesy of NOAA.

## Algeria, loaded while flying

Players' browsers fetch these directly from the services named here. Nothing is stored in this repository
except `lib/algeria.json` and `lib/landmarks.json`.

- **Streets, buildings, woods and coast**: © OpenStreetMap contributors (ODbL 1.0), as vector tiles in the
  OpenMapTiles schema (© OpenMapTiles, https://www.openmaptiles.org/, CC BY 4.0) served by OpenFreeMap,
  https://openfreemap.org. Building heights that OpenStreetMap does not have are estimates.
- **Ground colours**: Sentinel-2 cloudless - https://s2maps.eu by EOX IT Services GmbH (Contains modified
  Copernicus Sentinel data 2016 & 2017), CC BY 4.0. Regraded.
- **Relief**: Terrain Tiles by Mapzen on AWS Open Data, https://registry.opendata.aws/terrain-tiles/, with the
  sources listed at https://github.com/tilezen/joerd/blob/master/docs/attribution.md.
- **Airports** (`lib/algeria.json`): names, codes and positions from Wikipedia,
  https://en.wikipedia.org/wiki/List_of_airports_in_Algeria, CC BY-SA 4.0. Military and closed fields are left
  out. Runway ends, towns and their Arabic names: © OpenStreetMap contributors, ODbL 1.0.
- **Landmarks** (`lib/landmarks.json`): names, positions and stadium capacities from Wikidata,
  https://www.wikidata.org, CC0 1.0. Military places are left out. `scripts/algeria/landmarks.mjs` shows how the
  file is made. Other place names come with the map tiles above.
- **Weather** (`game/systems/openMap.ts`, `game/systems/weather.ts`): live regional meteorological readings for
  Algeria from Open-Meteo, https://open-meteo.com, CC BY 4.0.

## Poly Haven

Terrain, bark and airfield textures are made from https://polyhaven.com materials (CC0).
