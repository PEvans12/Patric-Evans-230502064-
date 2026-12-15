import { defineConfig, loadEnv } from "vite";

// In dev, serve /api from the same handler Vercel uses, so `npm run dev` is all you need.
function apiDev(env) {
  return {
    name: "alicia-api-dev",
    configureServer(server) {
      Object.assign(process.env, env);
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith("/api")) return next();
        const { default: handler } = await server.ssrLoadModule("/server/app.js");
        handler(req, res);
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [apiDev(loadEnv(mode, process.cwd(), ""))],
}));
