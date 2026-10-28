# Third-party components

Every component below allows commercial use and runs offline. This page records the licence text each one ships under.

## lopdf 0.42 (Document Vault PDF text)

- Source: https://github.com/J-F-Liu/lopdf
- Licence: MIT, as declared in its `Cargo.toml` and in the `LICENSE` file shipped with the crate, which reads:

```
MIT License

Copyright (c) 2016 Junfeng Liu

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
```

It is built with default features off. Its dependency tree (checked with `cargo metadata`) is licensed under MIT, Apache-2.0, Zlib, BSD-3-Clause or Unicode-3.0. Where a crate offers a choice (for example `r-efi`: MIT, Apache-2.0 or LGPL), TEKNIC OS uses it under MIT or Apache-2.0. All of these allow commercial use.

## objc2 family (macOS only: Vision OCR)

Linked only into the macOS build, to call Apple's built-in Vision text recognition and
CoreGraphics PDF rendering. No model or data is downloaded; everything runs on the Mac.

| Crate | Version | Licence (from its `Cargo.toml`) |
|---|---|---|
| objc2 | 0.6 | MIT |
| objc2-foundation | 0.3.2 | MIT |
| objc2-core-foundation | 0.3.2 | Zlib OR Apache-2.0 OR MIT (used under MIT) |
| objc2-core-graphics | 0.3.2 | Zlib OR Apache-2.0 OR MIT (used under MIT) |
| objc2-vision | 0.3.2 | Zlib OR Apache-2.0 OR MIT (used under MIT) |

- Source: https://github.com/madsmtm/objc2
- The Vision and CoreGraphics frameworks themselves are part of macOS and are not redistributed.

## LAN sync (mdns-sd, snow, spake2, blake3 and their dependencies)

Used by two-way sync between paired TEKNIC OS computers on the local network (see
`docs/sync.md`). All pure Rust, compiled in; nothing is downloaded at run time and no system
service (Bonjour or similar) is required. All licences permit commercial use.

| Crate | Version | Licence (from its `Cargo.toml`) |
|---|---|---|
| mdns-sd | 0.21.6 | Apache-2.0 OR MIT (used under MIT) |
| if-addrs | 0.15.0 | MIT OR BSD-3-Clause (used under MIT) |
| socket-pktinfo | 0.4.1 | MIT |
| flume | 0.12.0 | Apache-2.0 OR MIT (used under MIT) |
| snow | 0.10.0 | Apache-2.0 OR MIT (used under MIT) |
| spake2 | 0.4.0 | MIT OR Apache-2.0 (used under MIT) |
| curve25519-dalek | 4.1.3 | BSD-3-Clause |
| curve25519-dalek-derive | 0.1.1 | MIT OR Apache-2.0 (used under MIT) |
| fiat-crypto | 0.2.9 | MIT OR Apache-2.0 OR BSD-1-Clause (used under MIT) |
| chacha20poly1305 | 0.10.1 | Apache-2.0 OR MIT (used under MIT) |
| chacha20 | 0.9.1, 0.10.2 | Apache-2.0 OR MIT (used under MIT) |
| poly1305 | 0.8.0 | Apache-2.0 OR MIT (used under MIT) |
| aes-gcm | 0.10.3 | Apache-2.0 OR MIT (used under MIT) |
| aead | 0.5.2 | MIT OR Apache-2.0 (used under MIT) |
| ctr | 0.9.2 | MIT OR Apache-2.0 (used under MIT) |
| ghash | 0.5.1 | Apache-2.0 OR MIT (used under MIT) |
| polyval | 0.6.2 | Apache-2.0 OR MIT (used under MIT) |
| universal-hash | 0.5.1 | MIT OR Apache-2.0 (used under MIT) |
| opaque-debug | 0.3.1 | MIT OR Apache-2.0 (used under MIT) |
| hkdf | 0.12.4 | MIT OR Apache-2.0 (used under MIT) |
| hmac | 0.12.1 | MIT OR Apache-2.0 (used under MIT) |
| blake3 | 1.8.7 | CC0-1.0 OR Apache-2.0 OR Apache-2.0 WITH LLVM-exception (used under Apache-2.0) |
| constant_time_eq | 0.4.2 | CC0-1.0 OR MIT-0 OR Apache-2.0 (used under MIT-0) |

- Sources: https://github.com/keepsimple1/mdns-sd, https://github.com/mcginty/snow,
  https://github.com/RustCrypto/PAKEs, https://github.com/BLAKE3-team/BLAKE3,
  https://github.com/dalek-cryptography/curve25519-dalek, https://github.com/RustCrypto/AEADs,
  https://github.com/RustCrypto/MACs, https://github.com/RustCrypto/KDFs,
  https://github.com/zesterer/flume, https://github.com/messense/if-addrs
- BSD-3-Clause (curve25519-dalek) requires its copyright notice and licence text to be
  reproduced with binary distributions; it is listed here and must ship with the installer's
  licence notices.
