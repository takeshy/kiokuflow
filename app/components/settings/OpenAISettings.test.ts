import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { createProviderSettingsDrafts } from "~/services/provider-settings-drafts";
import { DEFAULT_USER_SETTINGS, type UserSettings } from "~/types/settings";
import { OpenAISettings } from "./OpenAISettings";

function renderSettings(settings: UserSettings) {
  const element = createElement(OpenAISettings, {
    settings,
    draft: createProviderSettingsDrafts(settings).openai,
    onChange: () => {},
    onBusyChange: () => {},
  });
  const router = createMemoryRouter([{ path: "/", element }]);
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

test("reopening OpenAI settings leaves no password input for autofill until the user chooses to change the saved key", () => {
  const settings = { ...DEFAULT_USER_SETTINGS, encryption: { ...DEFAULT_USER_SETTINGS.encryption, publicKey: "public" } };
  assert.match(renderSettings(settings), /type="password"/);
  const saved = renderSettings({ ...settings, openai: { encryptedApiKey: "cipher", salt: "rsa-v1" } });
  assert.doesNotMatch(saved, /type="password"/);
  assert.match(saved, /Change API key/);
  assert.match(saved, /Fetch model information/);
});
