import assert from "node:assert";
import { describe, it } from "node:test";
import { createFileUrlResolver, isValidObjectKey, keyFromR2Ref, readR2Config } from "./file-url.js";

const config = {
  accountId: "acct123",
  accessKeyId: "AKIATEST",
  secretAccessKey: "secret-test",
  bucket: "athlevo-private-test",
};

const BLOB_URL = "https://abc123.public.blob.vercel-storage.com/medical-studies/estudio-xyz.pdf";

function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => {};
  return fn().finally(() => {
    console.error = original;
  });
}

describe("isValidObjectKey / keyFromR2Ref", () => {
  it("accepts public/ and private/ keys", () => {
    assert.ok(isValidObjectKey("private/medical-studies/2027/01/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab"));
    assert.ok(isValidObjectKey("public/logos/2027/01/x_1"));
    assert.strictEqual(keyFromR2Ref("r2:private/a/b"), "private/a/b");
  });

  it("rejects traversal, other prefixes and odd characters", () => {
    for (const key of ["../secret", "private/../x", "private/a/./b", "other/a", "private/a b", "private/a.pdf", "private//a", "private/a/", ""]) {
      assert.strictEqual(isValidObjectKey(key), false, key);
    }
    assert.strictEqual(keyFromR2Ref("r2:"), null);
    assert.strictEqual(keyFromR2Ref(BLOB_URL), null);
    assert.strictEqual(keyFromR2Ref(null), null);
  });
});

describe("readR2Config", () => {
  it("returns null when any variable is missing", () => {
    assert.strictEqual(readR2Config({ R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c" }), null);
    assert.deepStrictEqual(
      readR2Config({ R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c", R2_PRIVATE_BUCKET: "d" }),
      { accountId: "a", accessKeyId: "b", secretAccessKey: "c", bucket: "d" }
    );
  });
});

describe("createFileUrlResolver", () => {
  const resolve = createFileUrlResolver(config);

  it("signs a valid r2: ref as a one-hour GET URL on the account's R2 endpoint", async () => {
    const key = "private/medical-studies/2027/01/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab";
    const signed = await resolve(`r2:${key}`);
    assert.ok(signed);
    const url = new URL(signed);
    assert.strictEqual(url.protocol, "https:");
    assert.ok(url.hostname.endsWith("acct123.r2.cloudflarestorage.com"), url.hostname);
    assert.ok(`${url.hostname}${url.pathname}`.includes(config.bucket));
    assert.ok(url.pathname.endsWith(`/${key}`), url.pathname);
    assert.strictEqual(url.searchParams.get("X-Amz-Expires"), "3600");
    assert.ok(url.searchParams.get("X-Amz-Signature"));
    assert.match(url.searchParams.get("X-Amz-Credential") ?? "", /^AKIATEST\//);
    assert.strictEqual(url.searchParams.get("x-amz-checksum-mode"), null);
  });

  it("returns legacy Blob URLs and other values unchanged", async () => {
    assert.strictEqual(await resolve(BLOB_URL), BLOB_URL);
    assert.strictEqual(await resolve("https://example.com/file.pdf"), "https://example.com/file.pdf");
    assert.strictEqual(await resolve(null), null);
    assert.strictEqual(await resolve(undefined), null);
  });

  it("does not sign an r2: ref with an invalid key", async () => {
    for (const value of ["r2:../secret", "r2:private/../x", "r2:other/a", "r2:"]) {
      assert.strictEqual(await quietly(() => resolve(value)), value);
    }
  });

  it("returns null for an r2: ref when R2 is not configured, without throwing", async () => {
    const unconfigured = createFileUrlResolver(null);
    assert.strictEqual(await quietly(() => unconfigured("r2:private/a/b")), null);
    assert.strictEqual(await unconfigured(BLOB_URL), BLOB_URL);
  });
});
