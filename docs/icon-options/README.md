# Application Icon Sizing Options (#284)

Temporary visual comparison assets for choosing the enlarged application icon sizing before updating the web favicons (`public/favicon-16.png`, `public/favicon-32.png`, `public/favicon-128.png`, `public/favicon-256.png`, `public/favicon.ico`) and Android logo (`android/app/src/main/res/drawable-xxxhdpi/logo.png`).

All new options are resampled from `public/favicon-256.png` using premultiplied alpha and centered circular scaling. The `+1 px` and `+2 px` crop options use 16 px CSS tab-icon scale (`112.5%` and `125%`, scaled proportionally across all sizes).

## Individual icons

| Option | Original size (16×16) | Zoomed 4× (nearest-neighbor, 64×64) | Notes |
|---|---|---|---|
| **1. Current** | ![Current 16x16](./icon-16-0-current.png) | ![Current 16x16 4x](./icon-16-0-current-4x.png) | Existing icon (~90% of slot) |
| **2. Fit to edges** | ![Fit to edges 16x16](./icon-16-1-edges.png) | ![Fit to edges 16x16 4x](./icon-16-1-edges-4x.png) | Removes outer transparent margin (100% full circle) |
| **3. +1 px cropped** | ![+1px cropped 16x16](./icon-16-2-plus1px.png) | ![+1px cropped 16x16 4x](./icon-16-2-plus1px-4x.png) | Extends 1 px past each edge at 16 px (`112.5%`), overflow cropped |
| **4. +2 px cropped** | ![+2px cropped 16x16](./icon-16-3-plus2px.png) | ![+2px cropped 16x16 4x](./icon-16-3-plus2px-4x.png) | Extends 2 px past each edge at 16 px (`125%`), overflow cropped |

## Aggregated vertical tab-bar screenshots

Top to bottom between **a** and **Gemini / G**: **1. Current**, **2. Fit to edges**, **3. +1 px cropped**, **4. +2 px cropped** (rendered at the attachment's 24×24 tab-icon size).

### Original size (1×)

![All 4 options in vertical tab bar 1x](./sidebar-all-4-1x.png)

### Zoomed 4× (nearest-neighbor)

![All 4 options in vertical tab bar 4x](./sidebar-all-4-4x.png)
