/**
 * Dedicated ThreadsPage for viewing, filtering, archiving/restoring, and deleting
 * previous chat threads as main page content (tabbed by Active vs Archived),
 * replacing the previous slide-over drawer on ChatPage.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { IconArchive, IconArchiveOff, IconMessage, IconPlus, IconTrash } from "@tabler/icons-react";
import { ConfirmDeleteModal } from "../components/ConfirmDeleteModal";
import { useTabParam } from "../hooks/useTabParam";

type Thread = {
  id: string;
  title: string;
  updated: string;
  archived: boolean;
  thumbnailUrl?: string | null;
};

/**
 * Formats an ISO timestamp into a concise relative string for recent threads
 * or a locale date string for older ones.
 */
function displayUpdated(value: string) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 60_000) return "Just now";
  if (elapsed < 60 * 60_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < 24 * 60 * 60_000) return `${Math.floor(elapsed / (60 * 60_000))}h ago`;
  return new Date(timestamp).toLocaleDateString();
}

export function ThreadsPage() {
  const navigate = useNavigate();
  const [threads, setThreads] = useState<Thread[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Active vs Archived lives in `?tab=` so a refresh restores the open list.
  const [tab, setTab] = useTabParam(["active", "archived"], "active");
  const [deleteTarget, setDeleteTarget] = useState<Thread | null>(null);
  const [deletingThread, setDeletingThread] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  // Latest archive intent and a per-thread queue. Rapid clicks send the final
  // value in order instead of letting an older response win.
  const archiveDesiredRef = useRef(new Map<string, boolean>());
  const archiveQueueRef = useRef(new Map<string, Promise<void>>());
  const deleteLockRef = useRef(false);

  // Load all threads (both active and archived) from the server.
  const loadThreads = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/chats");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load threads.");
      setThreads(Array.isArray(data.threads) ? data.threads : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load threads.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  // Toggle a thread's archived status and notify the global sidebar to refresh.
  function toggleArchive(id: string, archived: boolean) {
    archiveDesiredRef.current.set(id, archived);
    setThreads((prev) => prev.map((t) => (t.id === id ? { ...t, archived } : t)));
    const previous = archiveQueueRef.current.get(id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => sendArchive(id));
    archiveQueueRef.current.set(id, run);
  }

  async function sendArchive(id: string) {
    const archived = archiveDesiredRef.current.get(id);
    if (archived === undefined) return;
    archiveDesiredRef.current.delete(id);
    try {
      const response = await fetch(`/api/chats/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Could not update thread.");
      }
      if (archiveDesiredRef.current.has(id)) {
        await sendArchive(id);
        return;
      }
      window.dispatchEvent(new Event("chats-updated"));
    } catch (err) {
      if (archiveDesiredRef.current.has(id)) return;
      setThreads((prev) => prev.map((t) => (t.id === id ? { ...t, archived: !archived } : t)));
      setError(err instanceof Error ? err.message : "Could not update thread.");
    }
  }

  // Delete a thread with the user's explicit image-retention choice.
  async function deleteThread(id: string, deleteImages: boolean) {
    if (deleteLockRef.current) return;
    deleteLockRef.current = true;
    setDeletingThread(true);
    setDeleteError("");
    try {
      const response = await fetch(`/api/chats/${id}?deleteImages=${deleteImages}`, {
        method: "DELETE",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not delete this chat.");
      setThreads((prev) => prev.filter((thread) => thread.id !== id));
      setDeleteTarget(null);
      window.dispatchEvent(new Event("chats-updated"));
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not delete this chat.");
    } finally {
      deleteLockRef.current = false;
      setDeletingThread(false);
    }
  }

  const visibleThreads = threads.filter((t) => (tab === "archived" ? t.archived : !t.archived));

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6 sm:px-8 sm:py-8">
      <div className="mx-auto w-full max-w-3xl">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line pb-5">
          <div>
            <h1 className="font-serif text-3xl tracking-tight">All threads</h1>
            <p className="mt-1 text-sm text-ink-muted">
              Browse, resume, archive, or delete your previous conversations.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate(`/chat?new=${Date.now()}`)}
            className="btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm"
          >
            <IconPlus size={16} stroke={1.75} />
            New chat
          </button>
        </div>

        <div className="mt-5 flex gap-2">
          {(["active", "archived"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`rounded-full px-3.5 py-1.5 text-sm capitalize transition ${
                tab === t ? "bg-ink text-on-ink" : "text-ink-muted hover:bg-raised hover:text-ink"
              }`}
            >
              {t} chats
            </button>
          ))}
        </div>

        {error && (
          <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        <div className="mt-5 space-y-3">
          {loading ? (
            <p className="py-12 text-center text-sm text-ink-muted">Loading threads…</p>
          ) : visibleThreads.length === 0 ? (
            <div className="rounded-2xl border border-line bg-raised px-6 py-12 text-center">
              <IconMessage size={24} stroke={1.5} className="mx-auto text-ink-muted" />
              <p className="mt-2 text-sm text-ink-muted">
                {tab === "active" ? "No active threads yet." : "No archived threads yet."}
              </p>
            </div>
          ) : (
            visibleThreads.map((t) => (
              <div
                key={t.id}
                className="flex items-center gap-3 rounded-2xl border border-line bg-raised px-4 py-3.5 transition hover:border-ink/20"
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  onClick={() => navigate(`/chat?thread=${encodeURIComponent(t.id)}`)}
                >
                  {/* 64x64 (h-16 w-16) 1:1 thumbnail cropped with object-cover for any aspect ratio. */}
                  <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-line bg-paper">
                    {t.thumbnailUrl ? (
                      <img
                        src={t.thumbnailUrl}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <IconMessage size={18} stroke={1.5} className="text-ink-muted" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium leading-snug" title={t.title}>
                      {t.title}
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-muted">{displayUpdated(t.updated)}</div>
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-2 border-l border-line pl-3">
                  <button
                    type="button"
                    onClick={() => void toggleArchive(t.id, !t.archived)}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs text-indigo hover:bg-paper dark:text-indigo-300 dark:hover:bg-paper-2"
                  >
                    {t.archived ? (
                      <IconArchiveOff size={14} stroke={1.75} />
                    ) : (
                      <IconArchive size={14} stroke={1.75} />
                    )}
                    {t.archived ? "Restore" : "Archive"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDeleteError("");
                      setDeleteTarget(t);
                    }}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs text-red-600 hover:bg-red-50"
                    aria-label={`Delete ${t.title}`}
                  >
                    <IconTrash size={14} stroke={1.75} />
                    Delete
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {deleteTarget && (
        <ConfirmDeleteModal
          title={`Delete “${deleteTarget.title}”?`}
          description="This removes the thread and its messages. Generated images stay in the gallery."
          pending={deletingThread}
          error={deleteError}
          onCancel={() => {
            if (deletingThread) return;
            setDeleteError("");
            setDeleteTarget(null);
          }}
          onConfirm={() => void deleteThread(deleteTarget.id, false)}
        />
      )}
    </div>
  );
}
