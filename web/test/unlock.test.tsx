// The unlock dialog's passphrase path: unlocking, a wrong passphrase, and vaults that need their own.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { VaultStatus } from "../src/api.ts";
import { unlocked } from "./fixtures.ts";

const { api, passkeys, passkeyUnlock } = vi.hoisted(() => ({
  api: { activity: vi.fn(), unlock: vi.fn() },
  passkeys: { supported: vi.fn(), prepareSignIn: vi.fn(), signIn: vi.fn() },
  passkeyUnlock: { state: vi.fn(), unlock: vi.fn() },
}));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api, passkeys, passkeyUnlock }));

import { UnlockDialog } from "../src/Dialogs.tsx";

const vault = (id: string, name: string): VaultStatus => ({
  id, name, enabled: true, default: id === "home", selected: true, open: true, private_tier: "locked", unlock_seconds_left: 0,
});

function renderDialog(vaults: VaultStatus[] = []) {
  const on = { onClose: vi.fn(), onUnlocked: vi.fn(), onProgress: vi.fn() };
  render(<UnlockDialog vaults={vaults} {...on} />);
  return on;
}

const type = (label: string, text: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("UnlockDialog", () => {
  beforeEach(() => {
    // No passkey unlock here: the dialog asks for the passphrase.
    passkeyUnlock.state.mockRejectedValue(new Error("No passkeys."));
    passkeys.supported.mockReturnValue(false);
    api.activity.mockResolvedValue({ ok: true });
  });

  it("unlocks with the vault passphrase", async () => {
    api.unlock.mockResolvedValue(unlocked());
    const on = renderDialog();
    await screen.findByLabelText("Vault passphrase");
    type("Vault passphrase", "correct horse");
    fireEvent.click(button("Unlock"));
    await waitFor(() => expect(on.onUnlocked).toHaveBeenCalledTimes(1));
    expect(api.unlock).toHaveBeenCalledWith("correct horse", undefined, undefined);
    expect(on.onClose).not.toHaveBeenCalled();
  });

  it("can't unlock with an empty passphrase", async () => {
    const on = renderDialog();
    await screen.findByLabelText("Vault passphrase");
    expect(button("Unlock").disabled).toBe(true);
    fireEvent.click(button("Unlock"));
    expect(api.unlock).not.toHaveBeenCalled();
    expect(on.onUnlocked).not.toHaveBeenCalled();
  });

  it("shows a wrong passphrase and stays open", async () => {
    api.unlock.mockRejectedValue(new Error("Wrong passphrase."));
    const on = renderDialog();
    await screen.findByLabelText("Vault passphrase");
    type("Vault passphrase", "wrong horse");
    fireEvent.click(button("Unlock"));
    expect(await screen.findByText("Wrong passphrase.")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Unlock private data" })).toBeTruthy();
    expect(on.onUnlocked).not.toHaveBeenCalled();
    // It can be tried again.
    expect(button("Unlock").disabled).toBe(false);
  });

  it("asks for a vault that uses another passphrase, then unlocks it", async () => {
    api.unlock.mockResolvedValueOnce(unlocked({ unlocked: ["home"], still_locked: ["work"], can_remember: true }));
    const on = renderDialog([vault("home", "Home"), vault("work", "Work")]);
    await screen.findByLabelText("Vault passphrase");
    type("Vault passphrase", "correct horse");
    fireEvent.click(button("Unlock"));

    await screen.findByLabelText("Passphrase for Work");
    expect(on.onProgress).toHaveBeenCalledTimes(1);
    expect(on.onUnlocked).not.toHaveBeenCalled();
    expect(screen.getByText((_, el) => el?.tagName === "P" && /^✓ Home unlocked\. Work uses a different passphrase/.test(el.textContent ?? ""))).toBeTruthy();

    api.unlock.mockResolvedValueOnce(unlocked({ unlocked: ["work"] }));
    type("Passphrase for Work", "battery staple");
    fireEvent.click(button("Unlock Work"));
    await waitFor(() => expect(on.onUnlocked).toHaveBeenCalledTimes(1));
    // "Remember" is ticked by default.
    expect(api.unlock).toHaveBeenLastCalledWith("battery staple", "work", true);
  });
});
