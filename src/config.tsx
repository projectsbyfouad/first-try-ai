import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { MODELS, type ModelId } from "./catalog/models";

export type PublicModel = (typeof MODELS)[number];

export type AppConfig = {
  textProvider: "google" | "openai";
  vendors: { openai: boolean; google: boolean };
  models: PublicModel[];
  /** Generation and edits are blocked (missing keys and/or APP_PASSWORD). */
  readOnly: boolean;
  generationEnabled: boolean;
  providerKeysConfigured: boolean;
  passwordProtectionEnabled: boolean;
};

// A usable fallback lets local previews render before the API responds. The
// provider replaces it with server-filtered models when configuration is ready.
const fallback: AppConfig = {
  textProvider: "google",
  vendors: { openai: true, google: true },
  models: [...MODELS],
  readOnly: false,
  generationEnabled: true,
  providerKeysConfigured: true,
  passwordProtectionEnabled: false,
};

const ConfigContext = createContext<AppConfig>(fallback);

export function ConfigProvider({ children }: { children: ReactNode }) {
  const [value, setValue] = useState<AppConfig>(fallback);

  useEffect(() => {
    fetch("/api/config")
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((data: AppConfig) => {
        // Treat the server as authoritative for available vendors, but map its
        // response back onto the local catalog so pages use trusted UI metadata.
        const ids = new Set(MODELS.map((m) => m.id));
        setValue({
          textProvider: data.textProvider === "openai" ? "openai" : "google",
          vendors: {
            openai: Boolean(data.vendors?.openai),
            google: Boolean(data.vendors?.google),
          },
          models: MODELS.filter((m) =>
            (data.models ?? []).some((listed) => listed.id === m.id && ids.has(listed.id as ModelId))
          ),
          readOnly: Boolean(data.readOnly),
          generationEnabled: Boolean(data.generationEnabled),
          providerKeysConfigured: Boolean(data.providerKeysConfigured),
          passwordProtectionEnabled: Boolean(data.passwordProtectionEnabled),
        });
      })
      .catch(() => {
        // Keep the fallback for UI-only previews or temporary API outages.
      });
  }, []);

  return <ConfigContext.Provider value={value}>{children}</ConfigContext.Provider>;
}

export function useConfig() {
  // Centralizing this lookup keeps every page in sync with configured providers.
  return useContext(ConfigContext);
}
