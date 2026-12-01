import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { onRequestGet as capabilities } from "./functions/api/capabilities.js";
import { onRequestGet as health } from "./functions/api/health.js";
import { onRequestPost as generate } from "./functions/api/generate.js";
import { onRequestPost as generateStream } from "./functions/api/generate-stream.js";
import { onRequest as videoClosed } from "./functions/api/video/_middleware.js";

const app = express();
const staticDir = fileURLToPath(new URL("./public/", import.meta.url));
const port = Number(process.env.PORT || 4173);
const env = { ...process.env, IMAGE_API_TRANSPORT: "fetch" };

app.disable("x-powered-by");
app.get("/api/health", adapt(health));
app.get("/api/capabilities", adapt(capabilities));
app.use("/api/video", adapt(videoClosed));
app.post("/api/generate", adapt(generate));
app.post("/api/generate-stream", adapt(generateStream));
app.use(express.static(staticDir));
app.use((req, res, next) => {
  if (req.method !== "GET" || req.path.startsWith("/api/") || !req.accepts("html")) return next();
  res.sendFile(path.join(staticDir, "index.html"));
});
app.listen(port, () => console.log(`Image2 Studio is running at http://localhost:${port}`));

function adapt(handler) {
  return async (req, res, next) => {
    try {
      const options = { method: req.method, headers: req.headers };
      if (req.method === "POST") {
        options.body = Readable.toWeb(req);
        options.duplex = "half";
      }
      const request = new Request(`http://localhost${req.originalUrl}`, options);
      const response = await handler({ request, env });
      res.status(response.status);
      for (const [name, value] of response.headers) res.setHeader(name, value);
      if (response.body) await pipeline(Readable.fromWeb(response.body), res);
      else res.end();
    } catch (error) {
      if (!res.destroyed) next(error);
    }
  };
}
