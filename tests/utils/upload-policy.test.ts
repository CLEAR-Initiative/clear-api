/**
 * The upload allowlist and key hygiene (src/utils/upload-policy.ts), shared by
 * `/api/upload` (tests/routes/upload.test.ts drives it over HTTP) and GraphQL
 * `createManualSignal(media:)`.
 */

import { describe, it, expect } from "vitest";
import {
  SOURCE_UPLOAD_CONTENT_TYPES,
  isAllowedContentType,
  normaliseMimeType,
  safeExtension,
} from "../../src/utils/upload-policy.js";

describe("isAllowedContentType", () => {
  it.each([
    "image/jpeg",
    "image/heic",
    "video/mp4",
    "video/quicktime",
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "text/csv",
    "TEXT/PLAIN; charset=utf-8",
  ])("allows %s", (type) => expect(isAllowedContentType(type)).toBe(true));

  it.each([
    "text/html",
    "application/xhtml+xml",
    "image/svg+xml",
    "application/javascript",
    "text/javascript",
    "application/octet-stream",
    "",
    undefined,
  ])("refuses %s", (type) => expect(isAllowedContentType(type)).toBe(false));

  it("allows only PDFs on the source-archive path", () => {
    expect(isAllowedContentType("application/pdf", SOURCE_UPLOAD_CONTENT_TYPES)).toBe(true);
    expect(isAllowedContentType("image/png", SOURCE_UPLOAD_CONTENT_TYPES)).toBe(false);
  });
});

describe("normaliseMimeType", () => {
  it("lowercases and drops parameters", () => {
    expect(normaliseMimeType("Text/CSV; charset=UTF-8")).toBe("text/csv");
    expect(normaliseMimeType(null)).toBe("");
  });
});

describe("safeExtension", () => {
  it.each([
    ["photo.JPG", "jpg"],
    ["archive.tar.gz", "gz"],
    ["noext", ""],
    ["evil.html/../x", ""],
    ["x.<script>", ""],
    ["x.averyveryverylongext", ""],
  ])("%s → %j", (name, ext) => expect(safeExtension(name)).toBe(ext));
});
