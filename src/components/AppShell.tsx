import {
  IconBulb,
  IconKey,
  IconMessageCircle,
  IconMoon,
  IconPhoto,
  IconSparkles,
  IconSun,
} from "@tabler/icons-react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useConfig } from "../config";
import { useTheme } from "../theme";

const nav = [
  { to: "/chat", label: "Chat mode", hint: "Survey & refine", icon: IconMessageCircle },
  { to: "/expert", label: "Expert mode", hint: "Write your prompt", icon: IconSparkles },
  { to: "/gallery", label: "Gallery", hint: "All generations", icon: IconPhoto },
  { to: "/ideas", label: "Ideas", hint: "Starter collections", icon: IconBulb },
];

export function AppShell() {
  const { pathname } = useLocation();
  const { theme, toggle } = useTheme();
  const { textProvider, vendors } = useConfig();

  return (
    <div className="flex h-full min-h-0 bg-paper text-ink">
      <aside className="hidden w-[220px] shrink-0 flex-col border-r border-line bg-paper-2/80 md:flex">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <img src="/icon.png" alt="" className="h-8 w-8 rounded-lg" />
          <img
            src="/logo-black-text.png"
            alt="First Try AI"
            className="h-6 object-contain dark:invert"
          />
        </div>
        <nav className="flex flex-1 flex-col gap-0.5 px-3">
          {nav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `flex items-start gap-2.5 rounded-xl px-3 py-2.5 transition ${
                  isActive
                    ? "bg-indigo text-white"
                    : "text-ink-muted hover:bg-raised hover:text-ink"
                }`
              }
            >
              <item.icon size={18} stroke={1.75} className="mt-0.5 shrink-0" />
              <span>
                <span className="block text-[13px] font-medium tracking-wide">{item.label}</span>
                <span
                  className={`text-[11px] ${
                    pathname === item.to ? "text-white/70" : "opacity-70"
                  }`}
                >
                  {item.hint}
                </span>
              </span>
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-line px-3 py-3">
          <button
            type="button"
            onClick={toggle}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink-muted hover:bg-raised hover:text-ink"
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          >
            {theme === "dark" ? (
              <IconSun size={18} stroke={1.75} />
            ) : (
              <IconMoon size={18} stroke={1.75} />
            )}
            {theme === "dark" ? "Light mode" : "Dark mode"}
          </button>
          <div className="mt-2 space-y-1 px-3 py-1 text-[11px] text-ink-muted">
            <div className="flex items-center gap-2">
              <IconKey size={14} stroke={1.75} />
              Text: {textProvider === "openai" ? "OpenAI" : "Google"}
            </div>
            <div className="pl-6">
              Images:{" "}
              {[vendors.openai && "OpenAI", vendors.google && "Google"].filter(Boolean).join(" · ") ||
                "no keys"}
            </div>
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-line px-4 py-3 md:hidden">
          <div className="flex items-center gap-2">
            <img src="/icon.png" alt="" className="h-7 w-7 rounded-md" />
            <span className="font-serif text-lg">First Try</span>
          </div>
          <div className="flex items-center gap-1">
            {nav.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `rounded-full p-2 ${isActive ? "bg-indigo text-white" : "text-ink-muted"}`
                }
                aria-label={item.label}
              >
                <item.icon size={18} stroke={1.75} />
              </NavLink>
            ))}
            <button
              type="button"
              onClick={toggle}
              className="rounded-full p-2 text-ink-muted"
              aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            >
              {theme === "dark" ? (
                <IconSun size={18} stroke={1.75} />
              ) : (
                <IconMoon size={18} stroke={1.75} />
              )}
            </button>
          </div>
        </header>
        <Outlet />
      </div>
    </div>
  );
}
