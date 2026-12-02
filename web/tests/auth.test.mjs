import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  issueSessionToken,
  SESSION_COOKIE,
  verifyAccessPassword,
  verifySessionToken,
} from "../src/lib/auth.ts";
import { authorizeApiRequest } from "../src/lib/requestAuth.ts";
import { POST as uploadVideoRoute } from "../src/app/api/upload/route.ts";
import { config as proxyConfig } from "../src/proxy.ts";

const secret = "unit-test-secret-that-is-at-least-32-characters-long";
process.env.CLIPPER_AUTH_SECRET = secret;
process.env.CLIPPER_ACCESS_PASSWORD = "correct horse battery staple";
const fixedNow = Date.UTC(2026, 10, 11, 10, 0, 0);

test("session token verifies before expiry", () => {
  const token = issueSessionToken(fixedNow);
  assert.equal(verifySessionToken(token, fixedNow + 1000), true);
});

test("expired session token is rejected", () => {
  const token = issueSessionToken(fixedNow);
  assert.equal(verifySessionToken(token, fixedNow + 8 * 60 * 60 * 1000), false);
});

test("tampered and malformed session tokens are rejected", () => {
  const token = issueSessionToken(fixedNow);
  const [expires, nonce, signature] = token.split(".");
  const changedSignature = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
  assert.equal(verifySessionToken(`${expires}.${nonce}.${changedSignature}`, fixedNow), false);
  assert.equal(verifySessionToken("not-a-session", fixedNow), false);
});

test("session token is bound to its signing secret", () => {
  const token = issueSessionToken(fixedNow);
  const original = process.env.CLIPPER_AUTH_SECRET;
  process.env.CLIPPER_AUTH_SECRET = `${secret}-different`;
  assert.equal(verifySessionToken(token, fixedNow), false);
  process.env.CLIPPER_AUTH_SECRET = original;
});

test("password comparison requires exact configured password", () => {
  const original = process.env.CLIPPER_ACCESS_PASSWORD;
  process.env.CLIPPER_ACCESS_PASSWORD = "correct horse battery staple";
  assert.equal(verifyAccessPassword("correct horse battery staple"), true);
  assert.equal(verifyAccessPassword("incorrect password"), false);
  process.env.CLIPPER_ACCESS_PASSWORD = original;
});

test("proxy excludes streaming upload route while authorizeApiRequest protects /api/upload above 10 MiB", async () => {
  assert.ok(proxyConfig.matcher.some((pattern) => pattern.includes("api/upload")));

  const token = issueSessionToken(Date.now());
  const baseUrl = "http://localhost:3000/api/upload?fileName=big_clip.mp4";

  // 1. Unauthenticated request is rejected even though proxy bypasses /api/upload
  const unauthRes = await uploadVideoRoute(
    new Request(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array([0, 1, 2, 3]),
    }),
  );
  assert.equal(unauthRes.status, 401);

  // 2. Cross-origin mutating request is blocked (403)
  const crossSiteErr = authorizeApiRequest(
    new Request(baseUrl, {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        Cookie: `${SESSION_COOKIE}=${token}`,
      },
    }),
  );
  assert.equal(crossSiteErr?.status, 403);

  // 3. Mismatched Content-Length (truncated stream) returns 400 and cleans partial file
  const truncatedRes = await uploadVideoRoute(
    new Request("http://localhost:3000/api/upload", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": "4096",
        "x-file-name": "trunc_test.mp4",
        Origin: "http://localhost:3000",
        Cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: new Uint8Array(64),
    }),
  );
  assert.equal(truncatedRes.status, 400);

  // 4. Full >10 MiB upload streams cleanly to disk without 10 MiB truncation
  const over10MiB = 10 * 1024 * 1024 + 512 * 1024;
  const payload = new Uint8Array(over10MiB);
  // Minimal valid MP4 ftyp header
  payload.set([0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 0);
  const okRes = await uploadVideoRoute(
    new Request("http://localhost:3000/api/upload", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(over10MiB),
        "x-file-name": "over10mb_test.mp4",
        Origin: "http://localhost:3000",
        Cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: payload,
    }),
  );
  assert.equal(okRes.status, 200);
  const uploaded = await okRes.json();
  try {
    assert.equal(uploaded.size, over10MiB);
    assert.equal(fs.statSync(uploaded.path).size, over10MiB);
  } finally {
    if (uploaded?.path) {
      fs.rmSync(uploaded.path, { force: true });
    }
  }
});
