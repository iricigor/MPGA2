# Application Icon Sizing Options (#284)

The website uses **regenerated option 3**. The original shipped web files are
preserved in [original/](./original/), and the first comparison round is kept
below for reference. The Android logo is unchanged.

The regenerated option uses the centered square spanning the longest nonzero
alpha dimension of the [original 256px artwork](./original/favicon-256.png).
That square is resampled with premultiplied alpha to 18×18, preserving the
artwork's proportions, then cropped by 1px per edge to 16×16. The same
proportions apply to every shipped web size.

![Edge-fit, first option 3, and regenerated option 3 at 1× and 4×](./favicon-option-3-comparison.png)

[Selected 16px icon](./favicon-option-3-regenerated.png) ·
[Selected icon at 4×](./favicon-option-3-regenerated-4x.png)

## First comparison round

The original `+1 px` and `+2 px` crop comparisons use 16px tab-icon scale
(112.5% and 125%, respectively).

### Individual icons

| Option | Original size (16×16) | Zoomed 4× (nearest-neighbor, 64×64) | Notes |
|---|---|---|---|
| **1. Current** | ![Current 16x16](./icon-16-0-current.png) | ![Current 16x16 4x](./icon-16-0-current-4x.png) | Existing icon (~90% of slot) |
| **2. Fit to edges** | ![Fit to edges 16x16](./icon-16-1-edges.png) | ![Fit to edges 16x16 4x](./icon-16-1-edges-4x.png) | Removes outer transparent margin (100% full circle) |
| **3. +1 px cropped** | ![+1px cropped 16x16](./icon-16-2-plus1px.png) | ![+1px cropped 16x16 4x](./icon-16-2-plus1px-4x.png) | Extends 1 px past each edge at 16 px (`112.5%`), overflow cropped |
| **4. +2 px cropped** | ![+2px cropped 16x16](./icon-16-3-plus2px.png) | ![+2px cropped 16x16 4x](./icon-16-3-plus2px-4x.png) | Extends 2 px past each edge at 16 px (`125%`), overflow cropped |

### Aggregated vertical tab-bar screenshots

Top to bottom between **a** and **Gemini / G**: **1. Current**, **2. Fit to edges**, **3. +1 px cropped**, **4. +2 px cropped** (rendered at the attachment's 24×24 tab-icon size).

#### Original size (1×)

![All 4 options in vertical tab bar 1x](./sidebar-all-4-1x.png)

#### Zoomed 4× (nearest-neighbor)

![All 4 options in vertical tab bar 4x](./sidebar-all-4-4x.png)
