import {
  IconBulb,
  IconKey,
  IconMessageCircle,
  IconMoon,
  IconPhoto,
  IconPlus,
  IconSparkles,
  IconSun,
} from "@tabler/icons-react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useCallback, useEffect, useState } from "react";
import { useConfig } from "../config";
import { useTheme } from "../theme";

// Keep the same destinations for desktop and compact mobile navigation so
// route changes do not create divergent page menus.
const nav = [
  { to: "/chat", label: "Chat mode", hint: "Survey & refine", icon: IconMessageCircle },
  { to: "/expert", label: "Expert mode", hint: "Write your prompt", icon: IconSparkles },
  { to: "/gallery", label: "Gallery", hint: "All generations", icon: IconPhoto },
  { to: "/ideas", label: "Ideas", hint: "Starter collections", icon: IconBulb },
];

export function AppShell() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { theme, toggle } = useTheme();
  const { textProvider, vendors } = useConfig();
  const [recentChats, setRecentChats] = useState<{ id: string; title: string; updated: string }[]>([]);

  // The shell owns the shared recent-chat list because it remains visible on
  // every page. ChatPage broadcasts changes after edits so this list refreshes
  // without duplicating chat persistence state in the navigation component.
  const loadRecentChats = useCallback(() => {
    fetch("/api/chats")
      .then(async (response) => {
        if (!response.ok) return;
        const data = await response.json();
        setRecentChats(
          (data.threads ?? [])
            .filter((thread: { archived: boolean }) => !thread.archived)
            .slice(0, 10)
        );
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    // Load once on mount and subscribe to chat edits; removing the listener
    // avoids retaining a stale callback when the shell unmounts.
    loadRecentChats();
    window.addEventListener("chats-updated", loadRecentChats);
    return () => window.removeEventListener("chats-updated", loadRecentChats);
  }, [loadRecentChats]);

  return (
    <div className="flex h-full min-h-0 bg-paper text-ink">
      <aside className="hidden w-[250px] shrink-0 flex-col border-r border-line bg-paper-2/80 md:flex">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <img src="/icon.png" alt="" className="h-8 w-8 rounded-lg" />
          <img
            src="/logo-black-text.png"
            alt="First Try AI"
            className="h-6 object-contain dark:invert"
          />
        </div>
        {/* A unique query value lets ChatPage distinguish each New Chat action
            even when the user is already on the chat route. */}
        <button
          type="button"
          onClick={() => navigate(`/chat?new=${Date.now()}`)}
          className="mx-3 mb-4 inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo px-3 py-2.5 text-sm font-medium text-white hover:bg-indigo-deep"
        >
          <IconPlus size={16} stroke={1.75} />
          New chat
        </button>
        <div className="px-5 pb-2 text-[11px] uppercase tracking-[0.14em] text-ink-muted">
          Recent chats
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {recentChats.map((chat) => (
            <NavLink
              key={chat.id}
              to={`/chat?thread=${encodeURIComponent(chat.id)}`}
              className={() =>
                `mb-0.5 block rounded-xl px-3 py-2.5 transition ${
                  pathname === "/chat" &&
                  new URLSearchParams(search).get("thread") === chat.id
                    ? "bg-ink text-paper"
                    : "text-ink-muted hover:bg-raised hover:text-ink"
                }`
              }
            >
              <span className="block truncate text-[13px] font-medium">{chat.title}</span>
              <span className="text-[11px] opacity-70">{displayUpdated(chat.updated)}</span>
            </NavLink>
          ))}
          {recentChats.length === 0 && (
            <p className="px-3 py-2 text-xs text-ink-muted">No recent chats yet</p>
          )}
        </div>
        <nav className="flex flex-col gap-0.5 border-t border-line px-3 py-3">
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

function displayUpdated(value: string) {
  // Convert the server timestamp into compact relative text for the narrow
  // sidebar, falling back to the original value if it is not parseable.
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 60_000) return "Just now";
  if (elapsed < 60 * 60_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < 24 * 60 * 60_000) return `${Math.floor(elapsed / (60 * 60_000))}h ago`;
  return new Date(timestamp).toLocaleDateString();
}
