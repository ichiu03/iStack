import { defineConfig } from "@playwright/test";

const port = Number(process.env.PORT) || 4173;
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: "e2e",
  forbidOnly: true,
  reporter: "list",
  use: { baseURL, screenshot: "on" },
  webServer: {
    command: `node_modules/.bin/vite build && node_modules/.bin/vite preview --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
  },
});
