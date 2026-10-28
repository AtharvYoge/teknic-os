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
