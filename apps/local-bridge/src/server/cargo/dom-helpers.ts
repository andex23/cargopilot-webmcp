import { createHash } from "node:crypto";
import type { Locator, Page } from "playwright";
import type { CargoPage, CargoSite, DraftState } from "../../shared/types.js";

export async function firstVisible(locators: Locator[]) {
  for (const locator of locators) {
    const count = await locator.count();
    for (let index = 0; index < count; index += 1) {
      const item = locator.nth(index);
      if (await item.isVisible().catch(() => false)) return item;
    }
  }
  return undefined;
}

function compact(value: string | null | undefined) {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

function idFrom(value: string) {
  return (
    value.match(/[?&](?:site|page|id)=([A-Za-z0-9_-]+)/)?.[1] ??
    value.match(/\/(?:site|edit|page)\/([A-Za-z0-9_-]+)/)?.[1] ??
    value.match(/\b([ADEPS]\d{6,})\b/)?.[1]
  );
}

type StoredPage = { id: string; title: string; type: "page" | "set"; depth: number; url?: string };

const PAGE_TREE_SCRIPT = `(() => {
  const state = window.store && typeof window.store.getState === "function" ? window.store.getState() : null;
  if (!state) return [];
  const pages = state.pages && state.pages.byId ? state.pages.byId : {};
  const sets = state.sets && state.sets.byId ? state.sets.byId : {};
  const byParent = state.structure && state.structure.byParent ? state.structure.byParent : {};
  const values = [];
  const visited = new Set();
  const append = (id, depth) => {
    if (visited.has(id)) return;
    const pageRecord = pages[id];
    const setRecord = sets[id];
    const record = pageRecord || setRecord;
    if (!record || id === "root") return;
    visited.add(id);
    values.push({
      id: String(record.id || id),
      title: String(record.title || record.purl || id),
      type: setRecord ? "set" : "page",
      depth,
      url: record.purl ? new URL(String(record.purl), location.origin + "/").href : undefined,
    });
    if (setRecord) {
      const children = Array.isArray(byParent[id]) ? byParent[id] : [];
      for (const childId of children) append(String(childId), depth + 1);
    }
  };
  const roots = Array.isArray(byParent.root) ? byParent.root : [];
  for (const id of roots) append(String(id), 0);
  for (const id of Object.keys(pages)) append(id, 0);
  for (const id of Object.keys(sets)) append(id, 0);
  return values;
})()`;

function normalizeStoredPages(stored: StoredPage[]): CargoPage[] {
  return stored
    .filter((item) => item.id && compact(item.title))
    .map((item) => ({
      id: item.id,
      title: compact(item.title),
      type: item.type,
      depth: Number.isFinite(item.depth) ? item.depth : 0,
      ...(item.url ? { url: item.url } : {}),
    }));
}

export async function discoverSites(page: Page): Promise<CargoSite[]> {
  await page
    .waitForFunction(
      `(() => {
        if (!window.store || typeof window.store.getState !== "function") return false;
        const folders = window.store.getState().folders;
        if (!Array.isArray(folders) || folders.length === 0) return false;
        const all = folders.find((folder) => folder && folder.slug === "all");
        return Boolean(all && Array.isArray(all.sites) && (!all.total || all.sites.length >= all.total));
      })()`,
      undefined,
      { timeout: 18_000 },
    )
    .catch(() => undefined);

  const stored = await page
    .evaluate<Array<{
      id: string | number;
      directLink?: string | null;
      displayUrl?: string | null;
      siteUrl?: string | null;
      websiteTitle?: string | null;
      role?: string | null;
    }>>(`(() => {
      const state = window.store && typeof window.store.getState === "function" ? window.store.getState() : null;
      const folders = state && Array.isArray(state.folders) ? state.folders : [];
      const values = [];
      for (const folder of folders) {
        if (!folder || !Array.isArray(folder.sites)) continue;
        for (const site of folder.sites) {
          if (!site || site.id == null || site.is_deleted) continue;
          values.push({
            id: site.id,
            directLink: site.direct_link,
            displayUrl: site.display_url,
            siteUrl: site.site_url,
            websiteTitle: site.website_title,
            role: site.role,
          });
        }
      }
      return values;
    })()`)
    .catch(() => []);

  const storedSites = new Map<string, CargoSite>();
  for (const item of stored) {
    const id = String(item.id);
    const name = compact(item.websiteTitle) || compact(item.displayUrl) || compact(item.siteUrl);
    const publicUrl = compact(item.directLink);
    const role = compact(item.role);
    if (!id || !name) continue;
    storedSites.set(id, {
      id,
      name,
      ...(publicUrl ? { url: publicUrl } : {}),
      ...(publicUrl
        ? { editorUrl: `${publicUrl.replace(/\/$/, "")}/edit${role.toLowerCase() === "viewer" ? "/preview" : ""}` }
        : {}),
      ...(role ? { role } : {}),
    });
  }
  if (storedSites.size > 0) return [...storedSites.values()];

  const raw = await page
    .locator('[data-site-id], [data-site][data-id], a[href*="/edit/"], a[href*="?site="], a[href*="/site/"]')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        dataSiteId: element.getAttribute("data-site-id") ?? element.getAttribute("data-id"),
        href: element instanceof HTMLAnchorElement ? element.href : element.getAttribute("href"),
        text: element.getAttribute("aria-label") ?? element.getAttribute("title") ?? element.textContent,
      })),
    )
    .catch(() => [] as Array<{ dataSiteId: string | null; href: string | null; text: string | null }>);

  const sites = new Map<string, CargoSite>();
  for (const item of raw) {
    const id = compact(item.dataSiteId) || idFrom(item.href ?? "");
    const name = compact(item.text);
    if (!id || !name || name.length > 140) continue;
    sites.set(id, {
      id,
      name,
      ...(item.href ? { editorUrl: item.href } : {}),
    });
  }
  return [...sites.values()];
}

export async function discoverPages(page: Page): Promise<CargoPage[]> {
  await page.locator("#client-frame").waitFor({ state: "attached", timeout: 12_000 }).catch(() => undefined);
  const clientFrame = page.frames().find((frame) => frame.url().includes("client-side-rendering.html"));
  let clientStored: StoredPage[] = [];
  if (clientFrame) {
    await clientFrame
      .waitForFunction(
        `Boolean(window.store && typeof window.store.getState === "function" && window.store.getState().pages?.byId)`,
        undefined,
        { timeout: 15_000 },
      )
      .catch(() => undefined);

    clientStored = await clientFrame.evaluate<StoredPage[]>(PAGE_TREE_SCRIPT).catch(() => []);
  }

  await page
    .waitForFunction(
      `Boolean(window.store && typeof window.store.getState === "function" && window.store.getState().pages?.byId)`,
      undefined,
      { timeout: 5_000 },
    )
    .catch(() => undefined);
  const mainStored = await page.evaluate<StoredPage[]>(PAGE_TREE_SCRIPT).catch(() => []);
  const stored = mainStored.length >= clientStored.length ? mainStored : clientStored;
  if (stored.length > 0) return normalizeStoredPages(stored);

  const raw = await page
    .locator('[data-page-id], [data-type="page"][data-id], [data-type="set"][data-id], a[href*="?page="], a[href*="/page/"]')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        dataId: element.getAttribute("data-page-id") ?? element.getAttribute("data-id"),
        href: element instanceof HTMLAnchorElement ? element.href : element.getAttribute("href"),
        text: element.getAttribute("aria-label") ?? element.getAttribute("title") ?? element.textContent,
        type: element.getAttribute("data-type"),
        depth: Number(element.getAttribute("aria-level") ?? element.getAttribute("data-depth") ?? 0),
      })),
    )
    .catch(() => [] as Array<Record<string, string | number | null>>);

  const pages = new Map<string, CargoPage>();
  for (const item of raw) {
    const href = typeof item.href === "string" ? item.href : "";
    const id = compact(typeof item.dataId === "string" ? item.dataId : "") || idFrom(href);
    const title = compact(typeof item.text === "string" ? item.text : "");
    if (!id || !title || title.length > 140) continue;
    pages.set(id, {
      id,
      title,
      type: item.type === "set" ? "set" : "page",
      depth: typeof item.depth === "number" && Number.isFinite(item.depth) ? item.depth : 0,
      ...(href ? { url: href } : {}),
    });
  }
  return [...pages.values()];
}

export async function draftState(page: Page): Promise<DraftState> {
  const text = await page.locator("body").innerText().catch(() => "");
  if (/publish changes|unpublished changes|discard changes/i.test(text)) return "draft";
  if (/published|live/i.test(text)) return "clean";
  return "unknown";
}

export async function pageStateVersion(page: Page) {
  const mainSnapshot = await page.evaluate<{ url: string; title: string; text: string; editorState: string }>(`(() => {
    const state = window.store && typeof window.store.getState === "function" ? window.store.getState() : null;
    const editorState = state ? JSON.stringify({
      structure: state.structure,
      pages: state.pages,
      sets: state.sets,
      css: state.css,
      siteDesign: state.siteDesign,
      site: state.site ? {
        id: state.site.id,
        website_title: state.site.website_title,
        homepage_id: state.site.homepage_id,
        homepage_purl: state.site.homepage_purl,
        custom_html: state.site.custom_html,
        meta_tags: state.site.meta_tags,
        tags: state.site.tags,
      } : null,
    }) : "";
    return {
      url: location.href,
      title: document.title,
      text: document.body.innerText.slice(0, 80000),
      editorState,
    };
  })()`);
  const clientFrame = page.frames().find((frame) => frame.url().includes("client-side-rendering.html"));
  const clientSnapshot = clientFrame
    ? await clientFrame
        .evaluate<string>(`(() => {
          const state = window.store && typeof window.store.getState === "function" ? window.store.getState() : null;
          if (!state) return "";
          return JSON.stringify({
            structure: state.structure,
            pages: state.pages,
            sets: state.sets,
            css: state.css,
            siteDesign: state.siteDesign,
            visibleText: document.body.innerText.slice(0, 80000),
            editableHtml: Array.from(document.querySelectorAll('[contenteditable="true"]'))
              .map((element) => element.innerHTML)
              .join('\n')
              .slice(0, 200000),
            site: state.site ? {
              id: state.site.id,
              website_title: state.site.website_title,
              homepage_id: state.site.homepage_id,
              homepage_purl: state.site.homepage_purl,
              custom_html: state.site.custom_html,
              meta_tags: state.site.meta_tags,
              tags: state.site.tags,
            } : null,
          });
        })()`)
        .catch(() => "")
    : "";
  return createHash("sha256")
    .update(JSON.stringify(mainSnapshot))
    .update(clientSnapshot)
    .digest("hex")
    .slice(0, 24);
}
