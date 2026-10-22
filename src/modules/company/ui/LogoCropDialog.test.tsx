// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { createI18n } from "@/i18n";
import { LogoCropDialog } from "./LogoCropDialog";
import { LogoLayoutEditor } from "./LogoLayoutEditor";

const LOGO = { mediaType: "image/png" as const, dataBase64: "iVBORw0KGgo=" };
const CROPPED = { mediaType: "image/png" as const, dataBase64: "Q1JPUA==" };

describe("logo crop and layout", () => {
  it("crops a copy from the kept original and reports the crop", async () => {
    const i18n = await createI18n("en");
    const cropper = vi.fn().mockResolvedValue(CROPPED);
    const onApply = vi.fn();
    render(
      <I18nextProvider i18n={i18n}>
        <LogoCropDialog
          title="Crop"
          source={LOGO}
          initial={null}
          cropper={cropper}
          onApply={onApply}
          onCancel={() => {}}
        />
      </I18nextProvider>,
    );
    fireEvent.change(screen.getByLabelText("Left"), {
      target: { value: "10" },
    });
    fireEvent.change(screen.getByLabelText("Bottom"), {
      target: { value: "5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply crop" }));
    await vi.waitFor(() => {
      expect(onApply).toHaveBeenCalledWith(CROPPED, {
        left: 10,
        top: 0,
        right: 0,
        bottom: 5,
      });
    });
    expect(cropper).toHaveBeenCalledWith(LOGO, {
      left: 10,
      top: 0,
      right: 0,
      bottom: 5,
    });
    // No crop keeps the original as is.
    fireEvent.click(screen.getByRole("button", { name: "No crop" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply crop" }));
    await vi.waitFor(() => {
      expect(onApply).toHaveBeenLastCalledWith(LOGO, null);
    });
  });

  it("moves a logo up and down with the keyboard, clamped to the area, and resets", async () => {
    const i18n = await createI18n("en");
    const onChange = vi.fn();
    const onReset = vi.fn();
    render(
      <I18nextProvider i18n={i18n}>
        <LogoLayoutEditor
          logos={[
            { slot: "en", logo: LOGO, placement: null },
            {
              slot: "mr",
              logo: LOGO,
              placement: { xMm: 0, yMm: 22, heightMm: 18 },
            },
          ]}
          heightMm={18}
          onChange={onChange}
          onReset={onReset}
        />
      </I18nextProvider>,
    );
    // Logos move up and down only.
    fireEvent.keyDown(screen.getByTestId("logo-en"), { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith("en", { xMm: 0, yMm: 1, heightMm: 18 });
    onChange.mockClear();
    fireEvent.keyDown(screen.getByTestId("logo-en"), { key: "ArrowRight" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByTestId("logo-en"), { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith("en", {
      xMm: 0,
      yMm: 0,
      heightMm: 18,
    });
    // No resizing in the editor: size comes from the crop and the logo height.
    onChange.mockClear();
    fireEvent.keyDown(screen.getByTestId("logo-mr"), { key: "+" });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByText("", { selector: ".cursor-nwse-resize" })).toBeNull();
    fireEvent.keyDown(screen.getByTestId("logo-mr"), { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith("mr", { xMm: 0, yMm: 22, heightMm: 18 });
    fireEvent.click(
      screen.getByRole("button", { name: "Reset to standard layout" }),
    );
    expect(onReset).toHaveBeenCalled();
  });
});
