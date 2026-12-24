import assert from "node:assert";
import { before, describe, it } from "node:test";

// No real database: a placeholder URL lets src/db build its client (no
// connection is made until a query runs), and `db.select` is replaced below.
process.env.DATABASE_URL ??= "postgresql://test:test@localhost/test";
process.env.NODE_ENV = "production";
Object.assign(process.env, {
  R2_ACCOUNT_ID: "acct123",
  R2_ACCESS_KEY_ID: "AKIATEST",
  R2_SECRET_ACCESS_KEY: "secret-test",
  R2_PRIVATE_BUCKET: "athlevo-private-test",
});

const BLOB_URL = "https://abc123.public.blob.vercel-storage.com/events/reglamento.pdf";

/** A query builder whose every step returns itself and that resolves to `rows`. */
function fakeQuery(rows: unknown[]) {
  const builder: Record<string, unknown> = {};
  for (const step of ["from", "where", "orderBy", "innerJoin", "leftJoin", "limit"]) {
    builder[step] = () => builder;
  }
  builder.then = (resolve: (value: unknown[]) => unknown, reject: (err: unknown) => unknown) =>
    Promise.resolve(rows).then(resolve, reject);
  return builder;
}

describe("eventDocumentsService", () => {
  let service: typeof import("./eventDocuments.service.js").eventDocumentsService;
  let db: NonNullable<typeof import("../db/index.js").db>;

  before(async () => {
    const dbModule = await import("../db/index.js");
    assert.ok(dbModule.db);
    db = dbModule.db;
    service = (await import("./eventDocuments.service.js")).eventDocumentsService;
  });

  const baseRow = { eventId: 7, documentType: "rules", title: "Reglamento", mimeType: "application/pdf", sizeBytes: 1234 };

  it("getByEvent signs r2: files and keeps legacy Blob URLs", async () => {
    (db as unknown as { select: () => unknown }).select = () =>
      fakeQuery([
        { ...baseRow, id: 2, fileUrl: "r2:private/event-documents/2027/01/abc-123" },
        { ...baseRow, id: 1, fileUrl: BLOB_URL },
      ]);

    const result = await service.getByEvent({ eventId: 7 });
    assert.ok(result.success, JSON.stringify(result));
    const [r2Doc, blobDoc] = result.data!;

    const url = new URL(r2Doc.fileUrl!);
    assert.ok(url.hostname.endsWith("acct123.r2.cloudflarestorage.com"));
    assert.ok(url.pathname.endsWith("/private/event-documents/2027/01/abc-123"));
    assert.strictEqual(url.searchParams.get("X-Amz-Expires"), "3600");
    assert.strictEqual(blobDoc.fileUrl, BLOB_URL);
  });

  it("getParticipantDocumentsByAthlete signs r2: files", async () => {
    (db as unknown as { select: () => unknown }).select = () =>
      fakeQuery([
        { ...baseRow, id: 3, eventParticipantId: 9, athleteId: 5, metadata: null, fileUrl: "r2:private/participant-documents/2027/01/x" },
      ]);

    const result = await service.getParticipantDocumentsByAthlete({ athleteId: 5 });
    assert.ok(result.success, JSON.stringify(result));
    assert.match(result.data![0].fileUrl!, /^https:\/\/.*r2\.cloudflarestorage\.com\/.*X-Amz-Signature=/);
    assert.strictEqual(result.data![0].athleteId, 5);
  });
});
