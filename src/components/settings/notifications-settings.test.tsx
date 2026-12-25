import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationsSettings } from "./notifications-settings";

const subscribeAction = vi.fn();
const setNotificationPrefsAction = vi.fn();
const deviceStatusAction = vi.fn();
vi.mock("@/lib/actions/notifications", () => ({
  subscribeAction: (...a: unknown[]) => subscribeAction(...a),
  unsubscribeAction: vi.fn(),
  deviceStatusAction: (...a: unknown[]) => deviceStatusAction(...a),
  removeDeviceAction: vi.fn(),
  sendTestNotificationAction: vi.fn(),
  setNotificationPrefsAction: (...a: unknown[]) => setNotificationPrefsAction(...a),
}));
vi.mock("@/components/ui/toast", () => ({ toast: vi.fn() }));

const KEY = "B".repeat(87);
const prefs = { upcoming: true, pending: true };
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Safari/604.1";

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, "userAgent", { value: ua, configurable: true });
}

/** Push-capable browser with the given permission, optionally already subscribed. */
function mockPush(permission: NotificationPermission, existing: unknown = null) {
  const subscription = { endpoint: "https://web.push.apple.com/x", toJSON: () => ({ ok: 1 }) };
  const reg = {
    pushManager: {
      getSubscription: vi.fn().mockResolvedValue(existing),
      subscribe: vi.fn().mockResolvedValue(subscription),
    },
  };
  Object.defineProperty(window.navigator, "serviceWorker", {
    configurable: true,
    value: {
      getRegistration: vi.fn().mockResolvedValue(reg),
      register: vi.fn().mockResolvedValue(reg),
      ready: Promise.resolve(reg),
    },
  });
  vi.stubGlobal("PushManager", function PushManager() {});
  vi.stubGlobal("Notification", {
    permission,
    requestPermission: vi.fn().mockResolvedValue("granted"),
  });
  return reg;
}

beforeEach(() => {
  setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0");
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  subscribeAction.mockReset();
  setNotificationPrefsAction.mockReset().mockResolvedValue({ ok: true, data: undefined });
  deviceStatusAction.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window.navigator, "serviceWorker");
});

describe("NotificationsSettings", () => {
  it("says when the server is not configured", () => {
    render(<NotificationsSettings publicKey={null} prefs={prefs} devices={[]} />);
    expect(screen.getByText(/pas encore configurées sur ce serveur/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("asks iPhone users to add the app to the home screen first", async () => {
    setUserAgent(IPHONE);
    render(<NotificationsSettings publicKey={KEY} prefs={prefs} devices={[]} />);
    expect(await screen.findByText(/ajoutez d'abord myWallet/)).toBeInTheDocument();
  });

  it("explains how to unblock denied notifications", async () => {
    mockPush("denied");
    render(<NotificationsSettings publicKey={KEY} prefs={prefs} devices={[]} />);
    expect(await screen.findByText(/sont bloquées pour myWallet/)).toBeInTheDocument();
  });

  it("subscribes this device and saves the subscription", async () => {
    const reg = mockPush("default");
    subscribeAction.mockResolvedValue({ ok: true, data: { id: "d1" } });
    render(<NotificationsSettings publicKey={KEY} prefs={prefs} devices={[]} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Activer sur cet appareil" }));
    expect(reg.pushManager.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ userVisibleOnly: true }),
    );
    expect(subscribeAction).toHaveBeenCalledWith({ ok: 1 });
    expect(await screen.findByText("Activées sur cet appareil.")).toBeInTheDocument();
  });

  it("does not show a previous account's subscription as enabled", async () => {
    mockPush("granted", { endpoint: "https://web.push.apple.com/old" });
    deviceStatusAction.mockResolvedValue({ ok: true, data: { mine: false } });
    render(<NotificationsSettings publicKey={KEY} prefs={prefs} devices={[]} />);
    expect(
      await screen.findByRole("button", { name: "Activer sur cet appareil" }),
    ).toBeInTheDocument();
    expect(deviceStatusAction).toHaveBeenCalledWith({ endpoint: "https://web.push.apple.com/old" });
  });

  it("saves the digest content preferences, two quick toggles both kept", async () => {
    mockPush("granted");
    render(<NotificationsSettings publicKey={KEY} prefs={prefs} devices={[]} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "Échéances à valider" }));
    expect(setNotificationPrefsAction).toHaveBeenCalledWith({ upcoming: true, pending: false });
    await user.click(screen.getByRole("checkbox", { name: "Échéances du lendemain" }));
    expect(setNotificationPrefsAction).toHaveBeenLastCalledWith({
      upcoming: false,
      pending: false,
    });
  });
});
