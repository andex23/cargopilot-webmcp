import type { NextFunction, Request, Response } from "express";
import express from "express";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ZodError } from "zod";
import type { BridgeService } from "./bridge-service.js";
import { ArtifactStore } from "./artifact-store.js";
import { AssetStagingStore } from "./asset-staging-store.js";
import { BridgeError, publicError } from "./errors.js";
import {
  applyPageSchema,
  canvasInteractionSchema,
  commitPublishSchema,
  openSessionSchema,
  preparePublishSchema,
  previewSchema,
  selectSiteSchema,
  taskFilterSchema,
  createTaskSchema,
  updateTaskSchema,
  checkpointFilterSchema,
  createCheckpointSchema,
  composePathPageSchema,
  composeStagedPageSchema,
  restoreCheckpointSchema,
  uploadAssetsSchema,
  uploadStagedAssetsSchema,
} from "./schemas.js";

function signalFor(request: Request) {
  const controller = new AbortController();
  request.on("aborted", () => controller.abort());
  return controller.signal;
}

function actorFor(request: Request): "human" | "agent" {
  return request.get("x-cargo-actor") === "human" ? "human" : "agent";
}

export function createApp(service: BridgeService, artifacts: ArtifactStore, staging: AssetStagingStore, production = false) {
  const app = express();
  const configuredPort = Number(process.env.PORT ?? 3210);
  const allowedBrowserOrigins = new Set([
    `http://127.0.0.1:${configuredPort}`,
    "http://127.0.0.1:3211",
    "http://127.0.0.1:5173",
    `http://localhost:${configuredPort}`,
    "http://localhost:3211",
    "http://localhost:5173",
    "https://cargopilot-webmcp.vercel.app",
    "https://cargopilot.vercel.app",
    ...(process.env.CARGO_BRIDGE_ALLOWED_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean),
  ]);
  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));
  app.use((request, response, next) => {
    const origin = request.get("origin");
    if (origin && allowedBrowserOrigins.has(origin)) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Cargo-Actor, X-Cargo-Human-Approval");
      if (request.get("access-control-request-private-network") === "true") {
        response.setHeader("Access-Control-Allow-Private-Network", "true");
      }
    }
    if (request.method === "OPTIONS") {
      response.sendStatus(origin && allowedBrowserOrigins.has(origin) ? 204 : 403);
      return;
    }
    next();
  });
  app.use((request, _response, next) => {
    const origin = request.get("origin");
    if (request.method !== "GET" && request.method !== "HEAD" && origin && !allowedBrowserOrigins.has(origin)) {
      next(new BridgeError(
        "CONFIRMATION_REQUIRED",
        "The local Cargo bridge rejected a request from another browser origin.",
        "Use the companion interface or configured local MCP server.",
        403,
      ));
      return;
    }
    next();
  });
  app.use((_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
    next();
  });

  app.get("/api/health", (_request, response) => {
    response.json({ ok: true, name: "cargo-agent-bridge", version: "0.1.0" });
  });

  app.get("/api/assets/staged", async (_request, response, next) => {
    try {
      const data = await staging.list();
      response.json({ ok: true, summary: `${data.length} image${data.length === 1 ? "" : "s"} ready for Cargo.`, data });
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/assets/stage",
    express.raw({ type: ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"], limit: "15mb" }),
    async (request, response, next) => {
      try {
        if (!Buffer.isBuffer(request.body)) {
          throw new BridgeError("INVALID_INPUT", "The request did not contain a supported image.", "Choose a PNG, JPEG, WebP, GIF, or AVIF image.", 415);
        }
        const requestedName = typeof request.query.name === "string" ? request.query.name : "asset";
        const data = await staging.stage(request.body, requestedName, request.get("content-type") ?? "application/octet-stream");
        response.status(201).json({ ok: true, summary: `Staged ${data.name} for Cargo.`, data });
      } catch (error) {
        next(error);
      }
    },
  );

  app.get("/staged-assets/:id", async (request, response, next) => {
    try {
      const filePath = await staging.resolveFile(request.params.id);
      if (!filePath) throw new BridgeError("INVALID_INPUT", "The staged image was not found.", "Refresh the asset tray.", 404);
      response.sendFile(filePath);
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/assets/upload", async (request, response, next) => {
    try {
      const input = uploadStagedAssetsSchema.parse(request.body);
      const paths = await staging.resolveIds(input.assetIds);
      response.json(await service.uploadAssets({ paths, kind: "image" }, signalFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/assets/upload-paths", async (request, response, next) => {
    try {
      response.json(await service.uploadAssets(uploadAssetsSchema.parse(request.body), signalFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/pages/compose", async (request, response, next) => {
    try {
      const input = composeStagedPageSchema.parse(request.body);
      const assetPaths = input.assetIds?.length ? await staging.resolveIds(input.assetIds) : undefined;
      response.json(await service.composePage({
        title: input.title,
        ...(input.referencePageId ? { referencePageId: input.referencePageId } : {}),
        ...(input.text !== undefined ? { text: input.text } : {}),
        ...(assetPaths ? { assetPaths } : {}),
      }, signalFor(request), actorFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/pages/compose-paths", async (request, response, next) => {
    try {
      response.json(await service.composePage(composePathPageSchema.parse(request.body), signalFor(request), actorFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/workspace", async (request, response, next) => {
    try {
      response.json(await service.getWorkspace(false, signalFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/workspace/refresh", async (request, response, next) => {
    try {
      response.json(await service.getWorkspace(true, signalFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/session/open", async (request, response, next) => {
    try {
      const input = openSessionSchema.parse(request.body ?? {});
      response.json(await service.openSession(input.destination, actorFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/sites/select", async (request, response, next) => {
    try {
      const input = selectSiteSchema.parse(request.body);
      response.json(await service.selectSite(input.siteId, signalFor(request), actorFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/pages/:pageId", async (request, response, next) => {
    try {
      response.json(await service.getPage(request.params.pageId, signalFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/pages/apply", async (request, response, next) => {
    try {
      response.json(await service.applyPage(applyPageSchema.parse(request.body), signalFor(request), actorFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/preview", async (request, response, next) => {
    try {
      const actor = request.get("x-cargo-remote-sync") === "1" ? "system" : actorFor(request);
      response.json(await service.preview(previewSchema.parse(request.body ?? {}), signalFor(request), actor));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/canvas/interact", async (request, response, next) => {
    try {
      response.json(await service.interactCanvas(canvasInteractionSchema.parse(request.body), signalFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/publish/prepare", async (request, response, next) => {
    try {
      const input = preparePublishSchema.parse(request.body);
      response.json(await service.preparePublish(input.siteId, signalFor(request), actorFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/publish/commit", async (request, response, next) => {
    try {
      const origin = request.get("origin");
      const sameOriginBrowser = Boolean(
        origin &&
        allowedBrowserOrigins.has(origin) &&
        request.get("sec-fetch-site") === "same-origin" &&
        request.get("sec-fetch-mode") === "cors",
      );
      if (!sameOriginBrowser || request.get("x-cargo-human-approval") !== "confirmed-in-companion") {
        throw new BridgeError(
          "CONFIRMATION_REQUIRED",
          "Publication must be approved from the companion review interface.",
          "Open the Publish panel, review the target and previews, then use its Publish button.",
          403,
        );
      }
      const input = commitPublishSchema.parse(request.body);
      response.json(await service.publish(input.confirmationId, input.confirm, signalFor(request), actorFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/activity", (request, response) => {
    const limit = Number(request.query.limit ?? 20);
    response.json({ ok: true, summary: "Recent local Cargo bridge activity.", data: service.recentActivity(limit) });
  });

  app.get("/api/tasks", async (request, response, next) => {
    try {
      response.json(await service.listTasks(taskFilterSchema.parse(request.query)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/tasks", async (request, response, next) => {
    try {
      response.json(await service.createTask(createTaskSchema.parse(request.body), signalFor(request), actorFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/tasks/:taskId/status", async (request, response, next) => {
    try {
      const input = updateTaskSchema.parse(request.body);
      response.json(await service.updateTask(request.params.taskId, input.status, input.result, actorFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/checkpoints", async (request, response, next) => {
    try {
      response.json(await service.listCheckpoints(checkpointFilterSchema.parse(request.query)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/checkpoints", async (request, response, next) => {
    try {
      response.json(await service.createCheckpoint(createCheckpointSchema.parse(request.body), signalFor(request), actorFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/checkpoints/:checkpointId/restore", async (request, response, next) => {
    try {
      const input = restoreCheckpointSchema.parse({ checkpointId: request.params.checkpointId });
      response.json(await service.restoreCheckpoint(input.checkpointId, signalFor(request), actorFor(request)));
    } catch (error) {
      next(error);
    }
  });

  app.get("/artifacts/:id", async (request, response, next) => {
    try {
      const filePath = artifacts.resolve(request.params.id);
      if (!filePath) throw new BridgeError("INVALID_INPUT", "The requested artifact ID is invalid.", "Refresh previews to obtain a current artifact URL.", 404);
      const file = await readFile(filePath);
      response.type(path.extname(filePath)).send(file);
    } catch (error) {
      next(error);
    }
  });

  if (production) {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    const clientDir = path.resolve(moduleDir, "../../client");
    app.use(express.static(clientDir));
    app.get("/{*path}", (_request, response) => response.sendFile(path.join(clientDir, "index.html")));
  }

  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    const normalized =
      error instanceof ZodError
        ? new BridgeError("INVALID_INPUT", "The tool input did not match its schema.", error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "))
        : error;
    const { status, body } = publicError(normalized);
    if (!(normalized instanceof BridgeError) && process.env.NODE_ENV !== "test") console.error(normalized);
    response.status(status).json(body);
  });

  return app;
}
