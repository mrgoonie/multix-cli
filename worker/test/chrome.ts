/** The machine's own Chrome, driven over its DevTools socket, for behaviour only a browser has. */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "undici";

/** Undefined where there is no Chrome; tests that need it are skipped then. */
export const CHROME = [
  process.env.CHROME_PATH,
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path) => path && existsSync(path));

export interface ChromePage {
  /** The value of an expression in the page; promises are awaited. */
  eval<T>(expression: string): Promise<T>;
  /** A real mouse click in the middle of the element a selector finds. */
  click(selector: string, options?: { shift?: boolean }): Promise<void>;
  close(): Promise<void>;
}

export async function openInChrome(url: string): Promise<ChromePage> {
  const profile = mkdtempSync(join(tmpdir(), "multix-chrome-"));
  const chrome = spawn(
    CHROME as string,
    [
      "--headless=new",
      "--no-sandbox",
      "--no-first-run",
      "--no-proxy-server",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--window-size=1400,900",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const exited = new Promise<void>((resolve) => chrome.once("exit", () => resolve()));
  const stop = async () => {
    chrome.kill();
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    const endpoint = await new Promise<string>((resolve, reject) => {
      let log = "";
      chrome.stderr.on("data", (data) => {
        log += data;
        const found = /DevTools listening on ws:\/\/([^/\s]+)/.exec(log)?.[1];
        if (found) resolve(found);
      });
      chrome.once("error", reject);
      chrome.once("exit", () => reject(new Error(`Chrome did not start: ${log.slice(-500)}`)));
    });
    const opened = await fetch(`http://${endpoint}/json/new?${encodeURIComponent(url)}`, {
      method: "PUT",
    });
    const target = (await opened.json()) as { webSocketDebuggerUrl: string };
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve);
      socket.addEventListener("error", reject);
    });
    let lastId = 0;
    // biome-ignore lint/suspicious/noExplicitAny: each DevTools command answers with its own shape
    const waiting = new Map<number, (answer: any) => void>();
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(String(data));
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    });
    // biome-ignore lint/suspicious/noExplicitAny: see above
    const send = async (method: string, params: object = {}): Promise<any> => {
      const id = ++lastId;
      const answer = new Promise((resolve) => waiting.set(id, resolve));
      socket.send(JSON.stringify({ id, method, params }));
      // biome-ignore lint/suspicious/noExplicitAny: see above
      const { result, error } = (await answer) as any;
      if (error) throw new Error(`${method}: ${error.message}`);
      return result;
    };
    const evaluate = async <T>(expression: string): Promise<T> => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? "failed");
      return result.value as T;
    };
    return {
      eval: evaluate,
      async click(selector, { shift = false } = {}) {
        const at = await evaluate<{ x: number; y: number }>(
          `(() => { const element = document.querySelector(${JSON.stringify(selector)});
            element.scrollIntoView({ block: "center" });
            const box = element.getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`,
        );
        for (const type of ["mousePressed", "mouseReleased"]) {
          await send("Input.dispatchMouseEvent", {
            type,
            ...at,
            button: "left",
            clickCount: 1,
            modifiers: shift ? 8 : 0,
          });
        }
      },
      async close() {
        // Ends its helper processes too, which still write to the profile.
        socket.send(JSON.stringify({ id: ++lastId, method: "Browser.close" }));
        await exited;
        await stop();
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
