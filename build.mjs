// Builds the wallet bundle (public/vendor/wallet.js). Run: npm run build
import { build } from "esbuild";
await build({
  entryPoints: ["wallet-src/wallet.js"], bundle: true, minify: true, format: "esm", target: ["es2020"], platform: "browser",
  outfile: "public/vendor/wallet.js", inject: ["wallet-src/buffer-shim.js"], define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
  legalComments: "none", logLevel: "info",
});
