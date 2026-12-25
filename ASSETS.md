# Third-party assets and licences

Every non-code asset shipped in Spacecraft, with its source, licence and required attribution. Only open licences are allowed: MIT, ISC, Apache-2.0, OFL, CC0, or CC-BY with attribution recorded here (CLAUDE.md §0.8). Code dependencies are governed by their package manifests and lock files. This file covers fonts, icons, images, 3D models, textures, HDRIs and machine-learning models.

## Fonts

| Asset | Source | Licence | Notes |
|---|---|---|---|
| Fraunces Variable (opsz, wght) | [@fontsource-variable/fraunces](https://fontsource.org/fonts/fraunces) 5.3.0 · designed by Undercase Type | SIL Open Font License 1.1 | Display and headings. Self-hosted from the npm package; no CDN. |
| Inter Variable (opsz, wght) | [@fontsource-variable/inter](https://fontsource.org/fonts/inter) 5.3.0 · designed by Rasmus Andersson | SIL Open Font License 1.1 | UI and body text. Self-hosted. |
| Inter Regular and SemiBold, static TrueType (`libs/planner/three/src/assets/fonts/inter-*.ttf`) | [@expo-google-fonts/inter](https://www.npmjs.com/package/@expo-google-fonts/inter) 0.4.2 · The Inter Project Authors | SIL Open Font License 1.1 (`OFL-inter.txt` beside them) | Embedded in exported PDFs (ADR-168). |
| Fraunces Medium, static TrueType (`libs/planner/three/src/assets/fonts/fraunces-medium.ttf`) | [@expo-google-fonts/fraunces](https://www.npmjs.com/package/@expo-google-fonts/fraunces) 0.4.3 · The Fraunces Project Authors | SIL Open Font License 1.1 (`OFL-fraunces.txt` beside it) | Titles in exported PDFs. |

## Icons

| Asset | Source | Licence | Notes |
|---|---|---|---|
| Lucide icons | [@lucide/angular](https://lucide.dev) 1.85.0 | ISC | Outline icons at 1.5 px stroke. Only imported icons are bundled. |
| Ionicons | [ionicons](https://ionic.io/ionicons) 8.1.1 | MIT | Used internally by Ionic components in the Android app. |

## Images and illustrations

| Asset | Source | Licence | Notes |
|---|---|---|---|
| Landing hero illustration (`apps/web/src/app/landing/hero-illustration.ts`) | Original work for this project | Project licence | Hand-authored inline SVG. |
| Favicon / house mark (`apps/*/public/favicon.svg`, header mark) | Original work for this project | Project licence | |
| Android launcher icons and splash (`apps/mobile/android/app/src/main/res/mipmap-*`, `drawable*`) | Original work: the house mark on the brand colours, rendered by `scripts/make-android-icons.mjs` (Phase 8) | Project licence | Replaced the Capacitor template placeholders. |
| Photo tutorial drawings (`libs/projects/reconstruction/src/lib/tutorial-art.ts`) | Original work for this project (Phase 9, ADR-115) | Project licence | Hand-authored inline SVG line drawings in the design tokens. |

## Data files

| Asset | Source | Licence | Notes |
|---|---|---|---|
| Common-password list (`server/src/Spacecraft.Infrastructure/Auth/Resources/common-passwords-12plus.txt.gz`) | [SecLists](https://github.com/danielmiessler/SecLists) `Passwords/Common-Credentials/Pwdb_top-1000000.txt` | MIT | Filtered to entries of 12+ characters (31,094 lines), gzip. SHA-256 `3bbbafc03fac784e76cf91d3cd1013ccb16f865625fbfcb201cff23f245b44fa`. Offline fallback for the breached-password check (ADR-031, ADR-056). |

## 3D models

### Seeded furniture catalogue (`assets/catalogue/`)

| | |
|---|---|
| Source | [Kenney Furniture Kit 2.0](https://kenney.nl/assets/furniture-kit) by Kenney (www.kenney.nl) |
| Licence | CC0 1.0 (public domain). Attribution is not required; it is given anyway in each item's `attribution` field and in the GLB `asset.copyright`. |
| Archive | `kenney_furniture-kit.zip`, SHA-256 `e67652d0932cee41683f74711c03d3e192a2af9979ef8e6b237711f5482d46b0` (checked by the build script) |
| Built by | `node scripts/catalogue/build-catalogue.mjs <zip>` (ADR-087) |
| Modifications | Unlit materials converted to matte PBR (metallic 0, set roughness); upholstery materials renamed `fabric`/`fabricDark` and recoloured to a neutral linen so the planner can tint them with variants; wood and plant colours toned down. Geometry unchanged. Real-world sizes are catalogue metadata: the planner scales each model to them. Thumbnails are original renders of these models (same licence). |

112 models (Kenney file name, catalogue name, category, size in mm W × D × H). The first 71 shipped in Phase 6; the rest of the kit's furniture and decor was added in Phase 10 (ADR-118):

| Model | Name | Category | Size |
|---|---|---|---|
| `bedDouble` | Double bed | Bedroom | 1600 × 1880 × 630 |
| `bedSingle` | Single bed | Bedroom | 1020 × 2000 × 670 |
| `bedBunk` | Bunk bed | Bedroom | 1040 × 2000 × 1550 |
| `cabinetBed` | Bedside table | Bedroom | 500 × 400 × 550 |
| `cabinetBedDrawer` | Bedside chest | Bedroom | 500 × 400 × 600 |
| `bookcaseClosedDoors` | Wardrobe | Bedroom | 940 × 590 × 2000 |
| `coatRackStanding` | Coat stand | Bedroom | 620 × 620 × 1750 |
| `loungeSofa` | Sofa | Living | 1900 × 900 × 850 |
| `loungeSofaLong` | Chaise sofa | Living | 2200 × 1840 × 1030 |
| `loungeSofaCorner` | Corner sofa | Living | 2400 × 2400 × 1130 |
| `loungeSofaOttoman` | Ottoman | Living | 900 × 920 × 470 |
| `loungeChair` | Armchair | Living | 850 × 710 × 800 |
| `loungeChairRelax` | Recliner | Living | 850 × 1170 × 1090 |
| `loungeDesignSofa` | Modern sofa | Living | 2000 × 900 × 780 |
| `loungeDesignChair` | Modern armchair | Living | 800 × 800 × 750 |
| `tableCoffee` | Coffee table | Living | 1100 × 670 × 380 |
| `tableCoffeeGlass` | Glass coffee table | Living | 1100 × 670 × 380 |
| `cabinetTelevision` | TV unit | Living | 1600 × 500 × 620 |
| `televisionModern` | Television | Living | 1230 × 230 × 820 |
| `bookcaseOpen` | Bookcase | Living | 820 × 510 × 1800 |
| `sideTable` | Hall table | Living | 1080 × 450 × 780 |
| `sideTableDrawers` | Console table | Living | 1080 × 450 × 780 |
| `speaker` | Floor speaker | Living | 230 × 230 × 1000 |
| `kitchenFridgeLarge` | Double-door fridge | Kitchen | 900 × 750 × 1800 |
| `kitchenFridge` | Fridge freezer | Kitchen | 600 × 650 × 1800 |
| `kitchenStove` | Gas stove with oven | Kitchen | 600 × 600 × 900 |
| `kitchenStoveElectric` | Electric stove with oven | Kitchen | 600 × 600 × 900 |
| `kitchenCabinet` | Base cabinet | Kitchen | 600 × 600 × 900 |
| `kitchenCabinetDrawer` | Drawer cabinet | Kitchen | 600 × 600 × 900 |
| `kitchenSink` | Sink cabinet | Kitchen | 800 × 600 × 900 |
| `kitchenCabinetUpper` | Wall cabinet | Kitchen | 600 × 310 × 540 |
| `kitchenCabinetUpperDouble` | Double wall cabinet | Kitchen | 800 × 410 × 730 |
| `hoodModern` | Cooker hood | Kitchen | 600 × 400 × 560 |
| `kitchenMicrowave` | Microwave | Kitchen | 500 × 400 × 310 |
| `table` | Dining table | Kitchen | 1600 × 900 × 750 |
| `tableRound` | Round table | Kitchen | 1000 × 1000 × 750 |
| `chair` | Dining chair | Kitchen | 450 × 500 × 900 |
| `chairCushion` | Cushioned dining chair | Kitchen | 450 × 500 × 900 |
| `stoolBar` | Bar stool | Kitchen | 460 × 400 × 750 |
| `washer` | Washing machine | Kitchen | 600 × 600 × 850 |
| `dryer` | Tumble dryer | Kitchen | 600 × 600 × 850 |
| `washerDryerStacked` | Washer and dryer stack | Kitchen | 600 × 600 × 1700 |
| `trashcan` | Bin | Kitchen | 320 × 360 × 650 |
| `bathtub` | Bath | Bathroom | 1700 × 800 × 600 |
| `shower` | Shower cubicle | Bathroom | 900 × 930 × 1750 |
| `showerRound` | Corner shower | Bathroom | 900 × 900 × 1750 |
| `toilet` | Toilet | Bathroom | 460 × 700 × 660 |
| `toiletSquare` | Square toilet | Bathroom | 510 × 650 × 760 |
| `bathroomSink` | Pedestal basin | Bathroom | 520 × 440 × 850 |
| `bathroomSinkSquare` | Square basin | Bathroom | 630 × 440 × 850 |
| `bathroomCabinetDrawer` | Vanity unit | Bathroom | 800 × 600 × 880 |
| `bathroomCabinet` | Mirror cabinet | Bathroom | 410 × 230 × 700 |
| `bathroomMirror` | Mirror with shelf | Bathroom | 550 × 270 × 800 |
| `desk` | Desk | Office | 1400 × 750 × 730 |
| `deskCorner` | Corner desk | Office | 1600 × 1600 × 750 |
| `chairDesk` | Office chair | Office | 550 × 520 × 1000 |
| `computerScreen` | Monitor | Office | 550 × 150 × 410 |
| `laptop` | Laptop | Office | 350 × 320 × 210 |
| `bookcaseClosedWide` | Low shelving | Office | 1200 × 370 × 1180 |
| `bookcaseClosed` | Shelving unit | Office | 850 × 530 × 1800 |
| `rugRectangle` | Rectangular rug | Decor | 2000 × 1170 × 10 |
| `rugRound` | Oval rug | Decor | 2000 × 2000 × 20 |
| `rugRounded` | Rounded rug | Decor | 1800 × 1050 × 10 |
| `rugSquare` | Square rug | Decor | 1600 × 1630 × 20 |
| `rugDoormat` | Doormat | Decor | 800 × 440 × 20 |
| `lampRoundFloor` | Floor lamp | Decor | 280 × 330 × 1600 |
| `lampSquareFloor` | Column floor lamp | Decor | 200 × 200 × 1400 |
| `lampRoundTable` | Table lamp | Decor | 240 × 280 × 500 |
| `pottedPlant` | Tall plant | Decor | 390 × 440 × 1200 |
| `plantSmall1` | Small plant | Decor | 300 × 300 × 450 |
| `plantSmall2` | Cactus | Decor | 300 × 300 × 450 |
| `cabinetBedDrawerTable` | Bedside table with drawer | Bedroom | 610 × 500 × 600 |
| `benchCushionLow` | Bed-end bench | Bedroom | 1200 × 450 × 450 |
| `coatRack` | Wall coat rack | Bedroom | 600 × 180 × 380 |
| `cardboardBoxClosed` | Storage box | Decor | 300 × 300 × 400 |
| `cardboardBoxOpen` | Open storage box | Decor | 530 × 300 × 400 |
| `loungeDesignSofaCorner` | Modern corner sofa | Living | 2600 × 2600 × 770 |
| `cabinetTelevisionDoors` | TV cabinet with doors | Living | 1600 × 520 × 620 |
| `tableCoffeeSquare` | Square coffee table | Living | 800 × 800 × 460 |
| `tableCoffeeGlassSquare` | Square glass coffee table | Living | 800 × 800 × 460 |
| `televisionVintage` | Vintage television | Living | 600 × 400 × 400 |
| `radio` | Radio | Living | 350 × 110 × 250 |
| `speakerSmall` | Bookshelf speaker | Living | 170 × 160 × 350 |
| `bookcaseOpenLow` | Low bookcase | Living | 800 × 500 × 800 |
| `bench` | Bench with back | Living | 1000 × 450 × 900 |
| `benchCushion` | Cushioned bench with back | Living | 1000 × 450 × 900 |
| `chairRounded` | Arched dining chair | Kitchen | 400 × 400 × 900 |
| `chairModernCushion` | Modern dining chair | Kitchen | 390 × 390 × 900 |
| `chairModernFrameCushion` | Cantilever chair | Kitchen | 370 × 370 × 850 |
| `stoolBarSquare` | Square bar stool | Kitchen | 280 × 270 × 750 |
| `tableGlass` | Glass dining table | Kitchen | 1600 × 900 × 750 |
| `tableCross` | Trestle table | Kitchen | 1800 × 950 × 730 |
| `kitchenFridgeBuiltIn` | Integrated fridge | Kitchen | 600 × 600 × 2000 |
| `kitchenFridgeSmall` | Under-counter fridge | Kitchen | 600 × 600 × 850 |
| `kitchenBar` | Breakfast bar unit | Kitchen | 1080 × 530 × 1050 |
| `kitchenCabinetCornerInner` | Corner base cabinet | Kitchen | 920 × 920 × 900 |
| `kitchenCabinetCornerRound` | Rounded end cabinet | Kitchen | 900 × 900 × 900 |
| `kitchenCabinetUpperCorner` | Open corner shelf | Kitchen | 390 × 380 × 700 |
| `kitchenCabinetUpperLow` | Low wall cabinet | Kitchen | 600 × 310 × 270 |
| `hoodLarge` | Chimney cooker hood | Kitchen | 900 × 600 × 770 |
| `kitchenBlender` | Blender | Kitchen | 240 × 190 × 400 |
| `kitchenCoffeeMachine` | Coffee machine | Kitchen | 250 × 350 × 380 |
| `toaster` | Toaster | Kitchen | 300 × 160 × 210 |
| `computerKeyboard` | Keyboard | Office | 450 × 190 × 40 |
| `books` | Books | Decor | 350 × 220 × 240 |
| `ceilingFan` | Ceiling fan | Decor | 1200 × 1200 × 350 |
| `lampSquareCeiling` | Pendant light | Decor | 310 × 310 × 600 |
| `lampSquareTable` | Square table lamp | Decor | 230 × 230 × 550 |
| `lampWall` | Wall light | Decor | 300 × 200 × 120 |
| `plantSmall3` | Succulent | Decor | 200 × 180 × 300 |
| `pillow` | Cushion | Decor | 450 × 170 × 430 |
| `pillowLong` | Long cushion | Decor | 700 × 160 × 400 |

#### Generated shapes (Phase 10 and 12)

51 simple models drawn by `scripts/catalogue/shapes.mjs` (boxes and cylinders in the kit's matte style, for things the kit lacks; ADR-118) and built with the rest of the catalogue. Original work for this project (project licence; the manifest records the licence as `Original`). No third-party geometry or textures.

| Key | Catalogue name | Category | Size (mm) | Notes |
|---|---|---|---|---|
| `box` | Box | Decor | 500 × 500 × 500 | Stands in for anything found in a photo without a model, labelled with what was found (ADR-119). Resizable from 100 mm to 3 m. |
| `chestOfDrawers` | Chest of drawers | Bedroom | 800 × 450 × 900 | |
| `dressingTable` | Dressing table with mirror | Bedroom | 1000 × 450 × 1400 | |
| `laundryBasket` | Laundry basket | Bedroom | 460 × 460 × 600 | |
| `shoeRack` | Shoe rack | Bedroom | 800 × 300 × 500 | |
| `fullLengthMirror` | Full-length mirror | Bedroom | 500 × 40 × 1600 | |
| `ironingBoard` | Ironing board | Bedroom | 1200 × 380 × 900 | |
| `clothesRail` | Clothes rail | Bedroom | 1200 × 450 × 1600 | |
| `cot` | Cot | Bedroom | 1300 × 700 × 900 | |
| `endTable` | Side table | Living | 450 × 450 × 550 | |
| `wallShelf` | Wall shelf | Living | 800 × 220 × 190 | |
| `picture` | Picture | Decor | 600 × 30 × 450 | |
| `largePicture` | Large picture | Decor | 1000 × 30 × 700 | |
| `wallClock` | Wall clock | Decor | 350 × 45 × 350 | |
| `vase` | Vase | Decor | 180 × 180 × 350 | |
| `floorVase` | Floor vase | Decor | 300 × 300 × 700 | |
| `curtains` | Curtains | Living | 1400 × 70 × 2285 | |
| `rollerBlind` | Roller blind | Living | 1200 × 50 × 1385 | |
| `radiator` | Radiator | Living | 1020 × 100 × 600 | |
| `airConditioner` | Air conditioner | Living | 900 × 250 × 300 | |
| `floorFan` | Floor fan | Living | 360 × 300 × 1040 | |
| `pouf` | Pouf | Living | 500 × 500 × 400 | |
| `floorCushion` | Floor cushion | Living | 650 × 650 × 150 | |
| `dishwasher` | Dishwasher | Kitchen | 600 × 620 × 850 | |
| `builtInOven` | Built-in oven | Kitchen | 600 × 570 × 600 | |
| `kettle` | Kettle | Kitchen | 180 × 210 × 230 | |
| `pantryCupboard` | Tall cupboard | Kitchen | 600 × 600 × 2100 | |
| `kitchenIsland` | Kitchen island | Kitchen | 1800 × 900 × 900 | |
| `towelRail` | Heated towel rail | Bathroom | 476 × 34 × 800 | |
| `bathMat` | Bath mat | Bathroom | 800 × 500 × 15 | |
| `wallBasin` | Wall-hung basin | Bathroom | 500 × 400 × 220 | |
| `filingCabinet` | Filing cabinet | Office | 470 × 620 × 1300 | |
| `printer` | Printer | Office | 450 × 400 × 250 | |
| `deskLamp` | Desk lamp | Office | 310 × 160 × 450 | |
| `whiteboard` | Whiteboard | Office | 1200 × 30 × 900 | |
| `ceilingLight` | Ceiling light | Decor | 400 × 400 × 100 | |
| `indoorTree` | Indoor tree | Decor | 400 × 400 × 1600 | |
| `roundMirror` | Round mirror | Decor | 600 × 36 × 600 | |
| `basket` | Basket | Decor | 350 × 350 × 300 | |
| `petBed` | Pet bed | Decor | 700 × 700 × 201 | |
| `runnerRug` | Runner rug | Decor | 2400 × 800 × 12 | |
| `columnRound` | Round column | Construction | 300 × 300 × 2400 | Phase 12 (ADR-131), like the rest of this group. |
| `columnSquare` | Square column | Construction | 300 × 300 × 2400 | |
| `fireplace` | Fireplace | Construction | 1400 × 400 × 1110 | |
| `woodStove` | Wood stove | Construction | 500 × 450 × 1500 | |
| `foldingScreen` | Folding screen | Construction | 1500 × 200 × 1700 | |
| `formBox` | Box form | Construction | 500 × 500 × 500 | The five forms resize from 100 mm to 3 m and take the colour variants. |
| `formCylinder` | Cylinder | Construction | 500 × 500 × 500 | |
| `formSphere` | Sphere | Construction | 500 × 500 × 500 | |
| `formCone` | Cone | Construction | 500 × 500 × 500 | |
| `formPyramid` | Pyramid | Construction | 500 × 500 × 500 | |

### Outdoor catalogue (`assets/catalogue/`, category Outdoor)

Phase 15 (ADR-151). 77 items: 47 models from the Kenney Nature Kit and 30 generated shapes (original work, drawn by `scripts/catalogue/shapes.mjs`).

| | |
|---|---|
| Source | [Kenney Nature Kit 2.1](https://kenney.nl/assets/nature-kit) by Kenney (www.kenney.nl) |
| Licence | CC0 1.0 (public domain); attribution given anyway in each item's `attribution` field and GLB `asset.copyright`. |
| Archive | `kenney_nature-kit.zip`, SHA-256 `fa7974a0d342bfe63c38664ba9f8ec1a4aab8ea25f099bdc56870e33588c4d9d` (checked by the build script) |
| Built by | `node scripts/catalogue/build-catalogue.mjs <zip>` with the item list in `scripts/catalogue/outdoor.mjs` |
| Modifications | Unlit materials converted to matte PBR; the kit's bright greens and teals toned down to the product palette. Geometry unchanged. Thumbnails are original renders of these models (same licence). |

| Model | Name | Group | Size | Source |
|---|---|---|---|---|
| `tree_oak` | Oak tree | Trees | 3660 × 4220 × 7000 | Nature Kit, CC0 1.0 |
| `tree_oak_fall` | Birch, autumn | Trees | 3660 × 4220 × 7000 | Nature Kit, CC0 1.0 |
| `tree_default` | Round tree | Trees | 2430 × 2110 × 5500 | Nature Kit, CC0 1.0 |
| `tree_default_fall` | Round birch, autumn | Trees | 2430 × 2110 × 5500 | Nature Kit, CC0 1.0 |
| `tree_detailed` | Shade tree | Trees | 5090 × 4570 × 8000 | Nature Kit, CC0 1.0 |
| `tree_fat` | Broad tree | Trees | 3940 × 3410 × 6000 | Nature Kit, CC0 1.0 |
| `tree_tall` | Tall tree | Trees | 2130 × 2460 × 9000 | Nature Kit, CC0 1.0 |
| `tree_thin` | Slender tree | Trees | 2740 × 2480 × 6000 | Nature Kit, CC0 1.0 |
| `tree_small` | Small tree | Trees | 1120 × 1290 × 3500 | Nature Kit, CC0 1.0 |
| `tree_cone` | Cone tree | Trees | 1850 × 1850 × 5000 | Nature Kit, CC0 1.0 |
| `tree_plateau` | Flat-topped tree | Trees | 2940 × 3150 × 6000 | Nature Kit, CC0 1.0 |
| `tree_simple` | Young tree | Trees | 930 × 1080 × 4000 | Nature Kit, CC0 1.0 |
| `tree_pineDefaultA` | Pine | Trees | 3100 × 3100 × 9000 | Nature Kit, CC0 1.0 |
| `tree_pineTallA_detailed` | Tall pine | Trees | 2530 × 2560 × 10000 | Nature Kit, CC0 1.0 |
| `tree_pineRoundA` | Round pine | Trees | 2710 × 3130 × 6000 | Nature Kit, CC0 1.0 |
| `tree_pineSmallA` | Small pine | Trees | 1550 × 1550 × 3000 | Nature Kit, CC0 1.0 |
| `tree_palmTall` | Palm tree | Trees | 6100 × 6100 × 8000 | Nature Kit, CC0 1.0 |
| `tree_palmBend` | Leaning palm | Trees | 4750 × 5140 × 7000 | Nature Kit, CC0 1.0 |
| `tree_palmDetailedShort` | Short palm | Trees | 5210 × 5210 × 4000 | Nature Kit, CC0 1.0 |
| `plant_bush` | Bush | Shrubs and flowers | 1460 × 1460 × 900 | Nature Kit, CC0 1.0 |
| `plant_bushDetailed` | Leafy bush | Shrubs and flowers | 1670 × 1670 × 1000 | Nature Kit, CC0 1.0 |
| `plant_bushLarge` | Large bush | Shrubs and flowers | 2310 × 2070 × 1500 | Nature Kit, CC0 1.0 |
| `plant_bushSmall` | Small bush | Shrubs and flowers | 920 × 810 × 500 | Nature Kit, CC0 1.0 |
| `plant_bushTriangle` | Clipped shrub | Shrubs and flowers | 1730 × 1960 × 1400 | Nature Kit, CC0 1.0 |
| `plant_flatTall` | Tall leaves | Shrubs and flowers | 860 × 860 × 900 | Nature Kit, CC0 1.0 |
| `flower_redA` | Red flowers | Shrubs and flowers | 220 × 250 × 400 | Nature Kit, CC0 1.0 |
| `flower_yellowA` | Yellow flowers | Shrubs and flowers | 330 × 380 × 400 | Nature Kit, CC0 1.0 |
| `flower_purpleA` | Purple flowers | Shrubs and flowers | 260 × 300 × 400 | Nature Kit, CC0 1.0 |
| `grass_large` | Ornamental grass | Shrubs and flowers | 1130 × 1120 × 700 | Nature Kit, CC0 1.0 |
| `grass_leafsLarge` | Ground cover | Shrubs and flowers | 1000 × 1030 × 300 | Nature Kit, CC0 1.0 |
| `cactus_tall` | Tall cactus | Shrubs and flowers | 1060 × 900 × 2000 | Nature Kit, CC0 1.0 |
| `cactus_short` | Short cactus | Shrubs and flowers | 510 × 450 × 800 | Nature Kit, CC0 1.0 |
| `pot_large` | Large planter | Shrubs and flowers | 1200 × 1040 × 430 | Nature Kit, CC0 1.0 |
| `pot_small` | Small planter | Shrubs and flowers | 480 × 420 × 400 | Nature Kit, CC0 1.0 |
| `stump_round` | Tree stump | Shrubs and flowers | 780 × 900 × 500 | Nature Kit, CC0 1.0 |
| `log` | Log | Shrubs and flowers | 660 × 2000 × 490 | Nature Kit, CC0 1.0 |
| `log_stack` | Log pile | Shrubs and flowers | 900 × 1500 × 730 | Nature Kit, CC0 1.0 |
| `stone_largeA` | Boulder | Rocks | 1600 × 2070 × 530 | Nature Kit, CC0 1.0 |
| `stone_largeC` | Wide boulder | Rocks | 1600 × 1530 × 480 | Nature Kit, CC0 1.0 |
| `stone_largeE` | Rounded boulder | Rocks | 1600 × 1340 × 430 | Nature Kit, CC0 1.0 |
| `stone_smallA` | Rock | Rocks | 750 × 750 × 400 | Nature Kit, CC0 1.0 |
| `stone_smallC` | Small rock | Rocks | 880 × 880 × 300 | Nature Kit, CC0 1.0 |
| `stone_smallFlatA` | Flat rock | Rocks | 800 × 690 × 100 | Nature Kit, CC0 1.0 |
| `stone_smallE` | Pebbles | Rocks | 400 × 350 × 280 | Nature Kit, CC0 1.0 |
| `stone_tallA` | Standing stone | Rocks | 1780 × 1230 × 1800 | Nature Kit, CC0 1.0 |
| `stone_tallC` | Tall standing stone | Rocks | 1400 × 1340 × 2400 | Nature Kit, CC0 1.0 |
| `gardenBench` | Garden bench | Garden furniture | 1500 × 600 × 850 | Generated shape (original) |
| `picnicTable` | Picnic table | Garden furniture | 1800 × 1500 × 750 | Generated shape (original) |
| `patioTable` | Patio table and chairs | Garden furniture | 1800 × 1800 × 900 | Generated shape (original) |
| `sunLounger` | Sun lounger | Garden furniture | 700 × 1900 × 800 | Generated shape (original) |
| `parasol` | Parasol | Garden furniture | 2700 × 2700 × 2400 | Generated shape (original) |
| `barbecue` | Barbecue | Garden furniture | 1200 × 600 × 1100 | Generated shape (original) |
| `firePit` | Fire pit | Garden furniture | 1000 × 1000 × 350 | Generated shape (original) |
| `hammock` | Hammock | Garden furniture | 3200 × 1000 × 1200 | Generated shape (original) |
| `swingSet` | Swing set | Play | 2600 × 1600 × 2100 | Generated shape (original) |
| `slide` | Slide | Play | 800 × 3000 × 1800 | Generated shape (original) |
| `trampoline` | Trampoline | Play | 3000 × 3000 × 900 | Generated shape (original) |
| `sandpit` | Sandpit | Play | 1800 × 1800 × 250 | Generated shape (original) |
| `playhouse` | Playhouse | Play | 1300 × 1300 × 1600 | Generated shape (original) |
| `gardenShed` | Garden shed | Structures | 2400 × 1800 × 2300 | Generated shape (original) |
| `pergola` | Pergola | Structures | 3000 × 3000 × 2500 | Generated shape (original) |
| `gazebo` | Gazebo | Structures | 3000 × 3000 × 3000 | Generated shape (original) |
| `carport` | Carport | Structures | 3000 × 5500 × 2400 | Generated shape (original) |
| `raisedBed` | Raised bed | Structures | 2400 × 1200 × 400 | Generated shape (original) |
| `compostBin` | Compost bin | Structures | 800 × 800 × 900 | Generated shape (original) |
| `washingLine` | Rotary washing line | Structures | 2600 × 2600 × 1900 | Generated shape (original) |
| `letterbox` | Letterbox | Structures | 400 × 300 × 1200 | Generated shape (original) |
| `hotTub` | Hot tub | Pool and water | 2100 × 2100 × 900 | Generated shape (original) |
| `aboveGroundPool` | Above-ground pool | Pool and water | 3600 × 3600 × 1100 | Generated shape (original) |
| `fountain` | Fountain | Pool and water | 1400 × 1400 × 1300 | Generated shape (original) |
| `birdBath` | Bird bath | Pool and water | 500 × 500 × 750 | Generated shape (original) |
| `lily_large` | Water lily | Pool and water | 600 × 690 × 220 | Nature Kit, CC0 1.0 |
| `gardenLamp` | Lamp post | Lighting | 400 × 400 × 2400 | Generated shape (original) |
| `bollardLight` | Bollard light | Lighting | 200 × 200 × 700 | Generated shape (original) |
| `pathLight` | Path light | Lighting | 150 × 150 × 450 | Generated shape (original) |
| `car` | Car | Vehicles | 1800 × 4500 × 1500 | Generated shape (original) |
| `bicycle` | Bicycle | Vehicles | 600 × 1750 × 1050 | Generated shape (original) |

## Photographs

### Furnish room tiles (`libs/planner/three/src/assets/rooms/`)

Phase 12 (ADR-128). Nine photographs from [StockSnap](https://stocksnap.io), found through [Openverse](https://openverse.org) with the CC0 filter, each released under CC0 1.0 (no attribution required; credited here anyway). Chosen with no people, brands or logos. Each was centre-cropped to 4:3, resized to 640 × 480 and re-encoded as WebP (quality 72) with no EXIF, XMP or colour profile. The kids' room tile is a rendered interior.

| File | Tile | Photograph | Source | Licence |
|---|---|---|---|---|
| `living.webp` | Living room | "Interior Design" by Kristin Hardwick | [StockSnap](https://stocksnap.io/photo/interior-design-HIH67XC5G0) | CC0 1.0 |
| `kitchen.webp` | Kitchen | "House Home" by WDnet Studio | [StockSnap](https://stocksnap.io/photo/house-home-9G5X445AP9) | CC0 1.0 |
| `dining.webp` | Dining room | "Interior Dining" by Kristin Hardwick | [StockSnap](https://stocksnap.io/photo/interior-dining-LHKILYV8X0) | CC0 1.0 |
| `bedroom.webp` | Bedroom | "Bedroom Bed" by Mary Whitney | [StockSnap](https://stocksnap.io/photo/bedroom-bed-XWI13131WH) | CC0 1.0 |
| `kids.webp` | Kids' room | "Apartment Bed" by Medhat Ayad | [StockSnap](https://stocksnap.io/photo/apartment-bed-EGXWIV409M) | CC0 1.0 |
| `bathroom.webp` | Bathroom | "Modern Bathroom" by Travel Adventures | [StockSnap](https://stocksnap.io/photo/modern-bathroom-F4CZ0LN5OO) | CC0 1.0 |
| `hallway.webp` | Hallway | "Home House" by Breather | [StockSnap](https://stocksnap.io/photo/home-house-87ONRC5PWV) | CC0 1.0 |
| `office.webp` | Office | "Home Office" by Kristin Hardwick | [StockSnap](https://stocksnap.io/photo/home-office-D3OTBIDS9X) | CC0 1.0 |
| `decor.webp` | Decor | "Wall Pictureframe" by Medhat Ayad | [StockSnap](https://stocksnap.io/photo/wall-pictureframe-4YGK7LL2S3) | CC0 1.0 |

## PBR textures

### Floor materials (`libs/planner/three/src/assets/floors/`)

From [ambientCG](https://ambientcg.com), CC0 1.0. Built by `node scripts/catalogue/build-floors.mjs <folder>` from each set's 1K-JPG download (SHA-256 of every zip is checked by the script). Colour maps kept at 1024 px, normal (OpenGL) and roughness maps halved; all re-encoded to WebP. Other maps (AO, displacement) are not shipped.

| Material id | ambientCG set | Licence |
|---|---|---|
| `oak` | [WoodFloor051](https://ambientcg.com/a/WoodFloor051) | CC0 1.0 |
| `walnut` | [WoodFloor041](https://ambientcg.com/a/WoodFloor041) | CC0 1.0 |
| `pine` | [WoodFloor043](https://ambientcg.com/a/WoodFloor043) | CC0 1.0 |
| `stone-tile` | [Tiles038](https://ambientcg.com/a/Tiles038) | CC0 1.0 |
| `marble` | [Tiles054](https://ambientcg.com/a/Tiles054) | CC0 1.0 |
| `black-tile` | [Tiles108](https://ambientcg.com/a/Tiles108) | CC0 1.0 |
| `carpet-beige` | [Carpet016](https://ambientcg.com/a/Carpet016) | CC0 1.0 |
| `concrete` | [Concrete034](https://ambientcg.com/a/Concrete034) | CC0 1.0 |

### Ground and garden materials (`libs/planner/three/src/assets/ground/`)

Phase 15 (ADR-151). From [ambientCG](https://ambientcg.com), CC0 1.0, built the same way as the floors (`node scripts/catalogue/build-floors.mjs <folder or zip>...`, every zip's SHA-256 checked). Decking uses the wood floors and concrete the floor's concrete.

| Material id | ambientCG set | Tile | Licence |
|---|---|---|---|
| `grass` | [Grass004](https://ambientcg.com/a/Grass004) | 1.4 m | CC0 1.0 |
| `soil` | [Ground048](https://ambientcg.com/a/Ground048) | 1.4 m | CC0 1.0 |
| `sand` | [Ground080](https://ambientcg.com/a/Ground080) | 2 m | CC0 1.0 |
| `rock` | [Rock020](https://ambientcg.com/a/Rock020) | 2 m | CC0 1.0 |
| `gravel` | [Gravel023](https://ambientcg.com/a/Gravel023) | 1.5 m | CC0 1.0 |
| `pool-tiles` | [Tiles132A](https://ambientcg.com/a/Tiles132A) | 1 m | CC0 1.0 |

## HDRIs

None. Image-based lighting uses three.js's procedural `RoomEnvironment` (MIT, part of the three package).

## Machine-learning models

Used by rooms from photos (Phase 9) on our own server. The files aren't committed (ADR-113); `models/manifest.json` pins the upstream revision, the labels and each file's SHA-256, and `scripts/export-models.ps1` recreates them.

| Model | Source | Licence | Notes |
|---|---|---|---|
| OWLv2 base, patch 16, ensemble (`owlv2.onnx`, `owlv2-queries.npy`) | [google/owlv2-base-patch16-ensemble](https://huggingface.co/google/owlv2-base-patch16-ensemble) at revision `cfd3195ba4ea9592eec887ded089f4c08eff231d` | Apache-2.0 | Exported to ONNX (image head only, 960 px input) with the text-query embeddings for the furniture, door and window labels precomputed. Inference only; no training on user photos. |

Rejected for licensing (PLAN.md §15.6): the larger Depth Anything V2 weights (non-commercial), metric indoor depth checkpoints (no licence stated), Ultralytics YOLO (AGPL-3.0) and SegFormer (NVIDIA non-commercial). Depth Anything V2 Small (Apache-2.0) was used in the spike only and isn't shipped.
