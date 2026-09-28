import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Root } from "@/app/Root";
import { installGlobalErrorHandlers } from "@/core/logging";
import { createI18n } from "@/i18n";
import "@/styles/index.css";

installGlobalErrorHandlers();

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element in index.html.");

// i18n starts in the default language so startup and error screens are translated;
// bootstrap switches to the saved language once settings are readable.
const i18n = await createI18n();

createRoot(container).render(
  <StrictMode>
    <Root i18n={i18n} />
  </StrictMode>,
);
