import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../server.ts";

async function startTestServer(shuttingDown = false) {
  const app = await createApp({
    enableVite: false,
    isShuttingDown: () => shuttingDown,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unexpected server address");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

test("GET /api/health returns service status and security headers", async () => {
  const srv = await startTestServer();
  try {
    const res = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("x-powered-by"), null);
    assert.ok(res.headers.get("x-request-id"));

    const body = await res.json();
    assert.equal(body.status, "ok");
    assert.equal(typeof body.uptimeSeconds, "number");
  } finally {
    await srv.close();
  }
});

test("GET /api/health/live and /api/health/ready report probe status", async () => {
  const srv = await startTestServer(false);
  try {
    const live = await fetch(`${srv.baseUrl}/api/health/live`);
    assert.equal(live.status, 200);
    assert.deepEqual(await live.json(), { status: "alive" });

    const ready = await fetch(`${srv.baseUrl}/api/health/ready`);
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { status: "ready" });
  } finally {
    await srv.close();
  }
});

test("GET /api/health/ready returns 503 when shutting down", async () => {
  const srv = await startTestServer(true);
  try {
    const ready = await fetch(`${srv.baseUrl}/api/health/ready`);
    assert.equal(ready.status, 503);
    assert.deepEqual(await ready.json(), { status: "shutting_down" });
  } finally {
    await srv.close();
  }
});

test("GET /api/metrics exposes Prometheus metrics", async () => {
  const srv = await startTestServer();
  try {
    await fetch(`${srv.baseUrl}/api/health`);
    const res = await fetch(`${srv.baseUrl}/api/metrics`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/plain/);
    const text = await res.text();
    assert.match(text, /process_uptime_seconds/);
    assert.match(text, /http_requests_total/);
  } finally {
    await srv.close();
  }
});

test("POST /api/create-razorpay-order validates input and handles mock mode", async () => {
  const srv = await startTestServer();
  try {
    const badRes = await fetch(`${srv.baseUrl}/api/create-razorpay-order`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(badRes.status, 400);

    const prevKey = process.env.VITE_RAZORPAY_KEY_ID;
    process.env.VITE_RAZORPAY_KEY_ID = "rzp_test_dummy";
    try {
      const okRes = await fetch(`${srv.baseUrl}/api/create-razorpay-order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: "guest-user" }),
      });
      assert.equal(okRes.status, 200);
      assert.deepEqual(await okRes.json(), { mock: true });
    } finally {
      process.env.VITE_RAZORPAY_KEY_ID = prevKey;
    }
  } finally {
    await srv.close();
  }
});
