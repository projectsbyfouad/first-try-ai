import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

type Theme = "light" | "dark";

const ThemeContext = createContext<{ theme: Theme; toggle: () => void }>({
  theme: "light",
  toggle: () => {},
});

function savedTheme(): Theme {
  // Storage can be unavailable in restricted browsing contexts; use the light
  // default in that case rather than preventing the app from rendering.
  try {
    return window.localStorage.getItem("theme") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  // Read the saved preference once at startup so the first rendered theme
  // matches the user's last choice rather than flashing the default theme.
  const [theme, setTheme] = useState<Theme>(savedTheme);

  useEffect(() => {
    // Apply the preference to CSS tokens and Tailwind's dark variant. The
    // toggle writes storage synchronously so navigation/unmount cannot race it.
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  function toggle() {
    const next = theme === "dark" ? "light" : "dark";
    try {
      window.localStorage.setItem("theme", next);
    } catch {
      // Keep the in-memory toggle usable even when browser storage is blocked.
    }
    setTheme(next);
  }

  return (
    <ThemeContext.Provider
      value={{
        theme,
        toggle,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  // Components use the context rather than touching document classes directly.
  return useContext(ThemeContext);
}
