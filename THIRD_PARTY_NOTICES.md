# Third-party notices

NeuralFrame derives from the MIT-licensed DLSS 5 Swapper code by Rakan Alkhaldi and the DLSS5-Swapper-Enhanced fork by skyi7943-cmd, including changes from 2.3.1. Their MIT notice appears below and in the source repository's `LICENSE`. The desktop application uses Electron, React and Lucide icons. The native F8 bridge uses ReShade and Dear ImGui. Its distribution includes `LICENSE`, `LICENSE-ReShade.md` and `LICENSE-ImGui.txt` in `resources/overlay`.

The desktop release ships the `localization` and `mfg-license` bootstrap packs under `resources/payload` and the F8 bridge under `resources/overlay`. Other packs in `src/core/runtime-catalog.json` are obtained on demand. Paths within those packs are relative to the pack root, not the desktop installation. The catalog records versions, download sources and file digests. Optional optical flow shaders come from [LumeniteFX](https://github.com/umar-afzaal/LumeniteFX).

## DLSS 5 Swapper and Enhanced

MIT License

Copyright (c) 2026 Rakan Alkhaldi (Original MIT-licensed codebase up to v2.2.9)
Copyright (c) 2026 skyi7943-cmd (Enhanced Edition: RTX 40 MFG x3/x4 Integration, 8GB Laptop GPU Optimization & Zero-Crash Simplified Chinese In-Game Localization)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Lucide and Feather icons (lucide-react)

ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The following Lucide icons are derived from the Feather project:

airplay, alert-circle, alert-octagon, alert-triangle, aperture, arrow-down-circle, arrow-down-left, arrow-down-right, arrow-down, arrow-left-circle, arrow-left, arrow-right-circle, arrow-right, arrow-up-circle, arrow-up-left, arrow-up-right, arrow-up, at-sign, calendar, cast, check, chevron-down, chevron-left, chevron-right, chevron-up, chevrons-down, chevrons-left, chevrons-right, chevrons-up, circle, clipboard, clock, code, columns, command, compass, corner-down-left, corner-down-right, corner-left-down, corner-left-up, corner-right-down, corner-right-up, corner-up-left, corner-up-right, crosshair, database, divide-circle, divide-square, dollar-sign, download, external-link, feather, frown, hash, headphones, help-circle, info, italic, key, layout, life-buoy, link-2, link, loader, lock, log-in, log-out, maximize, meh, minimize, minimize-2, minus-circle, minus-square, minus, monitor, moon, more-horizontal, more-vertical, move, music, navigation-2, navigation, octagon, pause-circle, percent, plus-circle, plus-square, plus, power, radio, rss, search, server, share, shopping-bag, sidebar, smartphone, smile, square, table-2, tablet, target, terminal, trash-2, trash, triangle, tv, type, upload, x-circle, x-octagon, x-square, x, zoom-in, zoom-out

The MIT License (MIT) (for the icons listed above)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## ZIP support

The desktop application reads ZIP archives with [yauzl](https://github.com/thejoshwolfe/yauzl) 3.4.0 and its dependency [pend](https://github.com/andrewrk/node-pend) 1.2.0. Both packages include their upstream MIT license in the packaged application.

## Optional RTX Encore and JSONC adapter (updated 2026-12-18)

The optional Encore backend recommends SilyNoMeta's original v2.5.1, accepts v2.5.2 as an optional verified update, and supports verified copies of v2.3.0, v2.4.1, v2.4.2 and v2.5.0. NeuralFrame retrieves the original release archive from the author. The recommended archive and file SHA-256 values are recorded in `src/core/runtime-catalog.json`. The supported engine fingerprints are in `src/core/engine-packages.js`. The public repository provides the author's releases and documentation. [RTX Encore v2.5.1](https://github.com/SilyNoMeta/rtx-encore/releases/tag/v2.5.1)

NeuralFrame installs the release's `THIRD-PARTY-NOTICES.md` as `RTX-Encore-NOTICES.md` beside the loader. A byte-identical copy of the notice for v2.3.0 through v2.4.2 is retained in `assets/licenses` for historical DLL imports. The v2.5.0–v2.5.2 spatial upscaling adapter exposes MoonlightWeb Super Resolution, NIS, FSR 1, SMAA and FXAA. Paired NVIDIA and Streamline files carry their own notices when supplied. [Original third-party notices](https://github.com/SilyNoMeta/rtx-encore/blob/v2.5.1/THIRD-PARTY-NOTICES.md)

The JSONC settings adapter uses Microsoft [jsonc-parser](https://github.com/microsoft/node-jsonc-parser), version 3.3.1, under the MIT license. The dependency retains its upstream LICENSE.md in its package.

## Chinese localization supplement 1 (2026-11-04)

`overlay/zh-cn-extra.json` incorporates Simplified Chinese translations from
Yukikaze20170315/RenoDX-DLSS5-Generic, commit
`9bb6c0fec57ecb28c77938f3feb8155433396d93`, `zh-Hans.hpp` (Copyright (C) 2026,
SPDX-License-Identifier: MIT). Source:
https://github.com/Yukikaze20170315/RenoDX-DLSS5-Generic
The imported translations are supplemented with locally reviewed MFG 1.5.5
UI/diagnostic translations and terminology corrections. The upstream table
describes itself as machine-translated; this supplement does not claim a
complete linguistic review of every inherited entry.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## OptiScaler DLSS-NR (optional download)

OptiScaler DLSS-NR is an independently licensed project, not part of this
application's MIT-licensed implementation:
https://github.com/Dagherbou/OptiScaler_DLSSNR

A second, independently licensed project is offered per game: the pre-SR
multipass fork of the same idea, pinned at the DLSS5-Feeder author's build of
it. Everything below applies to both.
https://github.com/wilsjo2/OptiScaler-DLSSNR-PreSR-Multipass
https://github.com/jlrouzies-fr/OptiScaler-DLSSNR-PreSR-Multipass

The optional backend downloads the official archive of the build a game names
directly from its release page, with a pinned SHA-256 checksum. No upstream
executable, DLL or source is bundled with Swapper, and its setup/removal
scripts are not executed. Upstream binaries remain unmodified; configuration
and tracked deployment are performed by this application.

The upstream GNU GPL version 3 licence (commit 393e070) is downloaded and
checksum-verified separately because it is not included in Dagherbou's release
ZIP; the pre-SR fork carries its own copy inside the archive the pinned digest
already covers, and the fork's PeripheralWarp and FidelityFX v1 notices travel
with it.
The licence, RenoDX attribution, and supplied DirectX/FidelityFX/XeSS notices
are retained in the cache and copied into `OptiScaler/licenses` in the game.
Corresponding upstream source: https://github.com/Dagherbou/OptiScaler_DLSSNR/tree/393e070
Corresponding upstream source for the fork:
https://github.com/jlrouzies-fr/OptiScaler-DLSSNR-PreSR-Multipass/tree/v0.8.92

NVIDIA's Neural Rendering runtime is not supplied by this OptiScaler release.
This integration uses the existing Swapper payload's `nvngx_dlssnr.dll`; it
does not relicense that file or imply NVIDIA support for the integration.

## OptiScaler NR and Dlssg_for_sm86 downloads

The [ShyVortex Pre-SR and MFG builds](https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases) for 0.9.97, 0.10.0, 0.10.10, 0.10.11, 0.10.16 and 0.10.17 include a private Streamline runtime. NeuralFrame retains the supplied GPL, third-party notices, and runtime licence files. The installation plan omits the setup scripts and the retired forwarder. The original host is installed under the selected proxy filename without binary modifications.

The optional SR and RR packages for the original [0.10.11](https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases/tag/v0.10.11), [0.10.16](https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases/tag/v0.10.16) and [0.10.17](https://github.com/ShyVortex/OptiScaler-NR-PreSR-MFG/releases/tag/v0.10.17) hosts use the matching files in [sdli1995's 0.4.3-bugfix2 archive](https://github.com/sdli1995/dlssg_for_sm86/releases/tag/0.4.3-bugfix2). NeuralFrame verifies each selected runtime and kernel against the pinned file hashes. The host retains `OptiScaler/dlssg_sm86/LICENSE.md` and `OptiScaler/dlssg_sm86/THIRD_PARTY_NOTICES.txt`.

The NeuralFrame `nr-3108` package retains the 310.8.SF-v2 model from [SmarterGamers](https://github.com/SmarterGamers/SmarterGamers-DLSS5-Swapper) and its license files. The desktop client uses a pinned package and no longer tracks Swapper application tags as model releases.

The [sdli1995 releases](https://github.com/sdli1995/dlssg_for_sm86/releases) provide the standard sm86 builds for 0.4.2, 0.4.3 and 0.4.3-bugfix2. [RTX-FG-Manager](https://github.com/pandaligx/RTX-FG-Manager/releases/tag/payloads) supplies localized OptiScaler hosts and dedicated Delta Force / Miles Morales builds. Its separate signed standard sm86 distributions remain recognized for existing installations. Each distribution has its own pinned file list and retains its notices.

The optional localized host can reuse verified private libraries from cache. When needed, the application obtains the corresponding binaries from the pinned NVIDIA DLSS and Streamline sources below. The combined licence text in `assets/licenses/Streamline-FG-NOTICES.txt` accompanies the six private runtime DLLs.

## DLSS5-Feeder

The on-demand `feeder` pack contains the client add-ons, 64-bit helper,
shader and diagnostic verifier from [v1.17.0](https://github.com/jlrouzies-fr/DLSS5-Feeder/releases/tag/v1.17.0)
under `feeder/` and the optional [v1.19.0](https://github.com/jlrouzies-fr/DLSS5-Feeder/releases/tag/v1.19.0)
stack under `enhanced/feeder-1.19.0/`. Neither stack is bundled with the desktop app.
The pack includes the MIT licence at `feeder/licenses/DLSS5-Feeder-LICENSE.txt`,
plus `feeder/licenses/THIRD-PARTY-SOURCES.txt` and `feeder/licenses/VORT-LICENSE.txt`.
The v1.17.0 upstream pins are in `src/core/feeder-release.js`.

## RenoDX DLSS 5 add-ons

Two builds of [ShortFuse's RenoDX](https://github.com/clshortfuse/renodx) are
available as separate downloads: `renodx-nr` (generic DLSS 5) and
`renodx-multipass` (DLSS Tool, used instead for multipass). These packs
include `licenses/renodx-nr/THIRD_PARTY_NOTICES.md` and
`licenses/renodx-multipass/THIRD_PARTY_NOTICES.md`, respectively.
The upstream [community releases](https://github.com/RankFTW/rhi-repo/releases)
are pinned by URL and digest in `src/core/renodx-release.js`.

## dgVoodoo2

dgVoodoo2 is a separately licensed runtime dependency for DX8/DX9 translation:
https://github.com/dege-diosg/dgVoodoo2
https://dege.freeweb.hu/dgVoodoo2/ReadmeGeneral/

Its binaries are not bundled with this application. When a DX8/DX9 installation
is requested, the application downloads the complete official v2.87.5 archive,
verifies its pinned SHA-256 checksum and retains the original documentation
and licence in its component cache. dgVoodoo2 remains under its author's
licence, not this application's MIT licence.

## DLSS5-Autopilot

The emulator profile table and parts of the Vulkan/Feeder installation model
were adapted from DLSS5-Autopilot:
https://github.com/Kizzuwatnaa/DLSS5-Autopilot

MIT License

Copyright (c) 2026 DLSS 5 Autopilot contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

DLSS5-Autopilot downloads third-party components at runtime. Those components
remain under their own licences.

## Game-library artwork (local supplement 1.4)

Game artwork is fetched at runtime from public official store assets, not
bundled with the application or licensed under its MIT license. Artwork,
logos and characters remain the property of their respective rights holders.
Known title mappings reference these official listings:

- Wuthering Waves: https://store.steampowered.com/app/3513350/Wuthering_Waves/
- Honkai: Star Rail: https://store.epicgames.com/p/honkai-star-rail

The UI uses installed system fonts, preferring Noto Sans SC with Microsoft
YaHei fallbacks. No font binaries are redistributed by this supplement.

## MFGAdaUnlock-RenoDx (Enhanced MFG Add-on)

The managed component pack contains `renodx-mfgunlock.addon64` (1.5.5).
Upstream releases: https://github.com/mavismmg/MFGAdaUnlock-RenoDx/releases

Licensed under the MIT License (Copyright (c) 2026 mavismmg). The full license
text is included in the downloadable `mfg-renodx` pack at
`enhanced/mfg/licenses/MFGAdaUnlock-RenoDx-LICENSE.txt`.

## MFG-Unlocker (RTXMFG Universal Unlocker)

The independent loader recommends the original `MFGUnlocker.dll` 1.7.2, offers 1.7.3, [1.8.0](https://github.com/dashdogy/MFG-Unlocker/releases/tag/v1.8.0) and [1.8.1](https://github.com/dashdogy/MFG-Unlocker/releases/tag/v1.8.1) as verified options, and accepts the verified originals from 1.7.1 and 1.7.0. The classic DLSS-G OptiScaler ASI uses its 1.7.0 companion pack. The standalone and OptiScaler XeMFG routes use the original 1.7.2 DLL by default. You can also select verified 1.7.3, 1.8.0 and 1.8.1 engines. The optional paired OptiScaler host, LICENSE and SOURCE.txt come from the [original dashdogy distribution](https://github.com/dashdogy/OptiScaler/releases/tag/mfgunlocker-v1.7.2).

The [1.8.0 OptiScaler host](https://github.com/dashdogy/OptiScaler/releases/tag/mfgunlocker-v1.8.0) is a separate dashdogy build. Its GPLv3 license and corresponding source reference are published as `LICENSE` and `SOURCE.txt` alongside the DLL. The [corresponding source](https://github.com/dashdogy/OptiScaler/tree/9267fa83af40f495892377677ed19f7dd9419c8e) is distinct from the ShyVortex NR builds. The [1.8.1 host](https://github.com/dashdogy/OptiScaler/releases/tag/mfgunlocker-v1.8.1) ships its own GPLv3 license and [corresponding source](https://github.com/dashdogy/OptiScaler/tree/50dc2b121cf48e13248448743b74c7e490fac43b).

The [1.8.0](https://github.com/dashdogy/MFG-Unlocker/blob/v1.8.0/NOTICE.md) and [1.8.1](https://github.com/dashdogy/MFG-Unlocker/blob/v1.8.1/NOTICE.md) release notices identify NVIDIA Streamline SDK 2.14.1 as the source of `sl.interposer.dll` in `Only for games without DLSS/RTXMFG-Streamline`. Keep `LICENSE-Streamline.txt` and `Streamline-3rd-party-licenses.md` with that DLL. NeuralFrame verifies all three files separately from the private Streamline runtime in ShyVortex packages.

The standalone XeMFG route downloads Intel XeSS SDK 3.0.2 from Intel and installs `libxess_fg.dll`, `libxell.dll`, `LICENSE.txt` and `third-party-programs.txt` together under `RTXMFG-XeSS`. The OptiScaler XeMFG plugin uses the compatible Intel libraries already installed with the host. [Intel XeSS SDK 3.0.2](https://github.com/intel/xess/releases/tag/v3.0.2)

MFG Unlocker is licensed under the [MIT License](https://github.com/dashdogy/MFG-Unlocker/blob/v1.8.0/LICENSE) (Copyright (c) 2026 Michael Robles). The full license
text is tracked at `assets/licenses/MFG-Unlocker-LICENSE.txt` and prepared as the bundled `mfg-license` component at `enhanced/mfg/licenses/MFG-Unlocker-LICENSE.txt`. This is separate from the original 1.7.2 archive, which contains only the DLL.

## ANR FG Beta B20

NeuralFrame downloads the full package and add-on directly from Apex Compute's [B20 release](https://github.com/apex-compute/ANR/releases/tag/FG-V.B20). Both original archives are verified against the author's SHA-256 sums. The full package includes the upstream OptiScaler GPL-3.0 license at `LICENSES/OptiScaler-GPL-3.0.txt`. Its corresponding source is available with the same release. The add-on uses the player's OptiScaler installation. [OptiScaler source for B20](https://github.com/apex-compute/ANR/releases/download/FG-V.B20/anr-fg-V.B20-full-optiscaler-source.zip)

## NVIDIA Streamline SDK v2.14.16 & DLSS / DLSS-G 310.9.16.0

The on-demand October 2026 runtime stack in `enhanced/streamline-2.14.16/` is
sourced from the official NVIDIA Streamline v2.14.16 release (2026-10-13):
https://github.com/NVIDIA-RTX/Streamline/releases/tag/v2.14.16

Streamline interposer and plugin binaries (`sl.*.dll`) are provided under the
NVIDIA Streamline MIT License; NVIDIA NGX binaries (`nvngx_dlss.dll` and
`nvngx_dlssg.dll` v310.9.16.0) remain under the NVIDIA NGX SDK License Agreement.

For the optional native runtime updates, NeuralFrame downloads 310.9.16 SR, RR, FG and licence files from [NVIDIA DLSS](https://github.com/NVIDIA/DLSS/tree/9981c6350dc58c0ce21f024fd65e31e851c31689). It uses the [RankFTW Streamline 2.14.16.0 v2 archive](https://github.com/RankFTW/rhi-repo/releases/tag/streamline-2.14.16.0-v2) for eleven DLLs matching the official SDK by SHA-256, with the [NVIDIA Streamline licence](https://github.com/NVIDIA-RTX/Streamline/blob/625db07d4bca5abc67d781c42af7e7fb0761f1b6/license.txt).

## Enhanced upstream 32-bit WinMM preloader (local build)

`dist/runtime-bootstrap/enhanced/zh-cn/winmm.dll` is compiled from the
MIT-licensed Enhanced 2.3.1 source at commit
`f615e5719da887709e17d86564a4f0edd42a7bdc`:
https://github.com/skyi7943-cmd/DLSS5-Swapper-Enhanced/commit/f615e5719da887709e17d86564a4f0edd42a7bdc
NeuralFrame adapts the bridge with per-game compatibility switches, isolated
registry fallback namespaces, and preservation of the Feeder host CPU affinity.
The Steam install-script parser, legacy API compatibility, dgVoodoo defaults
and discovery fixes are also adapted from this MIT-licensed revision.
The corresponding C source, export definition and build script are included in
the source package. The upstream MIT notice is reproduced above under DLSS 5 Swapper and Enhanced.

## RTX-FG-Manager game profile integration

The Miles Morales profile checks and recovery behavior were adapted from RTX-FG-Manager 4.3.42. The driver interface follows the public NVIDIA NVAPI DRS headers. [RTX-FG-Manager source](https://github.com/pandaligx/RTX-FG-Manager/tree/v4.3.42/rust/src/miles_profile) · [NVIDIA NVAPI](https://github.com/NVIDIA/nvapi)

MIT License

Copyright (c) 2026 RTX FG Manager contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Offline game search names

The Chinese and English names and store identifiers in `src/core/game-search-names.json`
are derived directly from [Wikidata CC0 data](https://www.wikidata.org/wiki/Wikidata:Data_access).
The developer command `npm run refresh:game-names` queries Windows game labels and
Steam, GOG, Microsoft Store and Epic Games Store identifiers. The desktop app
looks up titles offline.

## Liquid Glass UI

NeuralFrame includes the WebGL2 renderer, DOM snapshot painter, and the switch's control shader, optics, spring motion and gestures from Liquid Glass UI. The desktop integration starts rendering on interaction and releases control views when idle or hidden. [Upstream source](https://github.com/bilalgursen/liquid-glass/tree/6dedc5d0e7f54b04740bf250d82dab23f9f0a72e)

The upstream Liquid Glass UI renderer also incorporates MIT-licensed optics and motion references from [0kzh/glisse](https://github.com/0kzh/glisse), [Glass-HQ/liquid-glass](https://github.com/Glass-HQ/liquid-glass) (0.0.2), and [iyinchao/liquid-glass-studio](https://github.com/iyinchao/liquid-glass-studio).

MIT License

Copyright (c) 2026 Bilal Abdullah Gürşen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
