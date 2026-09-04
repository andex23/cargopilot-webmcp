import { z } from "zod";

export const openSessionSchema = z.object({
  destination: z.enum(["workspace", "selected_site"]).optional(),
});

export const activeTabContextSchema = z.object({
  source: z.enum(["chrome_extension", "browser_host_attach"]).optional(),
  requestId: z.string().uuid(),
  sourceUrl: z.string().url().max(2_000),
  title: z.string().max(500),
  screenKind: z.enum(["dashboard", "site_list", "settings", "editor", "preview", "unknown"]),
  visibleText: z.string().max(12_000),
  headings: z.array(z.string().max(300)).max(40),
  actions: z.array(z.string().max(300)).max(40),
  links: z.array(z.string().max(300)).max(40),
  screenshotDataUrl: z.string().max(6_000_000).refine((value) => /^data:image\/(?:png|jpeg|webp);base64,/i.test(value), "A PNG, JPEG, or WebP data URL is required."),
  capturedAt: z.string().datetime(),
  viewport: z.object({ width: z.number().int().min(200).max(5000), height: z.number().int().min(200).max(5000) }).strict(),
  siteName: z.string().max(300).optional(),
  pageTitle: z.string().max(300).optional(),
  target: z.object({
    targetId: z.string().uuid().optional(),
    x: z.number().finite().nonnegative().max(5000),
    y: z.number().finite().nonnegative().max(5000),
    normalizedX: z.number().finite().min(0).max(1),
    normalizedY: z.number().finite().min(0).max(1),
    rect: z.object({
      x: z.number().finite().min(-5000).max(5000),
      y: z.number().finite().min(-5000).max(5000),
      width: z.number().finite().nonnegative().max(5000),
      height: z.number().finite().nonnegative().max(5000),
    }).strict(),
    role: z.string().max(80),
    label: z.string().max(300),
  }).strict().optional(),
}).strict();

export const activeTabEditSessionSchema = z.object({
  gatewayOrigin: z.string().url().max(2_000),
  sourceUrl: z.string().url().max(2_000),
  title: z.string().max(500),
}).strict();

const idempotencyKey = z.string().trim().min(8).max(160).optional();
export const activeTabActionSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("replace_text"),
    text: z.string().max(20_000),
    expectedText: z.string().max(20_000).optional(),
    targetId: z.string().uuid().optional(),
    idempotencyKey,
  }).strict(),
  z.object({
    operation: z.literal("set_backdrop"),
    backdrop: z.string().trim().min(1).max(120),
    idempotencyKey,
  }).strict(),
]);

export const activeTabActionResultSchema = z.object({
  verified: z.boolean(),
  summary: z.string().max(1_000),
  route: z.string().url().max(2_000),
  completedAt: z.string().datetime(),
  observedValue: z.string().max(2_000).optional(),
  contextId: z.string().max(160).optional(),
}).strict();

export const selectSiteSchema = z.object({ siteId: z.string().min(1).max(160) });

const pageId = z.string().min(1).max(160);
const pageTitle = z.string().min(1).max(300);

export const applyPageSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("create"),
    title: pageTitle,
    content: z.object({ text: z.string().max(200_000).optional() }).strict().optional(),
  }).strict(),
  z.object({
    operation: z.literal("duplicate"),
    pageId,
    title: pageTitle.optional(),
  }).strict(),
  z.object({
    operation: z.literal("update"),
    pageId,
    content: z.object({ text: z.string().max(200_000) }).strict(),
  }).strict(),
  z.object({
    operation: z.literal("rename"),
    pageId,
    title: pageTitle,
  }).strict(),
]);

export const uploadAssetsSchema = z.object({
  paths: z.array(z.string().min(1).max(2_000)).min(1).max(20),
  kind: z.enum(["image", "video", "file"]).optional(),
});

export const uploadStagedAssetsSchema = z.object({
  assetIds: z.array(z.string().uuid()).min(1).max(20),
}).strict();

export const composeStagedPageSchema = z.object({
  title: pageTitle,
  referencePageId: pageId.optional(),
  text: z.string().max(200_000).optional(),
  assetIds: z.array(z.string().uuid()).max(20).optional(),
}).strict();

export const composePathPageSchema = z.object({
  title: pageTitle,
  referencePageId: pageId.optional(),
  text: z.string().max(200_000).optional(),
  assetPaths: z.array(z.string().min(1).max(2_000)).max(20).optional(),
}).strict();

export const setCodeSchema = z.object({
  scope: z.enum(["site", "page"]),
  pageId: z.string().min(1).max(160).optional(),
  kind: z.enum(["css", "html", "code_view"]),
  code: z.string().max(1_000_000),
  expectedHash: z.string().length(24).optional(),
});

export const previewSchema = z.object({
  pageId: z.string().min(1).max(160).optional(),
  viewports: z.array(z.enum(["desktop", "mobile"])).min(1).max(2).optional(),
});

export const canvasInteractionSchema = z.object({
  pageId: z.string().min(1).max(160),
  viewport: z.enum(["desktop", "mobile"]),
  snapshotId: z.string().min(1).max(300),
  actor: z.enum(["human", "agent"]).optional().default("agent"),
  action: z.enum(["click", "double_click", "drag", "scroll", "type", "key"]),
  x: z.number().finite().nonnegative().optional(),
  y: z.number().finite().nonnegative().optional(),
  toX: z.number().finite().nonnegative().optional(),
  toY: z.number().finite().nonnegative().optional(),
  deltaX: z.number().finite().min(-4000).max(4000).optional(),
  deltaY: z.number().finite().min(-4000).max(4000).optional(),
  text: z.string().max(20_000).optional(),
  key: z.enum(["Enter", "Backspace", "Delete", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "SelectAll"]).optional(),
}).superRefine((input, context) => {
  if (["click", "double_click", "drag", "scroll"].includes(input.action) && (input.x === undefined || input.y === undefined)) {
    context.addIssue({ code: "custom", message: "Pointer actions require x and y coordinates." });
  }
  if (input.action === "drag" && (input.toX === undefined || input.toY === undefined)) {
    context.addIssue({ code: "custom", message: "Drag requires toX and toY coordinates." });
  }
  if (input.action === "scroll" && input.deltaX === undefined && input.deltaY === undefined) {
    context.addIssue({ code: "custom", message: "Scroll requires deltaX or deltaY." });
  }
  if (input.action === "type" && input.text === undefined) {
    context.addIssue({ code: "custom", message: "Type requires text." });
  }
  if (input.action === "key" && input.key === undefined) {
    context.addIssue({ code: "custom", message: "Key requires a supported key." });
  }
});

export const preparePublishSchema = z.object({ siteId: z.string().min(1).max(160) });

export const commitPublishSchema = z.object({
  confirmationId: z.string().uuid(),
  confirm: z.literal(true),
});

const viewport = z.enum(["desktop", "mobile"]);
const taskStatus = z.enum(["queued", "working", "review", "completed", "failed"]);

export const taskFilterSchema = z.object({
  siteId: z.string().min(1).max(160).optional(),
  pageId: z.string().min(1).max(160).optional(),
  status: taskStatus.optional(),
});

export const createTaskSchema = z.object({
  pageId,
  viewport,
  instruction: z.string().trim().min(1).max(10_000),
  checkpointId: z.string().uuid().optional(),
  target: z.object({
    pageId,
    viewport,
    snapshotId: z.string().min(1).max(300),
    x: z.number().finite().nonnegative(),
    y: z.number().finite().nonnegative(),
    label: z.string().trim().min(1).max(120),
  }).strict().optional(),
}).strict();

export const updateTaskSchema = z.object({
  status: taskStatus,
  result: z.string().max(20_000).optional(),
}).strict();

export const checkpointFilterSchema = z.object({
  siteId: z.string().min(1).max(160).optional(),
  pageId: z.string().min(1).max(160).optional(),
});

export const createCheckpointSchema = z.object({
  pageId,
  viewport,
  label: z.string().trim().min(1).max(200).optional(),
}).strict();

export const restoreCheckpointSchema = z.object({ checkpointId: z.string().uuid() }).strict();
