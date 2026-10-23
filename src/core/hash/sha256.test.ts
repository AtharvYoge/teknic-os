import { describe, expect, it } from "vitest";
import { sha256Hex, sha256HexOfBytes } from "./sha256";

describe("sha256Hex", () => {
  it("matches the FIPS 180-4 test vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
    expect(sha256Hex("a".repeat(1_000_000))).toBe("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  });

  it("hashes the UTF-8 bytes, block boundaries included", () => {
    expect(sha256Hex("अ")).toBe("46e609d1a3a1624fb7e9f65fc56cbdd09d15980fb4a4b8e13dc195617bdeade6");
    expect(sha256Hex("१. कृत्रिम अट.\n२. पेमेंट आगाऊ.")).toBe("4120f6c863b1fa576be4f8f0d72bb6d6212647e7334fdaa4d67f19397884fb51");
    expect(sha256Hex("a".repeat(55))).toBe("9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318");
    expect(sha256Hex("a".repeat(56))).toBe("b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a");
    expect(sha256Hex("a".repeat(64))).toBe("ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb");
  });

  it("hashes raw bytes the same way (image assets)", () => {
    expect(sha256HexOfBytes(new Uint8Array([0x61, 0x62, 0x63]))).toBe(sha256Hex("abc"));
    // Non-UTF-8 bytes; the digest is the one `shasum -a 256` (and the Rust host) gives.
    expect(sha256HexOfBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]))).toBe(
      "218ad85a233eff829618a6865ab681222b734c62d35a32b3eabd5c37d8945f86",
    );
  });
});
