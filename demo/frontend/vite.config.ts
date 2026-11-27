import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { proxyTargets } from "./proxy.mjs";

// The page only ever talks to its own origin: /rpc is forwarded to the node's L1 route,
// /rpc/domain/<id> to its domain routes, and /api to the operator service. The RPC URL
// (which carries the node's access token) therefore never reaches the browser, and the
// node needs no CORS headers. The production server (server.mjs) proxies the same paths.
const { rpc, domainRpc, operator } = proxyTargets(process.env);

const proxy = {
  "/rpc/domain": {
    target: domainRpc,
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/rpc\/domain/, ""),
  },
  "/rpc": {
    target: rpc,
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/rpc/, ""),
  },
  "/api": {
    target: operator,
    changeOrigin: true,
  },
} as const;

/** The sub-pages live in folders: /demo and /simple redirect to /demo/ and /simple/. */
function trailingSlash(req: { url?: string }, res: { writeHead: (s: number, h: Record<string, string>) => { end: () => void } }, next: () => void) {
  const page = ["/demo", "/simple"].find((p) => req.url === p || req.url?.startsWith(`${p}?`));
  if (page) res.writeHead(301, { location: req.url!.replace(page, `${page}/`) }).end();
  else next();
}

export default defineConfig({
  plugins: [
    react(),
    {
      // /demo -> /demo/ and /simple -> /simple/ in dev and preview, as server.mjs does in production.
      name: "page-trailing-slash",
      configureServer(server) {
        server.middlewares.use(trailingSlash);
      },
      configurePreviewServer(server) {
        server.middlewares.use(trailingSlash);
      },
    },
  ],
  // Pages: the two-wallet demo at / (index.html) and also at /demo/ (demo/index.html), the
  // single-account walkthrough at /simple/ (simple/index.html).
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        demo: resolve(__dirname, "demo/index.html"),
        simple: resolve(__dirname, "simple/index.html"),
      },
    },
  },
  server: { port: 5173, proxy, fs: { allow: ["../.."] } },
  preview: { proxy, allowedHosts: true },
});
