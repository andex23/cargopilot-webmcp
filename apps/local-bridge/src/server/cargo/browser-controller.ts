import { chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { SessionStatus } from "../../shared/types.js";

const CARGO_HOME = "https://cargo.site";

export class BrowserController {
  private context?: BrowserContext;
  private browser?: Browser;
  private external = false;

  constructor(private readonly profileDir: string, private readonly cdpUrl = process.env.CARGO_CHROME_CDP_URL) {}

  async open(destination: "workspace" | "selected_site" = "workspace") {
    if (!this.context) {
      if (this.cdpUrl) {
        this.browser = await chromium.connectOverCDP(this.cdpUrl);
        this.context = this.browser.contexts()[0];
        if (!this.context) throw new Error("The Chrome debugging endpoint did not expose a browser context.");
        this.external = true;
        this.browser.on("disconnected", () => {
          this.browser = undefined;
          this.context = undefined;
          this.external = false;
        });
      } else {
        await mkdir(this.profileDir, { recursive: true, mode: 0o700 });
        await chmod(this.profileDir, 0o700);
        this.context = await chromium.launchPersistentContext(this.profileDir, {
          channel: "chrome",
          headless: false,
          viewport: { width: 1440, height: 1000 },
          acceptDownloads: true,
        });
        this.context.on("close", () => {
          this.context = undefined;
        });
      }
    }

    const page = await this.activePage();
    if (!this.external && (destination === "workspace" || !page.url().startsWith(CARGO_HOME))) {
      await page.goto(CARGO_HOME, { waitUntil: "commit", timeout: 15_000 }).catch((error) => {
        if (!page.url().startsWith(CARGO_HOME)) throw error;
      });
    }
    await page.bringToFront();
    return this.status();
  }

  async activePage(): Promise<Page> {
    if (!this.context) throw new Error("Cargo browser is not connected");
    const pages = this.context.pages();
    const cargoPage = [...pages].reverse().find((page) => page.url().startsWith(CARGO_HOME));
    if (this.external && !cargoPage) throw new Error("The attached Chrome session has no open cargo.site tab.");
    return cargoPage ?? pages.at(-1) ?? this.context.newPage();
  }

  async status(): Promise<SessionStatus> {
    if (!this.context) {
      return {
        connected: false,
        authenticated: false,
        browserVisible: false,
        recovery: "Launch the Cargo session, then sign in directly in the opened browser.",
      };
    }
    const page = await this.activePage();
    const passwordVisible = await page
      .locator('input[type="password"]:visible')
      .count()
      .then((count) => count > 0)
      .catch(() => false);
    const url = page.url();
    const signInRoute = /login|sign-in|signin/i.test(url);
    const workspaceSignal = await page
      .getByText(/your sites|all sites|new site/i)
      .count()
      .then((count) => count > 0)
      .catch(() => false);
    const editorSignal = await page
      .getByText(/publish changes|pages|site settings/i)
      .count()
      .then((count) => count > 0)
      .catch(() => false);
    const cargoCookies = await page.context().cookies(CARGO_HOME).catch(() => []);
    const sessionCookieSignal = cargoCookies.some(({ name }) =>
      /^(?:cv2_\d+:)?(?:access_token|c2_authtoken)$/.test(name),
    );
    const authenticated =
      !passwordVisible && !signInRoute && (workspaceSignal || editorSignal || sessionCookieSignal);
    return {
      connected: true,
      authenticated,
      browserVisible: true,
      connectionMode: this.external ? "existing_chrome_cdp" : "automation_profile",
      url,
      ...(!authenticated
        ? { recovery: "Sign in directly in the visible Cargo browser, then refresh the bridge." }
        : {}),
    };
  }

  async close() {
    if (!this.external) await this.context?.close();
    this.browser = undefined;
    this.context = undefined;
    this.external = false;
  }
}
