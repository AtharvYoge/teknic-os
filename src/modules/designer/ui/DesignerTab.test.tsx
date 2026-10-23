// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { App } from "@/app/App";
import { AppContextProvider } from "@/app/app-context";
import { createServices, type AppServices, type RuntimeInfo } from "@/app/services";
import { SessionProvider } from "@/app/session-context";
import { createI18n } from "@/i18n";
import { createMigratedDatabase } from "@/test/database";
import { base64ToBytes } from "../editor/images";
import DesignerTab from "./DesignerTab";

const runtime: RuntimeInfo = {
  appVersion: "0.1.0",
  schemaVersion: 2,
  paths: {
    root: "C:\\TeknicOS",
    data: "C:\\TeknicOS\\data",
    databaseFile: "C:\\TeknicOS\\data\\teknic.db",
    documents: "C:\\TeknicOS\\documents",
    originals: "C:\\TeknicOS\\originals",
    generated: "C:\\TeknicOS\\generated",
    backups: "C:\\TeknicOS\\backups",
    logs: "C:\\TeknicOS\\logs",
    rootSource: "default",
  },
};

const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const pngFile = (name = "logo.png") => new File([new Uint8Array(base64ToBytes(PNG_BASE64))], name, { type: "image/png" });

async function openDesigner(services: AppServices = createServices(createMigratedDatabase())) {
  window.location.hash = "#/company";
  const i18n = await createI18n("en");
  const view = render(
    <I18nextProvider i18n={i18n}>
      <App app={{ services, runtime }} />
    </I18nextProvider>,
  );
  fireEvent.click(await screen.findByRole("tab", { name: "Document Designer" }));
  const viewport = await screen.findByTestId("designer-viewport");
  return { services, view, viewport };
}

const elementsOfType = (prefix: string) => Array.from(document.querySelectorAll(`[data-element-id^="${prefix}-"]`));

describe("Document Designer tab", () => {
  it("opens from Company settings on the Classic design", async () => {
    await openDesigner();
    expect(screen.getByRole("tab", { name: "Document Designer" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("designer-artboard").querySelector('[data-element-id="items"]')).not.toBeNull();
    expect(screen.getByText(/No design saved yet/)).toBeInTheDocument();
  });

  it("adds a text box, nudges it with the keyboard, and undoes and redoes the move", async () => {
    const { viewport } = await openDesigner();
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    const [text] = elementsOfType("text");
    expect(text).toBeDefined();
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    const left = () => parseFloat((text as HTMLElement).style.left);
    const before = left();

    fireEvent.keyDown(viewport, { key: "ArrowRight", shiftKey: true });
    const moved = left();
    expect(moved).toBeGreaterThan(before);
    fireEvent.keyDown(viewport, { key: "ArrowLeft" });
    const nudged = left();
    expect(nudged).toBeLessThan(moved);
    expect(nudged).toBeGreaterThan(before);

    // Nudges in quick succession are one undo step, like a drag.
    fireEvent.click(screen.getByRole("button", { name: "Undo (Ctrl+Z)" }));
    expect(left()).toBeCloseTo(before);
    fireEvent.click(screen.getByRole("button", { name: "Redo (Ctrl+Y)" }));
    expect(left()).toBeCloseTo(nudged);
    fireEvent.keyDown(viewport, { key: "z", ctrlKey: true });
    expect(left()).toBeCloseTo(before);
    fireEvent.keyDown(viewport, { key: "y", ctrlKey: true });
    expect(left()).toBeCloseTo(nudged);
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("zooms, shows actual size and toggles the grid", async () => {
    await openDesigner();
    fireEvent.click(screen.getByRole("button", { name: "Actual size" }));
    expect(screen.getByText("Zoom 100 %")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByText("Zoom 125 %")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(screen.getByText("Zoom 75 %")).toBeInTheDocument();

    expect(screen.queryByTestId("designer-grid")).toBeNull();
    fireEvent.click(screen.getByLabelText("Grid"));
    expect(screen.getByTestId("designer-grid")).toBeInTheDocument();
  });

  it("places dropped and pasted images and explains a file it cannot use", async () => {
    const { viewport } = await openDesigner();
    fireEvent.drop(viewport, { dataTransfer: { files: [pngFile()], types: ["Files"] }, clientX: 200, clientY: 300 });
    await waitFor(() => {
      expect(elementsOfType("image")).toHaveLength(1);
    });

    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    fireEvent.paste(viewport, { clipboardData: { files: [pngFile("pasted.png")], items: [], types: ["Files"] } });
    await waitFor(() => {
      expect(elementsOfType("image")).toHaveLength(2);
    });

    const notAnImage = new File(["hello"], "notes.png", { type: "image/png" });
    fireEvent.change(screen.getByTestId("designer-file-input"), { target: { files: [notAnImage] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("notes.png");
    expect(elementsOfType("image")).toHaveLength(2);
  });

  it("saves the design with its image and shows it again after reopening", async () => {
    const services = createServices(createMigratedDatabase());
    const first = await openDesigner(services);
    fireEvent.change(screen.getByTestId("designer-file-input"), { target: { files: [pngFile()] } });
    await waitFor(() => {
      expect(elementsOfType("image")).toHaveLength(1);
    });
    fireEvent.click(screen.getByRole("button", { name: "Save design" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Design saved");
    const loaded = await services.designer.load("QUOTATION", "STANDARD");
    expect(loaded.stored).toBe(true);
    expect(loaded.assets).toHaveLength(1);
    first.view.unmount();

    await openDesigner(services);
    await waitFor(() => {
      expect(elementsOfType("image")).toHaveLength(1);
    });
    expect(screen.queryByText(/No design saved yet/)).toBeNull();
    expect(within(screen.getByRole("complementary", { name: "Logos and images" })).getAllByRole("button")).toHaveLength(1);
  });

  it("gives staff a read-only view", async () => {
    const services = createServices(createMigratedDatabase());
    const i18n = await createI18n("en");
    render(
      <I18nextProvider i18n={i18n}>
        <AppContextProvider value={{ services, runtime }}>
          <SessionProvider value={{ user: { id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", username: "staff", displayName: "Staff", role: "STAFF", active: true }, signOut: () => undefined }}>
            <DesignerTab />
          </SessionProvider>
        </AppContextProvider>
      </I18nextProvider>,
    );
    expect(await screen.findByText(/Only the owner can change document designs/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save design" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Text" })).toBeNull();
    const viewport = screen.getByTestId("designer-viewport");
    const items = screen.getByTestId("designer-artboard").querySelector('[data-element-id="items"]') as HTMLElement;
    const left = items.style.left;
    fireEvent.keyDown(viewport, { key: "a", ctrlKey: true });
    fireEvent.keyDown(viewport, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(viewport, { key: "Delete" });
    expect(items.style.left).toBe(left);
    expect(screen.getByTestId("designer-artboard").querySelector('[data-element-id="items"]')).not.toBeNull();
  });
});
