import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/app";
import { AppProviders } from "@/app/providers";
import "@/styles/globals.css";
import "@/styles/cloud-shell.css";
import "@/styles/console.css";
import "@/styles/cloud-pages.css";
import "@/styles/cloud-home.css";
import "@/styles/cloud-open-platform.css";
import "@/styles/cloud-docs.css";
import "@/styles/cloud-grants.css";
import "@/styles/dc-control.css";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Missing #root element");
}

async function bootstrap(root: HTMLElement) {
  // Dev-only mock data layer (`?mock=1`). `import.meta.env.DEV` is statically
  // replaced with `false` in production builds, removing this whole branch and
  // the dynamic chunk from the production bundle.
  if (import.meta.env.DEV) {
    const { installDevMocks } = await import("@/mocks");
    installDevMocks();
  }

  createRoot(root).render(
    <StrictMode>
      <AppProviders>
        <App />
      </AppProviders>
    </StrictMode>,
  );
}

void bootstrap(rootElement);
