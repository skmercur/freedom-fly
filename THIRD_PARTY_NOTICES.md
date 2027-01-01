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

## Poly Haven

Terrain, bark and airfield textures are made from https://polyhaven.com materials (CC0).
