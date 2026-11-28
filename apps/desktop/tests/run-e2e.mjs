import { spawn } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const PORT = 4179;
const CDP_PORT = 9229;
const CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json().catch(() => null);
    } catch {}
    await sleep(200);
  }
  throw new Error(`Timeout waiting for ${url}`);
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    this.ws?.close();
  }
}

async function runPageTest(cdp, url, resultId, doneMarker, screenshotPath) {
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.navigate", { url });

  const start = Date.now();
  let lastText = "";
  while (Date.now() - start < 25000) {
    const evalRes = await cdp.send("Runtime.evaluate", {
      expression: `document.getElementById(${JSON.stringify(resultId)})?.textContent ?? ""`,
      returnByValue: true,
    });
    lastText = evalRes?.result?.value ?? "";
    if (lastText.includes("FAIL:") || lastText.includes(doneMarker)) {
      break;
    }
    await sleep(250);
  }

  if (screenshotPath) {
    const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
    if (shot?.data) {
      fs.writeFileSync(screenshotPath, Buffer.from(shot.data, "base64"));
    }
  }

  console.log(`\n=== ${url} ===\n${lastText}`);
  if (!lastText.includes(doneMarker) || lastText.includes("FAIL:")) {
    throw new Error(`E2E test failed on ${url}:\n${lastText}`);
  }
}

async function main() {
  const vite = spawn("pnpm", ["--filter", "@fastmarkdown/desktop", "exec", "vite", "--port", String(PORT), "--strictPort"], {
    stdio: "ignore",
  });

  const userDataDir = fs.mkdtempSync("/tmp/fastmarkdown-chrome-");
  const chrome = spawn(
    CHROME_BIN,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1440,1080",
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  try {
    await waitForHttp(`http://127.0.0.1:${PORT}/tests/e2e-workspace.html`);
    const targets = await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const pageTarget = targets.find((t) => t.type === "page");
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("Could not find Chrome page target");
    }

    const cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    await runPageTest(
      cdp,
      `http://127.0.0.1:${PORT}/tests/viewer-regression.html`,
      "result",
      "PASS: source toggle survives parent render"
    );

    await runPageTest(
      cdp,
      `http://127.0.0.1:${PORT}/tests/transfer-regression.html`,
      "result",
      "ALL TRANSFER TESTS PASSED"
    );

    await runPageTest(
      cdp,
      `http://127.0.0.1:${PORT}/tests/e2e-workspace.html?workspaceWindow=main-2&chooseFolder=1`,
      "e2e-result",
      "ALL E2E TESTS PASSED"
    );

    const screenshotOut = fileURLToPath(new URL("./e2e-workspace-verified.png", import.meta.url));
    await runPageTest(
      cdp,
      `http://127.0.0.1:${PORT}/tests/e2e-workspace.html`,
      "e2e-result",
      "ALL E2E TESTS PASSED",
      screenshotOut
    );

    cdp.close();
  } finally {
    chrome.kill("SIGTERM");
    vite.kill("SIGTERM");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
