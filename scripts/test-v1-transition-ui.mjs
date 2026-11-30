#!/usr/bin/env node
/**
 * V1 transition inspector acceptance in real Chrome with the real Host/worker.
 *
 * Mounts the actual TimelinePanel from client.js against a temporary project
 * with two solid-colour clips, uses the clip properties panel to set the
 * transition, then proves the choice reached the Host and the renderer:
 *
 *   - the select exists only for a media/image neighbour and starts at "none";
 *   - choosing 0.5 s writes clip.transition with durationFrames 15;
 *   - a rendered frame inside the fade is a red/blue blend, not either clip;
 *   - choosing "none" removes outTransition again.
 *
 * Temporary data only. Usage: node scripts/test-v1-transition-ui.mjs [outDir]
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { VideoBridge } from "../host/bridge.js";
import { createMediaRoute } from "../host/media-routes.js";
import { createRequestRoute } from "../host/routes.js";
import { WorkerClient } from "../packages/video-engine-client/src/index.mjs";
import { decodePng } from "../packages/video-engine-worker/test/png-decode.mjs";

const require = createRequire(resolve("packages/video-engine-worker/package.json"));
const puppeteer = require("puppeteer-core");

const root = await mkdtemp(join(tmpdir(), "v2-transition-ui-"));
const out = resolve(process.argv[2] || "/tmp/v2-transition-ui");
await mkdir(out, { recursive: true });
let bridge, browser, server;
const fetchRoutes = new Map();
const publicRoutes = new Map();
const errors = [];
let checks = 0;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

try {
  const config = {
    workerNode: process.execPath,
    workerEntry: resolve("packages/video-engine-worker/src/worker.mjs"),
    workerCwd: root,
    registryPath: join(root, "old-registry.json"),
    artifactRoot: join(root, "old-output"),
    allowedProjects: ["demo"],
    dataRoot: join(root, "data"),
    legacyDataRoots: [],
    requestTimeoutMs: 120000,
  };
  bridge = new VideoBridge({
    ctx: {
      connection: {
        fetch: {
          register: (route) => {
            fetchRoutes.set(route.path, route);
            return () => fetchRoutes.delete(route.path);
          },
        },
      },
      webServer: {
        register: (route) => {
          publicRoutes.set(route.path, route);
          return () => publicRoutes.delete(route.path);
        },
      },
      logger: { warn() {} },
      subprocess: { resolveExecutable: async (command) => command },
    },
    rawConfig: config,
    engineLoader: async () => ({
      WorkerClient,
      workerEntry: config.workerEntry,
      clientVersion: "0.9.0",
      workerVersion: "0.9.0",
    }),
  });
  bridge.snapshots.webServer = {
    register: (route) => {
      publicRoutes.set(route.path, route);
      return () => publicRoutes.delete(route.path);
    },
  };
  const created = await bridge.invoke(
    "project.create",
    { templateId: "product-launch-v1", title: "Transition UI acceptance" },
    { source: "http" },
  );
  const projectId = created.projectId;

  const importSolid = async (color) => {
    const file = join(root, color + ".mp4");
    execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi",
      "-i", `color=c=${color}:s=320x180:r=30:d=2`,
      "-c:v", "libx264", file,
    ]);
    const response = await bridge.uploadAsset(
      new Request("http://local/api/dsh-video/asset-upload?projectId=" + projectId, {
        method: "POST",
        headers: {
          "content-type": "video/mp4",
          "x-dsh-project-id": projectId,
          "x-dsh-file-name": color + ".mp4",
        },
        body: await readFile(file),
      }),
    );
    const uploaded = await response.json();
    assert.equal(response.status, 200, JSON.stringify(uploaded));
    const imported = await bridge.invoke(
      "asset.importMedia",
      {
        projectId,
        operationId: "import-" + color,
        receiptId: uploaded.receiptId ?? uploaded.result?.receiptId,
      },
      { source: "http" },
    );
    return imported.asset;
  };
  const red = await importSolid("red");
  const blue = await importSolid("blue");

  let inspected = await bridge.invoke("timeline.inspect", { projectId }, { source: "http" });
  await bridge.invoke(
    "timeline.apply",
    {
      projectId,
      expectedRevision: inspected.revision,
      operationId: "insert-two-clips",
      ops: [
        { op: "clip.delete", clipId: inspected.tracks[0].clips[0].clipId },
        { op: "clip.insert", assetId: red.assetId, trackId: "tr_v1", startFrame: 0, durationFrames: 60, mode: "reject" },
        { op: "clip.insert", assetId: blue.assetId, trackId: "tr_v1", startFrame: 60, durationFrames: 60, mode: "reject" },
        { op: "timeline.settings", durationFrames: 120 },
      ],
    },
    { source: "http" },
  );
  inspected = await bridge.invoke("timeline.inspect", { projectId }, { source: "http" });
  const clipIds = inspected.tracks[0].clips.map((clip) => clip.clipId);
  assert.equal(clipIds.length, 2, "the fixture needs two adjacent clips");

  const source = await readFile("client.js", "utf8");
  const body = source.slice(
    source.indexOf("    //#region constants"),
    source.indexOf("    //#region plugin"),
  );
  const css = source.match(/const CSS = `([\s\S]*?)`;/)[1];
  const lite = (await readFile("scripts/lib/react-dom-lite.mjs", "utf8")).replace(
    "export { React, createElement, createRoot, createPortal, flushSync, pendingWork };",
    "window.ReactLite={React,createElement,createRoot};",
  );
  const pageScript = `const Module=(function(require){${body}\nreturn {TimelinePanel,ZH};})(()=>ReactLite.React); const h=ReactLite.createElement;function App(){const [time,setTime]=ReactLite.React.useState(0);window.seek=setTime;return h(Module.TimelinePanel,{projectId:${JSON.stringify(projectId)},t:k=>Module.ZH[k]||k,time,onSeek:setTime,onReload:async()=>{}});}const root=ReactLite.createRoot(document.getElementById('mount'));root.render(h(App));`;

  const routes = [createRequestRoute(bridge), createMediaRoute(bridge), createMediaRoute(bridge, true)];
  server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname === "/") {
        res.setHeader("content-type", "text/html");
        res.end(
          '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>body{margin:0;background:#19191b;color:#eee;font:14px -apple-system,sans-serif}#mount{position:relative;width:800px;min-height:500px}' +
            css +
            '</style><div class="dv-root" id="mount"></div><script src="/lite.js"></script><script src="/page.js"></script></html>',
        );
        return;
      }
      if (url.pathname === "/lite.js" || url.pathname === "/page.js") {
        res.setHeader("content-type", "text/javascript");
        res.end(url.pathname === "/lite.js" ? lite : pageScript);
        return;
      }
      if (url.pathname === "/favicon.ico") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (publicRoutes.has(url.pathname)) {
        await publicRoutes.get(url.pathname).handler(req, res);
        return;
      }
      const route = fetchRoutes.get(url.pathname) || routes.find((item) => item.path === url.pathname);
      if (!route) {
        res.writeHead(404);
        res.end();
        return;
      }
      const request = new Request("http://127.0.0.1" + req.url, {
        method: req.method,
        headers: req.headers,
        ...(["GET", "HEAD"].includes(req.method) ? {} : { body: Readable.toWeb(req), duplex: "half" }),
      });
      const response = await route.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) {
        const stream = Readable.fromWeb(response.body);
        res.on("close", () => stream.destroy());
        stream.on("error", (error) => {
          if (!["ABORT_ERR", "ERR_STREAM_PREMATURE_CLOSE"].includes(error.code)) errors.push(error.message);
          res.destroy();
        });
        stream.pipe(res);
      } else res.end();
    } catch (error) {
      res.writeHead(500);
      res.end("test server error");
      errors.push(error.message);
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  browser = await puppeteer.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: ["--no-sandbox"],
  });
  const page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewport({ width: 900, height: 760 });
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.waitForSelector(".dv-timeline-clip");
  assert.equal(await page.$$eval(".dv-timeline-clip", (nodes) => nodes.length), 2);
  checks++;

  await page.click(`[data-clip-id="${clipIds[0]}"]`);
  await page.click(".dv-clip-settings summary");
  await page.waitForSelector('select[data-transition="out"]');
  const labels = await page.$$eval('select[data-transition="out"] option', (options) =>
    options.map((option) => option.textContent),
  );
  console.log("transition options:", JSON.stringify(labels));
  assert.ok(labels.length >= 4, JSON.stringify(labels));
  assert.equal(await page.$eval('select[data-transition="out"]', (select) => select.value), "0");
  checks++;

  await page.select('select[data-transition="out"]', "0.5");
  await page.waitForFunction(
    () => document.querySelector(".dv-timeline").getAttribute("aria-busy") === "false",
  );
  let clip;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    inspected = await bridge.invoke("timeline.inspect", { projectId }, { source: "http" });
    clip = inspected.tracks[0].clips.find((item) => item.clipId === clipIds[0]);
    if (clip?.outTransition?.durationFrames === 15) break;
    await sleep(100);
  }
  assert.equal(clip?.outTransition?.durationFrames, 15, JSON.stringify(clip));
  assert.equal(await page.$eval('select[data-transition="out"]', (select) => select.value), "0.5");
  checks++;
  await page.screenshot({ path: join(out, "inspector.png") });

  const revision = inspected.revision;
  const job = await bridge.invoke("frame", { projectId, revision, time: 1.75 }, { source: "http" });
  let status;
  for (let attempt = 0; attempt < 240; attempt += 1) {
    status = await bridge.invoke("status", { jobId: job.jobId }, { source: "http" });
    if (["succeeded", "failed", "cancelled", "timed_out"].includes(status.state)) break;
    await sleep(250);
  }
  assert.equal(status.state, "succeeded", JSON.stringify(status));
  const artifact = join(bridge.runtime.artifactRoot, status.artifact.name);
  const png = decodePng(await readFile(artifact));
  const index = (Math.floor(png.height / 2) * png.width + Math.floor(png.width / 2)) * png.channels;
  const rgb = [png.data[index], png.data[index + 1], png.data[index + 2]];
  console.log("transition frame rgb:", JSON.stringify(rgb));
  assert.ok(rgb[0] > 90 && rgb[0] < 170, JSON.stringify(rgb));
  assert.ok(rgb[2] > 90 && rgb[2] < 170, JSON.stringify(rgb));
  checks++;
  await writeFile(join(out, "transition.png"), await readFile(artifact));

  await page.select('select[data-transition="out"]', "0");
  await page.waitForFunction(
    () => document.querySelector(".dv-timeline").getAttribute("aria-busy") === "false",
  );
  for (let attempt = 0; attempt < 100; attempt += 1) {
    inspected = await bridge.invoke("timeline.inspect", { projectId }, { source: "http" });
    clip = inspected.tracks[0].clips.find((item) => item.clipId === clipIds[0]);
    if (!clip?.outTransition) break;
    await sleep(100);
  }
  assert.equal(clip?.outTransition, undefined, JSON.stringify(clip));
  checks++;

  assert.deepEqual(errors, []);
  await writeFile(join(out, "result.json"), JSON.stringify({ ok: true, checks, rgb, errors }, null, 2));
  console.log(JSON.stringify({ ok: true, checks, out, rgb }));
} finally {
  if (browser) await browser.close();
  if (server) await new Promise((done) => server.close(done));
  if (bridge) await bridge.dispose();
  await rm(root, { recursive: true, force: true });
}
