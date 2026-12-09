import express, { type Express, type NextFunction, type Request, type Response } from "express";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";
import crypto from "crypto";
import admin from "firebase-admin";
import dotenv from "dotenv";
import Razorpay from "razorpay";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Initialize Firebase Admin
let db: any = null;
if (process.env.VITE_USE_MOCK_FIREBASE !== "true") {
  try {
    if (!admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.applicationDefault(),
      });
    }
    db = admin.firestore();
    console.log(JSON.stringify({ level: "info", event: "firebase_admin_init", status: "ok" }));
  } catch (error: any) {
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "firebase_admin_init",
        status: "skipped",
        message: error?.message || String(error),
      })
    );
  }
} else {
  console.log(JSON.stringify({ level: "info", event: "firebase_admin_init", status: "mock_mode" }));
}

export interface CreateAppOptions {
  enableVite?: boolean;
  isShuttingDown?: () => boolean;
}

interface MetricsState {
  startedAt: number;
  requestsByRoute: Map<string, number>;
  durationSumMs: number;
  durationCount: number;
}

export async function createApp(options: CreateAppOptions = {}): Promise<Express> {
  const app = express();
  const isProd = process.env.NODE_ENV === "production";
  const enableVite = options.enableVite ?? !isProd;
  const checkShuttingDown = options.isShuttingDown ?? (() => false);

  const metrics: MetricsState = {
    startedAt: Date.now(),
    requestsByRoute: new Map<string, number>(),
    durationSumMs: 0,
    durationCount: 0,
  };

  // Security & transport hardening
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = (req.headers["x-request-id"] as string) || crypto.randomUUID();
    res.setHeader("X-Request-Id", requestId);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("X-XSS-Protection", "0");
    if (isProd && req.secure) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }

    const start = process.hrtime.bigint();
    res.on("finish", () => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      const routeKey = `${req.method} ${req.path} ${res.statusCode}`;
      metrics.requestsByRoute.set(routeKey, (metrics.requestsByRoute.get(routeKey) || 0) + 1);
      metrics.durationSumMs += durationMs;
      metrics.durationCount += 1;

      if (req.path.startsWith("/api/") || res.statusCode >= 400) {
        console.log(
          JSON.stringify({
            timestamp: new Date().toISOString(),
            level: res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info",
            requestId,
            method: req.method,
            path: req.path,
            statusCode: res.statusCode,
            durationMs: Number(durationMs.toFixed(2)),
          })
        );
      }
    });

    next();
  });

  // Lightweight sliding-window rate limiter for /api/* (excluding health/metrics probes)
  const rateWindowMs = 60_000;
  const rateLimitMax = Number(process.env.RATE_LIMIT_MAX) || 120;
  const ipBuckets = new Map<string, { count: number; resetAt: number }>();

  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith("/health") || req.path === "/metrics") {
      return next();
    }
    const now = Date.now();
    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    const bucket = ipBuckets.get(clientIp);
    if (!bucket || now > bucket.resetAt) {
      ipBuckets.set(clientIp, { count: 1, resetAt: now + rateWindowMs });
      return next();
    }
    bucket.count += 1;
    if (bucket.count > rateLimitMax) {
      res.setHeader("Retry-After", Math.ceil((bucket.resetAt - now) / 1000));
      return res.status(429).json({ error: "Too many requests. Please slow down." });
    }
    next();
  });

  app.use(express.json({ limit: "1mb" }));

  // Observability & Health endpoints
  app.get("/api/health", (req: Request, res: Response) => {
    res.json({
      status: "ok",
      message: "Backend is running",
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || "development",
      firebaseAdminConnected: Boolean(db),
    });
  });

  app.get("/api/health/live", (req: Request, res: Response) => {
    res.status(200).json({ status: "alive" });
  });

  app.get("/api/health/ready", (req: Request, res: Response) => {
    if (checkShuttingDown()) {
      return res.status(503).json({ status: "shutting_down" });
    }
    if (isProd) {
      const distIndex = path.join(process.cwd(), "dist", "index.html");
      if (!fs.existsSync(distIndex)) {
        return res.status(503).json({ status: "not_ready", reason: "dist/index.html missing" });
      }
    }
    res.status(200).json({ status: "ready" });
  });

  app.get("/api/metrics", (req: Request, res: Response) => {
    const mem = process.memoryUsage();
    const lines: string[] = [
      "# HELP process_uptime_seconds Process uptime in seconds",
      "# TYPE process_uptime_seconds gauge",
      `process_uptime_seconds ${process.uptime().toFixed(2)}`,
      "# HELP process_resident_memory_bytes Resident memory size in bytes",
      "# TYPE process_resident_memory_bytes gauge",
      `process_resident_memory_bytes ${mem.rss}`,
      "# HELP nodejs_heap_used_bytes Node.js heap used in bytes",
      "# TYPE nodejs_heap_used_bytes gauge",
      `nodejs_heap_used_bytes ${mem.heapUsed}`,
      "# HELP http_request_duration_ms_sum Total HTTP request duration in milliseconds",
      "# TYPE http_request_duration_ms_sum counter",
      `http_request_duration_ms_sum ${metrics.durationSumMs.toFixed(2)}`,
      "# HELP http_request_duration_ms_count Total number of HTTP requests measured",
      "# TYPE http_request_duration_ms_count counter",
      `http_request_duration_ms_count ${metrics.durationCount}`,
      "# HELP http_requests_total Total HTTP requests by method, path, and status",
      "# TYPE http_requests_total counter",
    ];

    for (const [key, count] of metrics.requestsByRoute.entries()) {
      const [method, routePath, status] = key.split(" ");
      lines.push(
        `http_requests_total{method="${method}",path="${routePath}",status="${status}"} ${count}`
      );
    }

    res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    res.send(lines.join("\n") + "\n");
  });

  app.get("/test", (req: Request, res: Response) => {
    res.send("Server is reachable");
  });

  app.post("/api/create-razorpay-order", async (req: Request, res: Response) => {
    try {
      const { userId } = req.body || {};
      if (!userId || typeof userId !== "string") {
        return res.status(400).json({ error: "userId is required" });
      }

      if (!process.env.VITE_RAZORPAY_KEY_ID || process.env.VITE_RAZORPAY_KEY_ID === "rzp_test_dummy") {
        return res.json({ mock: true });
      }

      const razorpay = new Razorpay({
        key_id: process.env.VITE_RAZORPAY_KEY_ID,
        key_secret: process.env.RAZORPAY_KEY_SECRET,
      });

      const options = {
        amount: 200,
        currency: "USD",
        receipt: `receipt_${userId}_${Date.now()}`,
      };

      const order = await razorpay.orders.create(options);

      res.json({
        id: order.id,
        amount: order.amount,
        currency: order.currency,
      });
    } catch (error: any) {
      console.error(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: "error",
          event: "razorpay_order_error",
          message: error?.message || String(error),
        })
      );
      res.status(500).json({ error: error.message || "Failed to create razorpay order" });
    }
  });

  // Vite middleware for development; static dist serving in production
  if (enableVite) {
    console.log("Starting Vite in middleware mode...");
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
    console.log("Vite middleware attached.");

    app.use("*", async (req: Request, res: Response, next: NextFunction) => {
      const url = req.originalUrl;
      try {
        let template = fs.readFileSync(path.resolve(__dirname, "index.html"), "utf-8");
        template = await vite.transformIndexHtml(url, template);
        res.status(200).set({ "Content-Type": "text/html" }).end(template);
      } catch (e) {
        vite.ssrFixStacktrace(e as Error);
        next(e);
      }
    });
  } else if (isProd) {
    const distPath = path.join(process.cwd(), "dist");
    app.use(
      express.static(distPath, {
        maxAge: "1y",
        immutable: true,
        index: false,
      })
    );
    app.get("*", (req: Request, res: Response) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  return app;
}

async function startServer() {
  let shuttingDown = false;
  try {
    const PORT = Number(process.env.PORT) || 3000;
    console.log("Initializing server...");
    const app = await createApp({ isShuttingDown: () => shuttingDown });

    const server = app.listen(PORT, "0.0.0.0", () => {
      console.log(`> Server is listening on http://0.0.0.0:${PORT}`);
    });

    const shutdown = (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(JSON.stringify({ level: "info", event: "shutdown_initiated", signal }));
      server.close((err) => {
        if (err) {
          console.error(JSON.stringify({ level: "error", event: "shutdown_error", message: err.message }));
          process.exit(1);
        }
        console.log(JSON.stringify({ level: "info", event: "shutdown_complete" }));
        process.exit(0);
      });
      setTimeout(() => {
        console.error(JSON.stringify({ level: "error", event: "shutdown_forced_timeout" }));
        process.exit(1);
      }, 10_000).unref();
    };

    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
  } catch (error) {
    console.error("Failed to start server:", error);
    process.exit(1);
  }
}

const entryArg = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryArg === __filename) {
  startServer();
}
