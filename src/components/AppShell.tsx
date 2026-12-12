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
import { BrandName } from "./BrandName";
import { DocsLink } from "./DocsLink";

// Keep the same destinations for desktop and compact mobile navigation so
// route changes do not create divergent page menus.
const nav = [
  { to: "/chat", label: "Chat mode", hint: "Survey & refine", icon: IconMessageCircle },
  { to: "/expert", label: "Expert mode", hint: "Write your prompt", icon: IconSparkles },
  { to: "/gallery", label: "Gallery", hint: "All generations", icon: IconPhoto },
  { to: "/ideas", label: "Ideas", hint: "Starter collections", icon: IconBulb },
];

/** Keep the current query when the user re-clicks the open page so a tab param is not wiped. */
function pathWithCurrentSearch(to: string, pathname: string, search: string) {
  return pathname === to ? `${to}${search}` : to;
}

export function AppShell() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { theme, toggle } = useTheme();
  const { textProvider, vendors, readOnly, providerKeysConfigured, passwordProtectionEnabled } = useConfig();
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
            .slice(0, 15)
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
        {/* BrandName owns the trademark so the sidebar and compact header stay in sync. */}
        <div className="flex items-center gap-2.5 px-5 py-5">
          <img src="/icon.png" alt="" className="h-8 w-8 rounded-lg" />
          <BrandName className="text-lg font-semibold tracking-tight text-ink" />
        </div>
        {/* A unique query value lets ChatPage distinguish each New Chat action
            even when the user is already on the chat route. */}
        <button
          type="button"
          disabled={readOnly}
          title={
            readOnly
              ? "Add OPENAI_API_KEY or GEMINI_API_KEY on the server to start new chats"
              : undefined
          }
          onClick={() => navigate(`/chat?new=${Date.now()}`)}
          className="btn-primary mx-3 mb-4 inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-50"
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
                    ? "bg-ink text-on-ink"
                    : "text-ink-muted hover:bg-raised hover:text-ink"
                }`
              }
            >
              <span className="block truncate text-[13px] font-medium" title={chat.title}>{chat.title}</span>
            </NavLink>
          ))}
          {recentChats.length === 0 && (
            <p className="px-3 py-2 text-xs text-ink-muted">No recent chats yet</p>
          )}
          <NavLink
            to={pathWithCurrentSearch("/threads", pathname, search)}
            className={({ isActive }) =>
              `mt-1 block rounded-xl px-3 py-2 text-[12px] font-medium transition ${
                isActive
                  ? "bg-ink text-on-ink"
                  : "text-indigo hover:bg-raised dark:text-indigo-300"
              }`
            }
          >
            See all threads
          </NavLink>
        </div>
        {/* Page routes use a single-line row so mode switching stays visible above the footer on short viewports. */}
        <nav className="flex shrink-0 flex-col gap-px border-t border-line px-2 py-2">
          {nav.map((item) => (
            <NavLink
              key={item.to}
              to={pathWithCurrentSearch(item.to, pathname, search)}
              title={item.hint}
              className={({ isActive }) =>
                `flex items-center gap-2 rounded-lg px-2.5 py-1.5 transition ${
                  isActive
                    ? "bg-indigo text-white"
                    : "text-ink-muted hover:bg-raised hover:text-ink"
                }`
              }
            >
              <item.icon size={16} stroke={1.75} className="shrink-0" aria-hidden />
              <span className="truncate text-[12px] font-medium leading-tight">{item.label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="flex flex-col gap-px border-t border-line px-2 py-2">
          {/* Docs stay outside the route nav because they open the hosted guide, not an in-app page. */}
          <DocsLink />
          <button
            type="button"
            onClick={toggle}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] font-medium leading-tight text-ink-muted hover:bg-raised hover:text-ink"
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          >
            {theme === "dark" ? (
              <IconSun size={16} stroke={1.75} className="shrink-0" aria-hidden />
            ) : (
              <IconMoon size={16} stroke={1.75} className="shrink-0" aria-hidden />
            )}
            <span className="truncate">{theme === "dark" ? "Light mode" : "Dark mode"}</span>
          </button>
          <div className="mt-1.5 space-y-1 px-2.5 py-1 text-[11px] text-ink-muted">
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
            <BrandName className="font-serif text-lg" />
          </div>
          <div className="flex items-center gap-1">
            {nav.map((item) => (
              <NavLink
                key={item.to}
                to={pathWithCurrentSearch(item.to, pathname, search)}
                className={({ isActive }) =>
                  `rounded-full p-2 ${isActive ? "bg-indigo text-white" : "text-ink-muted"}`
                }
                aria-label={item.label}
              >
                <item.icon size={18} stroke={1.75} />
              </NavLink>
            ))}
            <DocsLink compact />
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
        {readOnly ? (
          <div
            className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-center text-sm text-ink"
            role="status"
          >
            {providerKeysConfigured && !passwordProtectionEnabled ? (
              <>
                Read-only: API keys are set but <code className="text-xs">APP_PASSWORD</code> is missing on the
                server. Set a password in Railway so only logged-in users can generate images.
              </>
            ) : (
              <>
                Read-only: browse gallery, chats, and collections. Add{" "}
                <code className="text-xs">OPENAI_API_KEY</code> and/or <code className="text-xs">GEMINI_API_KEY</code>{" "}
                to generate, and <code className="text-xs">APP_PASSWORD</code> to protect your API usage.
              </>
            )}
          </div>
        ) : null}
        <Outlet />
      </div>
    </div>
  );
}
