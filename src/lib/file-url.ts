import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Stored files, as vca-server writes them in the database.
 *
 * New files live in Cloudflare R2 and are stored as `r2:<key>`, where the key
 * starts with `public/` or `private/`. Files uploaded before the move stay in
 * Vercel Blob and keep their full https URL. Both kinds live side by side in
 * the same text columns, so every file field handed to Tania goes through
 * `resolveFileUrl`.
 *
 * Key validation mirrors vca-server's `src/lib/storage/ref.ts`.
 */

export const R2_REF_PREFIX = "r2:";

/** Signed read URLs live for one hour: enough for Tania to download within a turn. */
export const READ_URL_TTL_SECONDS = 60 * 60;

const KEY_PATTERN = /^(public|private)\/[\w\-/]+$/;

/** A well-formed object key: known visibility, no `..`, no empty segments. */
export function isValidObjectKey(key: string): boolean {
  return (
    KEY_PATTERN.test(key) &&
    !key.includes("//") &&
    !key.endsWith("/") &&
    key.split("/").every((segment) => segment !== ".." && segment !== ".")
  );
}

/** The object key of an `r2:` ref, or null if the value is not a valid one. */
export function keyFromR2Ref(value: string | null | undefined): string | null {
  if (!value?.startsWith(R2_REF_PREFIX)) return null;
  const key = value.slice(R2_REF_PREFIX.length);
  return isValidObjectKey(key) ? key : null;
}

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

/**
 * R2 credentials from the environment, or null when any is missing. The token
 * only needs Object Read on this environment's private bucket.
 */
export function readR2Config(env: NodeJS.ProcessEnv = process.env): R2Config | null {
  const accountId = env.R2_ACCOUNT_ID;
  const accessKeyId = env.R2_ACCESS_KEY_ID;
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY;
  const bucket = env.R2_PRIVATE_BUCKET;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
  return { accountId, accessKeyId, secretAccessKey, bucket };
}

export function createR2Client(config: R2Config): S3Client {
  return new S3Client({
    region: "auto",
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    // Recent SDKs add checksum parameters by default; R2 only needs them when
    // an operation requires them, and they would end up in the signed URL.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

export type FileUrlResolver = (value: string | null | undefined) => Promise<string | null>;

/**
 * Builds a resolver bound to one R2 config (`null` = not configured).
 * - valid `r2:<key>` → presigned GET URL, valid for one hour;
 * - `r2:` with an invalid key → returned unchanged, never signed;
 * - anything else (legacy Blob URL, external URL) → unchanged; null/undefined → null.
 * When R2 is not configured, an `r2:` ref resolves to null and an error is logged,
 * so one file never breaks the whole tool response.
 */
export function createFileUrlResolver(config: R2Config | null): FileUrlResolver {
  let client: S3Client | null = null;

  return async (value) => {
    if (value == null) return null;
    if (!value.startsWith(R2_REF_PREFIX)) return value;

    const key = keyFromR2Ref(value);
    if (!key) {
      console.error("[file-url] Invalid R2 ref, not signing it");
      return value;
    }

    if (!config) {
      console.error(
        "[file-url] R2 is not configured (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_PRIVATE_BUCKET): cannot resolve an r2: file"
      );
      return null;
    }

    try {
      client ??= createR2Client(config);
      return await getSignedUrl(
        client,
        new GetObjectCommand({ Bucket: config.bucket, Key: key }),
        { expiresIn: READ_URL_TTL_SECONDS }
      );
    } catch (err) {
      console.error("[file-url] Failed to sign R2 URL:", err instanceof Error ? err.message : err);
      return null;
    }
  };
}

let defaultResolver: FileUrlResolver | null = null;

/** Resolves a stored file value with the R2 config from process.env (read on first use). */
export function resolveFileUrl(value: string | null | undefined): Promise<string | null> {
  defaultResolver ??= createFileUrlResolver(readR2Config());
  return defaultResolver(value);
}
