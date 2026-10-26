// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "@/i18n";
import { emptyDraftInput, type DocumentDraftInput, type DocumentType } from "../domain/model";
import { SpiralPanel } from "./SpiralPanel";

function Harness({ type, onInput }: { type: DocumentType; onInput: (input: DocumentDraftInput) => void }) {
  const [input, setInput] = useState(emptyDraftInput("2030-04-01"));
  return (
    <SpiralPanel
      type={type}
      input={input}
      patch={(partial) => {
        const next = { ...input, ...partial };
        setInput(next);
        onInput(next);
      }}
      errorAt={() => undefined}
    />
  );
}

async function mount(type: DocumentType) {
  const i18n = await createI18n("en");
  let latest: DocumentDraftInput | null = null;
  render(
    <I18nextProvider i18n={i18n}>
      <Harness type={type} onInput={(input) => (latest = input)} />
    </I18nextProvider>,
  );
  fireEvent.change(screen.getByLabelText("Layout"), { target: { value: "SPIRAL" } });
  return () => latest;
}

describe("Spiral Machinery panel", () => {
  it("starts with the priced machine line and edits, adds and reorders spec rows", async () => {
    const latest = await mount("QUOTATION");
    expect(latest()?.lines.map((line) => [line.productName, line.quantity])).toEqual([["Spiral Machine", "1"]]);
    fireEvent.change(screen.getByLabelText("Description, row 1"), { target: { value: "Main Spiral" } });
    fireEvent.click(screen.getByRole("button", { name: /Add row/ }));
    fireEvent.change(screen.getByLabelText("Type, row 2"), { target: { value: "304SS" } });
    fireEvent.click(screen.getByRole("button", { name: "Move row 2 up" }));
    expect(latest()?.spiral?.rows).toEqual([
      { description: "", type: "304SS" },
      { description: "Main Spiral", type: "" },
    ]);
    fireEvent.click(screen.getByRole("checkbox", { name: /Show only basic cost/ }));
    expect(latest()?.spiral?.basicOnly).toBe(true);
    fireEvent.change(screen.getByLabelText("Layout"), { target: { value: "STANDARD" } });
    expect(latest()?.spiral).toBeNull();
  });

  it("disables basic cost only on a tax invoice and says why", async () => {
    await mount("TAX_INVOICE");
    expect(screen.getByRole("checkbox", { name: /Show only basic cost/ })).toBeDisabled();
    expect(screen.getByText(/GST law requires HSN\/SAC/)).toBeTruthy();
  });

  it("offers Slicer with the same fields and switches between Spiral and Slicer keeping what was typed", async () => {
    const latest = await mount("QUOTATION");
    fireEvent.change(screen.getByLabelText("Description, row 1"), { target: { value: "Main unit" } });
    fireEvent.change(screen.getByLabelText("Layout"), { target: { value: "SLICER" } });
    expect(latest()?.spiral).toMatchObject({ machine: "SLICER", rows: [{ description: "Main unit", type: "" }] });
    expect(latest()?.lines.map((line) => line.productName)).toEqual(["Slicer Machine"]);
    expect(screen.getByRole("option", { name: "Slicer Machinery" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /Show only basic cost/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Layout"), { target: { value: "SPIRAL" } });
    expect(latest()?.spiral).not.toHaveProperty("machine");
    expect(latest()?.lines.map((line) => line.productName)).toEqual(["Spiral Machine"]);
  });
});
