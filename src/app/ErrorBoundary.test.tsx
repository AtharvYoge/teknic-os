// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { logger } from "@/core/logging";
import { createI18n } from "@/i18n";
import { ErrorBoundary } from "./ErrorBoundary";

let shouldThrow = true;
function Fragile() {
  if (shouldThrow) throw new Error("render exploded");
  return <p>Recovered content</p>;
}

describe("ErrorBoundary", () => {
  it("replaces a crashed screen with a localized recovery screen, logs it, and recovers on reload", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined); // React reports caught errors too
    const logError = vi.spyOn(logger, "error");
    shouldThrow = true;
    const i18n = await createI18n("mr");

    render(
      <I18nextProvider i18n={i18n}>
        <ErrorBoundary scope="screen">
          <Fragile />
        </ErrorBoundary>
      </I18nextProvider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("ही स्क्रीन काम करणे थांबली");
    expect(logError).toHaveBeenCalledWith(
      "Rendering failed",
      expect.objectContaining({ scope: "screen", error: expect.objectContaining({ message: "render exploded" }) as unknown }),
    );

    shouldThrow = false;
    await userEvent.click(screen.getByRole("button", { name: "पुन्हा लोड करा" }));
    expect(screen.getByText("Recovered content")).toBeInTheDocument();
  });
});
