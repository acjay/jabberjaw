import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import { Readable } from "node:stream";
import type { StoryEvent, StoryRequest } from "../shared/types.ts";
import { enrich, gatherSurroundings } from "./context.ts";
import { scoreCandidates, TUNING } from "./select.ts";
import { tellStory } from "./story.ts";
import { synthesize, TTS_VOICES, ttsAvailable } from "./tts.ts";

try {
  process.loadEnvFile();
} catch {
  // no .env file; rely on the real environment
}

const dev = process.env.NODE_ENV !== "production";
const port = Number(process.env.PORT ?? 5173);

async function readJson<T>(req: IncomingMessage): Promise<T> {
  let body = "";
  for await (const chunk of req) body += chunk;
  return JSON.parse(body) as T;
}

/** POST /api/story: pick a subject near the traveler and stream a story about it as NDJSON. */
async function handleStory(req: IncomingMessage, res: ServerResponse) {
  const body = await readJson<StoryRequest>(req);
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
  const send = (e: StoryEvent) => res.write(JSON.stringify(e) + "\n");

  try {
    const { place, candidates } = await gatherSurroundings(
      body.position,
      TUNING.searchRadiusM[body.mode],
    );
    const scored = scoreCandidates(candidates, body);
    send({ type: "context", placeLine: place.line, candidates: scored.slice(0, 15) });

    const chosen = scored.find((c) => c.id === body.subjectId) ?? scored[0];
    if (!chosen) throw new Error("Nothing nearby to talk about yet.");
    const subject = { ...chosen, ...(await enrich(chosen)) };
    send({ type: "subject", subject: { ...subject, extract: undefined } });

    for await (const event of tellStory(body, place, subject, abort.signal)) send(event);
  } catch (e) {
    if (!abort.signal.aborted) {
      console.error("[story]", e);
      send({ type: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }
  res.end();
}

/** POST /api/tts: text → mp3. */
async function handleTts(req: IncomingMessage, res: ServerResponse) {
  if (!ttsAvailable()) return void res.writeHead(404).end("TTS not configured");
  const { text, voice } = await readJson<{ text: string; voice: string }>(req);
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  const upstream = await synthesize(text, voice, abort.signal);
  if (!upstream.ok || !upstream.body) {
    console.error("[tts]", upstream.status, await upstream.text());
    return void res.writeHead(502).end("TTS failed");
  }
  res.writeHead(200, { "Content-Type": "audio/mpeg" });
  Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream).pipe(res);
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
};

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  const root = join(import.meta.dirname, "..", "dist");
  const path = normalize(decodeURIComponent(new URL(req.url!, "http://x").pathname));
  let file = join(root, path);
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(root, "index.html");
  }
  res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
}

const vite = dev
  ? await (await import("vite")).createServer({ server: { middlewareMode: true }, appType: "spa" })
  : undefined;

createServer(async (req, res) => {
  try {
    const path = req.url?.split("?")[0];
    if (req.method === "POST" && path === "/api/story") return await handleStory(req, res);
    if (req.method === "POST" && path === "/api/tts") return await handleTts(req, res);
    if (path === "/api/config") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return void res.end(JSON.stringify({ tts: ttsAvailable(), voices: TTS_VOICES }));
    }
    if (vite) return vite.middlewares(req, res);
    serveStatic(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
}).listen(port, () => {
  console.log(`Jabberjaw listening on http://localhost:${port}`);
  if (!process.env.ANTHROPIC_API_KEY) console.warn("⚠ ANTHROPIC_API_KEY is not set: stories will fail.");
});
