import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { MODELS, type ModelId } from "./catalog/models";

export type PublicModel = (typeof MODELS)[number];

export type AppConfig = {
  textProvider: "google" | "openai";
  vendors: { openai: boolean; google: boolean };
  models: PublicModel[];
};

const fallback: AppConfig = {
  textProvider: "google",
  vendors: { openai: true, google: true },
  models: [...MODELS],
};

const ConfigContext = createContext<AppConfig>(fallback);

export function ConfigProvider({ children }: { children: ReactNode }) {
  const [value, setValue] = useState<AppConfig>(fallback);

  useEffect(() => {
    fetch("/api/config")
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((data: AppConfig) => {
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
        });
      })
      .catch(() => {
        /* keep fallback for UI-only preview */
      });
  }, []);

  return <ConfigContext.Provider value={value}>{children}</ConfigContext.Provider>;
}

export function useConfig() {
  return useContext(ConfigContext);
}
