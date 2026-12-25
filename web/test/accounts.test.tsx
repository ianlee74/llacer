// Settings → Research, Accounts: connecting Google step by step, and what its row says afterwards.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { AccountInfo, AccountsResponse, SignInState } from "../src/api.ts";

const { api } = vi.hoisted(() => ({ api: { accounts: { get: vi.fn(), saveClient: vi.fn(), connect: vi.fn(), check: vi.fn(), disconnect: vi.fn() } } }));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api }));

import { Accounts } from "../src/Accounts.tsx";

const maya: AccountInfo = { id: "a1", provider: "google", email: "maya@example.com", state: "ok", services: ["gmail", "calendar", "google_contacts"] };
const view = (o: { account?: Partial<AccountInfo>; registered?: boolean; signin?: SignInState; encrypted?: boolean } = {}): AccountsResponse => ({
  accounts: o.account ? [{ ...maya, ...o.account }] : [], providers: { google: { registered: !!o.registered, signin: o.signin } }, encrypted: o.encrypted ?? true,
});
const onChanged = vi.fn();
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function open(v: AccountsResponse, props: { reconnect?: { source: "gmail" } } = {}) {
  api.accounts.get.mockResolvedValue(v);
  const r = render(<Accounts onChanged={onChanged} {...props} />);
  await settle();
  return r;
}
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = async (name: string) => { fireEvent.click(button(name)); await settle(); };
const row = () => screen.getByRole("group", { name: "Google" });

beforeEach(() => { vi.resetAllMocks(); vi.useFakeTimers(); api.accounts.connect.mockResolvedValue({ url: "https://accounts.google.com/o/oauth2/v2/auth?state=x" }); });
afterEach(() => { vi.useRealTimers(); });

describe("connecting Google", () => {
  it("goes through the four steps, waits for the browser, then checks", async () => {
    await open(view());
    expect(row().textContent).toContain("Gmail, Google Calendar and Google Contacts, for any AI model.");
    await click("Connect Google");
    expect(screen.getByText("Step 1 of 4")).toBeTruthy();
    expect(document.activeElement!.textContent).toBe("What may research read?");
    for (const name of ["Gmail", "Google Calendar", "Google Contacts"]) fireEvent.click(screen.getByRole("checkbox", { name }));
    expect(button("Next").disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Gmail" }));
    await click("Next");

    expect(document.activeElement!.textContent).toBe("Make your Google registration");
    expect((screen.getByRole("link", { name: "Gmail API" }) as HTMLAnchorElement).href).toBe("https://console.cloud.google.com/apis/library/gmail.googleapis.com");
    expect(screen.queryByRole("link", { name: "People API" })).toBeNull();
    expect(screen.getByText(/Don't leave it in Testing/)).toBeTruthy();
    await click("Next");

    const secret = screen.getByLabelText("Client secret") as HTMLInputElement;
    expect(secret.type).toBe("password");
    fireEvent.change(screen.getByLabelText("Client ID"), { target: { value: " maya " } });
    fireEvent.change(secret, { target: { value: "hush" } });
    api.accounts.saveClient.mockRejectedValueOnce(new Error("That isn't a Google client ID. It ends in .apps.googleusercontent.com."));
    fireEvent.submit(secret.closest("form")!);
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/isn't a Google client ID/);
    api.accounts.saveClient.mockResolvedValue(view({ registered: true }));
    fireEvent.submit(secret.closest("form")!);
    await settle();
    expect(api.accounts.saveClient).toHaveBeenLastCalledWith("google", { id: "maya", secret: "hush" });

    expect(screen.getByText("Step 4 of 4")).toBeTruthy();
    expect(api.accounts.connect).toHaveBeenCalledWith({ provider: "google", services: ["gmail"] });
    const link = screen.getByRole("link", { name: "Sign in with Google" }) as HTMLAnchorElement;
    expect([link.target, new URL(link.href).host]).toEqual(["_blank", "accounts.google.com"]);
    fireEvent.click(link);
    expect(screen.getByText("Waiting for you in the browser…")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open it again" })).toBeTruthy();
    api.accounts.get.mockResolvedValue(view({ registered: true, signin: { state: "waiting" } }));
    await settle(2_000);
    expect(screen.getByText("Waiting for you in the browser…")).toBeTruthy();

    const done = view({ account: { services: ["gmail"] }, registered: true, signin: { state: "connected" } });
    api.accounts.get.mockResolvedValue(done);
    api.accounts.check.mockResolvedValue({ ...done, check: { gmail: null } });
    await settle(2_100);
    expect(screen.queryByText(/Step/)).toBeNull();
    expect(row().textContent).toContain("maya@example.com · Read-only");
    expect(within(row()).getByRole("status").textContent).toBe("Working: Gmail");
    expect(row().contains(document.activeElement)).toBe(true);
    expect(onChanged).toHaveBeenCalled();
  });

  it("with a registration it's two steps; a wrong secret goes back to it, and a failure can be tried again", async () => {
    await open(view({ registered: true }));
    await click("Connect Google");
    expect(screen.getByText("Step 1 of 2")).toBeTruthy();
    expect(button("Use a different registration")).toBeTruthy();
    await click("Next");
    fireEvent.click(screen.getByRole("link", { name: "Sign in with Google" }));
    api.accounts.get.mockResolvedValue(view({ registered: true, signin: { state: "failed", reason: "refused", error: "Google didn't give access. Nothing was saved." } }));
    await settle(2_000);
    expect(screen.getByRole("alert").textContent).toBe("Google didn't give access. Nothing was saved.");
    api.accounts.get.mockResolvedValue(view({ registered: true, signin: { state: "failed", reason: "secret", error: "Google didn't accept the client secret." } }));
    await click("Try again");
    expect(api.accounts.connect).toHaveBeenCalledTimes(2);
    await settle(2_000);
    expect(screen.getByText("Step 3 of 4")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Google didn't accept the client secret.");
    await click("Back");
    await click("Cancel");
    expect(document.activeElement).toBe(button("Connect Google"));
  });
});

describe("a connected account", () => {
  it("says what works and what doesn't", async () => {
    await open(view({ account: {} }));
    api.accounts.check.mockResolvedValue({ ...view({ account: {} }), check: { gmail: "Turn on the Gmail API in your Google Cloud project.", calendar: null, google_contacts: null } });
    fireEvent.click(button("Check Google"));
    expect(screen.getByText("Checking…")).toBeTruthy();
    expect(button("Disconnect Google").disabled).toBe(true);
    await settle();
    expect(screen.getByText("Working: Calendar, Contacts")).toBeTruthy();
    expect(screen.getByText("Gmail: Turn on the Gmail API in your Google Cloud project.")).toBeTruthy();
  });

  it("asks before disconnecting, and says where to go when Google couldn't be told", async () => {
    await open(view({ account: {} }));
    await click("Disconnect Google");
    expect(row().textContent).toContain("Stop reading this account? What research already added stays.");
    await click("Cancel");
    expect(api.accounts.disconnect).not.toHaveBeenCalled();
    await click("Disconnect Google");
    api.accounts.disconnect.mockResolvedValue({ ...view({ registered: true }), told: false, manage: "https://myaccount.google.com/connections" });
    await click("Disconnect");
    expect(api.accounts.disconnect).toHaveBeenCalledWith("a1");
    expect((screen.getByRole("link", { name: "Also remove llacer at Google" }) as HTMLAnchorElement).href).toBe("https://myaccount.google.com/connections");
    expect(button("Connect Google")).toBeTruthy();
  });

  it("offers Reconnect once it expired, with the advice about Testing when it was soon", async () => {
    await open(view({ account: { state: "expired", soon: true, services: ["gmail"] }, registered: true, encrypted: false }));
    expect(row().textContent).toContain("Google sign-in has expired. Research skips it until you reconnect.");
    expect(row().textContent).toContain("still in Testing");
    expect(screen.getByText(/It isn't encrypted/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check Google" })).toBeNull();
    await click("Reconnect Google");
    expect((screen.getByRole("checkbox", { name: "Gmail" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Google Calendar" }) as HTMLInputElement).checked).toBe(false);
    await click("Next");
    expect(api.accounts.connect).toHaveBeenCalledWith({ provider: "google", services: ["gmail"], reconnect: "a1" });
  });

  it("opens the setup when a source asks for it", async () => {
    const { rerender } = await open(view({ account: { services: ["calendar"] }, registered: true }));
    rerender(<Accounts onChanged={onChanged} reconnect={{ source: "gmail" }} />);
    await settle();
    expect(screen.getAllByRole("checkbox").map((x) => (x as HTMLInputElement).checked)).toEqual([true, true, false]);
  });
});
