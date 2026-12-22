import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// APP_TARGET selects which workspace is built:
//   "student" -> only index.html (student app) at dist/index.html
//   "admin"   -> only admin.html (admin app), renamed to dist/index.html so it
//                can be served from the root of its own Vercel deployment
//   unset     -> both pages (local multi-page build)
const target = process.env.APP_TARGET;

function adminEntryAsIndex(): Plugin {
  return {
    name: "classpoint-admin-entry-as-index",
    apply: "build",
    closeBundle() {
      const outDir = path.resolve("dist");
      const adminFile = path.join(outDir, "admin.html");
      const indexFile = path.join(outDir, "index.html");
      if (fs.existsSync(adminFile)) {
        fs.renameSync(adminFile, indexFile);
      }
    },
  };
}

// In development the admin workspace runs on its own port (5174). Vite's
// default SPA fallback would serve index.html (the student app) for "/" and
// any route, so rewrite page requests to admin.html when APP_TARGET=admin.
function adminDevEntry(): Plugin {
  return {
    name: "classpoint-admin-dev-entry",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url || "/";
        const queryIndex = url.indexOf("?");
        const pathname = queryIndex >= 0 ? url.slice(0, queryIndex) : url;
        const rest = queryIndex >= 0 ? url.slice(queryIndex) : "";
        const isModuleOrAsset =
          pathname.startsWith("/@") ||
          pathname.startsWith("/src/") ||
          pathname.startsWith("/node_modules/") ||
          pathname.startsWith("/api/") ||
          pathname.startsWith("/models/") ||
          pathname === "/admin.html" ||
          pathname === "/index.html" ||
          /\.[a-zA-Z0-9]+$/.test(pathname);
        if (!isModuleOrAsset) req.url = `/admin.html${rest}`;
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), ...(target === "admin" ? [adminEntryAsIndex(), adminDevEntry()] : [])],
  server: {
    port: 5173,
    // Allow the two workspaces to use separate hostnames so their session
    // cookies stay independent in the same browser:
    //   student.localhost:5173  and  admin.localhost:5174
    allowedHosts: [".localhost"],
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input:
        target === "student"
          ? { student: "index.html" }
          : target === "admin"
            ? { admin: "admin.html" }
            : { student: "index.html", admin: "admin.html" },
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-router-dom"],
          query: ["@tanstack/react-query"],
          icons: ["lucide-react"],
        },
      },
    },
  },
});
