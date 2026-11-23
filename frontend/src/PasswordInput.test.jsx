import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PasswordInput } from "./components/main/PasswordInput";

it("reveals only the selected password, preserves its value, and masks it on reset", () => {
  const submit = vi.fn(event => event.preventDefault());
  const { container } = render(<form onSubmit={submit}>
    <PasswordInput id="current" fieldLabel="current password" defaultValue="sample" />
    <PasswordInput id="next" fieldLabel="new password" />
  </form>);
  const field = container.querySelector("#current");
  expect(field.type).toBe("password");
  fireEvent.click(screen.getByRole("button", { name: "Show current password" }));
  expect(field.type).toBe("text");
  expect(field.value).toBe("sample");
  expect(container.querySelector("#next").type).toBe("password");
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Hide current password" }));
  expect(field.type).toBe("password");
  fireEvent.click(screen.getByRole("button", { name: "Show current password" }));
  fireEvent.reset(field.form);
  expect(field.type).toBe("password");
});
