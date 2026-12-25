import { describe, expect, it } from "vitest";
import { describeDevice, isAllowedPushEndpoint } from "./push";

describe("isAllowedPushEndpoint", () => {
  it.each([
    "https://web.push.apple.com/QGuQyavXutnMH0abc",
    "https://fcm.googleapis.com/fcm/send/dX1abc:APA91b",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
    "https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
  ])("accepts the push service %s", (url) => {
    expect(isAllowedPushEndpoint(url)).toBe(true);
  });

  it.each([
    "http://fcm.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com:8443/fcm/send/x",
    "https://user:pw@fcm.googleapis.com/fcm/send/x",
    "https://evil.example/fcm.googleapis.com",
    "https://fcm.googleapis.com.evil.example/x",
    "https://notify.windows.com.evil.example/x",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/x",
    "pas une url",
    "",
  ])("refuses %j", (url) => {
    expect(isAllowedPushEndpoint(url)).toBe(false);
  });
});

describe("describeDevice", () => {
  it.each([
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148 Safari/604.1",
      "iPhone",
    ],
    ["Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)", "iPad"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0 Mobile Safari/537.36", "Android"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36 Edg/131.0", "Windows"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.2 Safari/605.1.15", "Mac"],
    ["Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0", "Linux"],
    ["", "Appareil"],
  ])("%s -> %s", (ua, name) => {
    expect(describeDevice(ua)).toBe(name);
  });
});
