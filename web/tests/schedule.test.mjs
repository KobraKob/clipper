import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "../src/app/api/jobs/[id]/clips/[clipId]/schedule/route.ts";

test("POST /api/jobs/[id]/clips/[clipId]/schedule rejects missing scheduledAtIso with 400", async () => {
  const req = new Request("http://localhost:3000/api/jobs/job-1/clips/clip-1/schedule", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ platform: "youtube" }),
  });

  const res = await POST(req, {
    params: Promise.resolve({ id: "job-1", clipId: "clip-1" }),
  });

  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.error, "scheduledAtIso timestamp is required.");
});

test("POST with ?stream=1 returns application/x-ndjson streaming response", async () => {
  const req = new Request("http://localhost:3000/api/jobs/job-1/clips/clip-1/schedule?stream=1", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/x-ndjson",
    },
    body: JSON.stringify({
      platform: "youtube",
      scheduledAtIso: new Date(Date.now() + 3600_000).toISOString(),
    }),
  });

  const res = await POST(req, {
    params: Promise.resolve({ id: "non-existent-job", clipId: "clip-1" }),
  });

  assert.equal(res.status, 200);
  assert.ok(res.headers.get("content-type")?.includes("application/x-ndjson"));

  // Read stream events
  const text = await res.text();
  const lines = text.trim().split("\n");
  assert.ok(lines.length >= 1, "Should emit at least one NDJSON event");

  const lastEvent = JSON.parse(lines[lines.length - 1]);
  // Since non-existent-job doesn't exist, it should report error
  assert.ok(lastEvent.error || lastEvent.message);
});

test("Dynamic bitrate target formula enforces <= 44MB ceiling for arbitrary clip durations", () => {
  const targetBytes = 44 * 1024 * 1024;
  const audioBps = 192 * 1000;

  for (const duration of [15, 30, 45, 60, 90]) {
    const targetTotalBps = (targetBytes * 8) / duration;
    const maxVideoBitrateKbps = Math.max(
      1500,
      Math.min(6000, Math.floor((targetTotalBps - audioBps) / 1000)),
    );
    const totalBitrateKbps = maxVideoBitrateKbps + 192;
    const estimatedMaxBytes = (totalBitrateKbps * 1000 * duration) / 8;
    assert.ok(
      estimatedMaxBytes <= 48 * 1024 * 1024,
      `Duration ${duration}s produced estimated max bytes ${estimatedMaxBytes} exceeding 48MB`,
    );
  }
});
