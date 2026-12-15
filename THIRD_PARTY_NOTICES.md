# Third-party notices

Web Archiver and SpineWall bundle or depend on the components below. Each is under its own license.
Keep this file with every copy of the project and with every build you distribute.

## Spine Runtimes (Esoteric Software): IMPORTANT

`extension/lib/spine-webgl.min.js` and `desktop/player/lib/spine-webgl.min.js` are the Spine Runtimes (spine-ts WebGL), © Esoteric Software LLC.
They are **not** open source. Under the Spine Runtimes License Agreement below, **each user of this software must have their own Spine Editor license**
(https://esotericsoftware.com/spine-purchase), unless the distributor holds a license and meets Section 2 of the Spine Editor License Agreement
(https://esotericsoftware.com/spine-editor-license). Anyone who modifies this software and keeps the Spine Runtimes in it also needs their own Spine Editor license.
The license text must stay with every copy:

> **Spine Runtimes License Agreement**
> Last updated November 14, 2026. Replaces all prior versions.
>
> Copyright (c) 2013-2026, Esoteric Software LLC
>
> You may integrate the Spine Runtimes into software or otherwise create derivative works of the Spine Runtimes (collectively, "Products"), provided that:
>
> (a) each user of the Products obtains their own Spine Editor license, unless you have licensed the Spine Editor and comply with Section 2 of the Spine Editor License Agreement (https://esotericsoftware.com/spine-editor-license);
> (b) Products made available to others do not substitute for the Spine Editor in creating or editing skeletons or animations for the Spine Runtimes; and
> (c) redistribution of the Products in any form includes this license and copyright notice.
>
> A user is any person or entity that uses a Product other than to integrate or evaluate the Spine Runtimes.
>
> THE SPINE RUNTIMES ARE PROVIDED BY ESOTERIC SOFTWARE LLC "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL ESOTERIC SOFTWARE LLC BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES, BUSINESS INTERRUPTION, OR LOSS OF USE, DATA, OR PROFITS) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THE SPINE RUNTIMES, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## JavaScript libraries (in `extension/`; the desktop player has its own copy of the Spine runtime only)

| Component | Files | License | Upstream |
|---|---|---|---|
| JSZip 3.10.2 (includes pako and other small helpers) | `jszip.min.js` | MIT or GPL-3.0 (dual; used here under MIT) | https://github.com/Stuk/jszip |
| gifenc | `lib/gifenc.js` | MIT | https://github.com/mattdesl/gifenc |
| mp4-muxer | `lib/mp4-muxer.js` | MIT | https://github.com/Vanilagy/mp4-muxer |
| WebPXMux.js (WebAssembly built with Emscripten from libwebp) | `lib/webpxmux.min.js`, `lib/webpxmux.wasm` | MIT (libwebp: BSD-3-Clause) | https://github.com/sumimakito/webpxmux.js |

### MIT License: copyright notices

The MIT License below applies to each of these components, with the copyright notice given for it:

- **JSZip**: Copyright (c) 2009-2016 Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso
- **pako** (inside JSZip): Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn
- **gifenc**: Copyright (c) 2017 Matt DesLauriers
- **mp4-muxer**: Copyright (c) 2023 Vanilagy
- **WebPXMux.js**: Copyright (c) the author of WebPXMux.js (sumimakito). Its README states it is released under the MIT license; the repository has no separate LICENSE file, so there is no year or fuller notice to quote.
- JSZip's browser bundle also contains small MIT/ISC helper packages (lie, immediate, set-immediate-shim, inherits, parts of readable-stream); they keep their authors' copyrights, listed in JSZip's own license notice at https://github.com/Stuk/jszip/blob/main/LICENSE.markdown.

```
The MIT License (MIT)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### libwebp (inside `webpxmux.wasm`): BSD-3-Clause

```
Copyright (c) 2010, Google Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

  * Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

  * Neither the name of Google nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

The WebAssembly module was built with Emscripten, whose runtime code is available under the MIT license.

## Python packages (used by the desktop app; installed from PyPI, not stored in this repository)

| Package | License |
|---|---|
| pywebview | BSD-3-Clause |
| pystray | LGPL-3.0-or-later (used unmodified, imported as a normal Python library; in the built `SpineWall` folder it stays a separate, replaceable file) |
| Pillow | HPND (MIT-CMU) |
| PyInstaller (build tool only, not shipped) | GPL-2.0 with an exception that lets the executables it produces be licensed any way you like |

`build_exe.bat` writes the full license texts of every Python package that ends up in the build to `THIRD_PARTY_PYTHON_LICENSES.txt` next to `SpineWall.exe`.
The WebView2 runtime that SpineWall uses is Microsoft's and is not distributed with this project.
