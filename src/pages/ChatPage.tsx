import {
  IconArchive,
  IconArchiveOff,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconCpu,
  IconDownload,
  IconLoader2,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconRectangle,
  IconRectangleVertical,
  IconSend,
  IconSquare,
  IconSquareCheckFilled,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useConfig } from "../config";
import { deleteGalleryImages, imageIdFromUrl } from "../catalog/deleteImages";
import { downloadImage } from "../catalog/downloadImage";
import { ConfirmDeleteModal } from "../components/ConfirmDeleteModal";
import { DEFAULT_MODEL_IDS, MODELS } from "../catalog/models";
import {
  commitSurveyForkBranch,
  forkNavigation,
  prepareSurveyFork,
  stepSurveyBranch,
  surveyAnswersFromMessages,
  syncActiveBranchContinuation,
} from "../chat/forking";
import type { Message, Orientation, Stage } from "../chat/types";
import { deriveWorkflowFromMessages } from "../chat/workflow";
type SurveyRequest = {
  subject: string;
  revisionText: string;
  answers: { question: string; answer: string }[];
  index: number;
};
type OptimizeRequest = {
  idea: string;
  orientation: Orientation;
  answers: { question: string; answer: string }[];
  revision: string;
};
type Thread = {
  id: string;
  title: string;
  archived: boolean;
  updated: string;
  imageCount?: number;
};

// Snapshot of the active conversation used to queue autosaves. Copied when a
// save is enqueued so a later render cannot change a request already in line.
type ChatSnapshot = {
  id: string;
  loadedThreadId: string | null;
  title: string;
  archived: boolean;
  orientation: Orientation | null;
  surveyLength: number;
  idea: string;
  revision: string;
  messages: Message[];
  dirty: boolean;
};

export function ChatPage() {
  const { models } = useConfig();
  const location = useLocation();
  const navigate = useNavigate();
  const handledRouteRef = useRef("");
  const conversationScrollRef = useRef<HTMLDivElement>(null);
  const lastScrolledThreadRef = useRef<string | null>(null);
  const skipNextAutoScrollRef = useRef(false);
  // Keep server-backed thread summaries separate from the active conversation:
  // the summary list powers navigation, while messages and workflow state are
  // loaded only for the currently selected thread.
  const [threads, setThreads] = useState<Thread[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loadedThreadId, setLoadedThreadId] = useState<string | null>(null);
  const skipNextSaveRef = useRef(false);
  // Serializes chat writes so a slow save cannot finish after a newer snapshot.
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const saveSeqRef = useRef(0);
  const threadsRef = useRef(threads);
  const deletedThreadIdsRef = useRef(new Set<string>());
  const snapshotRef = useRef<ChatSnapshot | null>(null);
  const flushSaveRef = useRef<() => void>(() => {});
  // Bumped when the user leaves the conversation so in-flight AI results
  // are written back to the thread they started on, not the one now on screen.
  const flowEpochRef = useRef(0);
  const loadEpochRef = useRef(0);
  const actionLockRef = useRef(false);
  const creatingThreadRef = useRef<Promise<Thread | null> | null>(null);
  threadsRef.current = threads;
  const [threadError, setThreadError] = useState("");
  const [stage, setStage] = useState<Stage>("idle");
  const [orientation, setOrientation] = useState<Orientation | null>(null);
  const [surveyLength, setSurveyLength] = useState(3);
  const [surveyError, setSurveyError] = useState("");
  const [surveyRetry, setSurveyRetry] = useState<SurveyRequest | null>(null);
  const [optimizationError, setOptimizationError] = useState("");
  const [optimizationRetry, setOptimizationRetry] = useState<OptimizeRequest | null>(null);
  const [generationRetry, setGenerationRetry] = useState<{
    promptId: string;
    modelIds: string[];
  } | null>(null);
  const [composerError, setComposerError] = useState("");
  const [composer, setComposer] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [idea, setIdea] = useState("");
  const [revision, setRevision] = useState("");
  // Restore the user's most recently selected models across reloads and new threads,
  // falling back to DEFAULT_MODEL_IDS when no valid selection is stored.
  const [selectedModels, setSelectedModels] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem("chat:selectedModels");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.every((id) => typeof id === "string") && parsed.length > 0) {
          return parsed.slice(0, 4);
        }
      }
    } catch {
      // Ignore storage errors (e.g., private browsing or malformed JSON).
    }
    return [...DEFAULT_MODEL_IDS];
  });
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [showModels, setShowModels] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Thread | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [deletingThread, setDeletingThread] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [deletingImageId, setDeletingImageId] = useState<string | null>(null);
  const [imageDeleteError, setImageDeleteError] = useState("");
  /** Tracks the chat message image (messageId + index) awaiting UI delete confirmation. */
  const [pendingImageDelete, setPendingImageDelete] = useState<{
    messageId: string;
    index: number;
  } | null>(null);

  useEffect(() => {
    // Persist non-empty model selections so new threads and reloads keep the user's
    // most recent choice instead of resetting to DEFAULT_MODEL_IDS.
    if (selectedModels.length === 0) return;
    try {
      window.localStorage.setItem("chat:selectedModels", JSON.stringify(selectedModels));
    } catch {
      // Ignore storage quota or access errors.
    }
  }, [selectedModels]);

  useEffect(() => {
    // Reconcile defaults with the server's provider-filtered model catalog,
    // preserving valid user selections and filling from the preferred models.
    const available = new Set<string>(models.map((m) => m.id));
    setSelectedModels((prev) => {
      const keep = prev.filter((id) => available.has(id));
      if (keep.length) return keep;
      const preferred = DEFAULT_MODEL_IDS.filter((id) => available.has(id));
      return preferred.length ? preferred : models.slice(0, 2).map((m) => m.id);
    });
  }, [models]);

  useEffect(() => {
    // Load summaries once; opening a thread fetches its larger message history
    // on demand so the initial sidebar request stays lightweight. Merge with
    // anything created while this request was in flight so a new chat is not
    // wiped by a stale list response.
    let cancelled = false;
    fetch("/api/chats")
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load chat history.");
        if (cancelled) return;
        setThreads((prev) => {
          const incoming = Array.isArray(data.threads) ? (data.threads as Thread[]) : [];
          if (prev.length === 0) return incoming;
          const byId = new Map(incoming.map((thread) => [thread.id, thread]));
          for (const thread of prev) {
            const loaded = byId.get(thread.id);
            byId.set(
              thread.id,
              loaded
                ? { ...loaded, ...thread, imageCount: thread.imageCount ?? loaded.imageCount }
                : thread
            );
          }
          return [...byId.values()].sort(
            (a, b) => new Date(b.updated).getTime() - new Date(a.updated).getTime()
          );
        });
      })
      .catch((error) => {
        if (!cancelled) setThreadError(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    // Sidebar links encode navigation intent in the URL so chat links are
    // bookmarkable and can be opened from any page. The ref prevents changes to
    // the thread list from replaying the same selection or creating duplicates.
    const params = new URLSearchParams(location.search);
    const newChatKey = params.get("new");
    if (newChatKey) {
      const key = `new:${newChatKey}`;
      if (handledRouteRef.current !== key) {
        handledRouteRef.current = key;
        void startNewChat();
      }
      return;
    }

    const threadId = params.get("thread");
    const key = threadId ? `thread:${threadId}` : "";
    if (
      threadId &&
      threads.some((thread) => thread.id === threadId) &&
      handledRouteRef.current !== key
    ) {
      handledRouteRef.current = key;
      void selectThread(threadId);
    }
  }, [location.search, threads]);

  useEffect(() => {
    // Let AppShell refresh its global recent list when local thread summaries
    // change, without coupling shell state to this page's conversation state.
    window.dispatchEvent(new Event("chats-updated"));
  }, [threads]);

  useLayoutEffect(() => {
    const conversation = conversationScrollRef.current;
    if (!conversation) return;

    // Snap immediately to the bottom before paint when a thread first loads
    // (on initial entry, login, refresh, or thread switch) so the user never
    // sees the thread start at the top and animate downward.
    if (loadedThreadId && lastScrolledThreadRef.current !== loadedThreadId) {
      lastScrolledThreadRef.current = loadedThreadId;
      conversation.scrollTop = conversation.scrollHeight;
      return;
    }

    // Preserve the user's current scroll position when switching between
    // saved survey branches so the viewport does not jump to the bottom.
    if (skipNextAutoScrollRef.current) {
      skipNextAutoScrollRef.current = false;
      return;
    }

    // Keep the newest user or assistant activity visible as messages are
    // appended, including async AI replies and generated image results.
    conversation.scrollTo({
      top: conversation.scrollHeight,
      behavior: "smooth",
    });
  }, [loadedThreadId, messages]);

  useEffect(() => {
    if (!lightboxUrl) return;
    // Allow dismissing the full-screen image preview with Escape.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLightboxUrl(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxUrl]);

  const activeThread = threads.find((t) => t.id === activeId);
  // Survey length and orientation belong on one setup step so choosing one option
  // never advances past the other or leaves the workflow without a valid orientation.
  const needsSetup =
  (stage === "idle" && !activeId) || stage === "orientation";

  snapshotRef.current = {
    id: activeId ?? "",
    loadedThreadId,
    title: activeThread?.title ?? "New chat",
    archived: activeThread?.archived ?? false,
    orientation,
    surveyLength,
    idea,
    revision,
    messages,
    dirty:
      snapshotRef.current?.id === (activeId ?? "") &&
      snapshotRef.current.loadedThreadId === loadedThreadId
        ? snapshotRef.current.dirty
        : false,
  };

  function updateThread(id: string, patch: Partial<Thread>) {
    const next = threadsRef.current.map((thread) => (thread.id === id ? { ...thread, ...patch } : thread));
    threadsRef.current = next;
    setThreads(next);
  }

  function enqueueSave(snapshot: ChatSnapshot) {
    if (!snapshot.id || deletedThreadIdsRef.current.has(snapshot.id)) return;
    const seq = ++saveSeqRef.current;
    const payload = { ...snapshot, messages: snapshot.messages };
    // Chain onto the previous write. The request body is sent only when this
    // turn runs, and the title is read then, so an older PUT cannot finish
    // after a newer one or overwrite a title that arrived while it waited.
    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (deletedThreadIdsRef.current.has(payload.id)) return;
        const latest = threadsRef.current.find((thread) => thread.id === payload.id);
        try {
          const response = await fetch(`/api/chats/${payload.id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: latest?.title ?? payload.title,
              archived: latest?.archived ?? payload.archived,
              orientation: payload.orientation,
              surveyLength: payload.surveyLength,
              idea: payload.idea,
              revision: payload.revision,
              messages: syncActiveBranchContinuation(payload.messages),
            }),
          });
          const data = await response.json().catch(() => ({}));
          if (deletedThreadIdsRef.current.has(payload.id)) return;
          if (!response.ok) throw new Error(data.error || "Could not save this chat.");
          if (data.updated) {
            updateThread(payload.id, { updated: data.updated });
            setThreads((prev) =>
              [...prev].sort((a, b) => new Date(b.updated).getTime() - new Date(a.updated).getTime())
            );
          }
          if (seq === saveSeqRef.current) setThreadError("");
          window.dispatchEvent(new Event("chats-updated"));
        } catch (error) {
          if (deletedThreadIdsRef.current.has(payload.id) || seq !== saveSeqRef.current) return;
          setThreadError(errorMessage(error));
        }
      });
  }

  function enqueueTitlePatch(id: string) {
    const seq = ++saveSeqRef.current;
    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (deletedThreadIdsRef.current.has(id)) return;
        const title = threadsRef.current.find((thread) => thread.id === id)?.title;
        if (!title) return;
        try {
          const response = await fetch(`/api/chats/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title }),
          });
          if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.error || "Could not rename this chat.");
          }
          if (seq === saveSeqRef.current) setThreadError("");
          window.dispatchEvent(new Event("chats-updated"));
        } catch (error) {
          if (deletedThreadIdsRef.current.has(id) || seq !== saveSeqRef.current) return;
          setThreadError(errorMessage(error));
        }
      });
  }

  function flushDirtySnapshot() {
    const snap = snapshotRef.current;
    if (!snap?.dirty || !snap.id || snap.loadedThreadId !== snap.id) return;
    snap.dirty = false;
    enqueueSave(snap);
  }
  flushSaveRef.current = flushDirtySnapshot;

  function publishMessages(
    epoch: number,
    threadId: string | null,
    nextMessages: Message[],
    nextStage?: Stage,
    fields?: { idea?: string; revision?: string }
  ) {
    if (epoch === flowEpochRef.current) {
      setMessages(nextMessages);
      if (fields?.idea !== undefined) setIdea(fields.idea);
      if (fields?.revision !== undefined) setRevision(fields.revision);
      if (nextStage) setStage(nextStage);
      return;
    }
    // The user moved to another thread while this request was running.
    // Persist the finished transcript onto the original thread.
    if (!threadId) return;
    const snap = snapshotRef.current;
    const listed = threadsRef.current.find((thread) => thread.id === threadId);
    const sameThread = snap?.id === threadId;
    enqueueSave({
      id: threadId,
      loadedThreadId: threadId,
      title: listed?.title ?? (sameThread ? snap.title : "New chat"),
      archived: listed?.archived ?? false,
      orientation: sameThread ? snap.orientation : orientation,
      surveyLength: sameThread ? snap.surveyLength : surveyLength,
      idea: fields?.idea ?? (sameThread ? snap.idea : idea),
      revision: fields?.revision ?? (sameThread ? snap.revision : revision),
      messages: nextMessages,
      dirty: false,
    });
  }

  function completeSetup() {
    if (!isOrientation(orientation)) return;
    setComposerError("");
    setSurveyError("");
    setStage("chatting");
    if (messages.length === 0) {
      setMessages([
        {
          id: uid(),
          role: "assistant",
          text: `Orientation set to ${orientation}. Tell me what you want an image of — then I’ll survey you (${surveyLength} questions).`,
        },
      ]);
    }
  }

  useEffect(() => {
    if (!activeId || loadedThreadId !== activeId || !activeThread) return;
    // Skip the autosave that would otherwise fire immediately after hydrating
    // a thread from GET /api/chats/:id. Depend on title and archived, not the
    // thread object: applying the saved timestamp must not schedule another save.
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      if (snapshotRef.current) snapshotRef.current.dirty = false;
      return;
    }
    if (snapshotRef.current) snapshotRef.current.dirty = true;
    const timeout = window.setTimeout(() => flushSaveRef.current(), 250);
    return () => window.clearTimeout(timeout);
  }, [activeId, loadedThreadId, activeThread?.title, activeThread?.archived, orientation, surveyLength, idea, revision, messages]);

  useEffect(() => {
    // Flush a pending edit when leaving the page so the debounce window is
    // not dropped on navigation.
    return () => flushSaveRef.current();
  }, []);

  const aspect = useMemo(() => {
    if (orientation === "landscape") return "aspect-[3/2]";
    if (orientation === "portrait") return "aspect-[2/3]";
    return "aspect-square";
  }, [orientation]);

  function startNewChat() {
    // Lazy-create threads: reset local state to a blank chat without hitting
    // POST /api/chats until the user actually sends their first message.
    // Bump the epoch first so a survey or generation still in flight cannot
    // write its result into this blank conversation.
    flowEpochRef.current += 1;
    loadEpochRef.current += 1;
    flushSaveRef.current();
    setThreadError("");
    setActiveId(null);
    setLoadedThreadId(null);
    setMessages([]);
    setOrientation(null);
    setIdea("");
    setRevision("");
    setStage("orientation");
    setComposer("");
  }

  async function ensureThread(): Promise<Thread | null> {
    if (activeThread) return activeThread;
    // Share one creation request across double-submits. The second call would
    // otherwise still see a null active thread until React re-renders.
    if (creatingThreadRef.current) return creatingThreadRef.current;
    const epoch = flowEpochRef.current;
    const pending = (async () => {
      try {
        const response = await fetch("/api/chats", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ surveyLength }),
        });
        const thread = await response.json();
        if (!response.ok) throw new Error(thread.error || "Could not create a chat.");
        if (epoch !== flowEpochRef.current) return null;
        const next = [thread as Thread, ...threadsRef.current.filter((item) => item.id !== thread.id)];
        threadsRef.current = next;
        setThreads(next);
        setActiveId(thread.id);
        setLoadedThreadId(thread.id);
        return thread as Thread;
      } catch (error) {
        setThreadError(errorMessage(error));
        return null;
      } finally {
        creatingThreadRef.current = null;
      }
    })();
    creatingThreadRef.current = pending;
    return pending;
  }

  async function selectThread(threadId: string) {
    // Restore both persisted messages and derived workflow state. Deriving the
    // current stage from unanswered surveys/prompts lets users resume midway.
    // Wait for queued saves of the previous thread so a reload cannot fetch
    // a snapshot that an in-flight save is about to replace.
    flowEpochRef.current += 1;
    const epoch = flowEpochRef.current;
    const loadEpoch = ++loadEpochRef.current;
    flushSaveRef.current();
    setThreadError("");
    setLoadedThreadId(null);
    setStage("thinking");
    try {
      await saveQueueRef.current;
      if (epoch !== flowEpochRef.current || loadEpoch !== loadEpochRef.current) return;
      const response = await fetch(`/api/chats/${threadId}`);
      const thread = await response.json();
      if (epoch !== flowEpochRef.current || loadEpoch !== loadEpochRef.current) return;
      if (!response.ok) throw new Error(thread.error || "Could not load this chat.");
      const restoredMessages = (thread.messages ?? []) as Message[];
      const workflow = deriveWorkflowFromMessages(restoredMessages, thread.orientation);
      updateThread(thread.id, thread);
      skipNextSaveRef.current = true;
      setActiveId(thread.id);
      setLoadedThreadId(thread.id);
      setMessages(restoredMessages);
      setOrientation(thread.orientation);
      setSurveyLength(thread.surveyLength ?? 3);
      setIdea(thread.idea?.trim() ? thread.idea : workflow.idea);
      setRevision(thread.revision?.trim() ? thread.revision : workflow.revision);
      setComposer("");
      setStage(workflow.stage);
    } catch (error) {
      if (loadEpoch !== loadEpochRef.current) return;
      setStage("idle");
      setThreadError(errorMessage(error));
    }
  }

  function renameThread(id: string, title: string) {
    // Renames are optimistic: autosave persists the updated summary shortly
    // after this state change, keeping the title responsive while typing.
    updateThread(id, { title });
  }

  async function generateThreadTitle(id: string, ideaText: string, fallbackTitle: string) {
    // Resolve the AI title asynchronously so survey preparation is not blocked.
    // Only replace the temporary title if the user has not renamed the thread
    // while this request was in flight.
    try {
      const response = await fetch("/api/chats/title", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idea: ideaText }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not name this chat.");
      const title = typeof data.title === "string" ? data.title.trim() : "";
      if (!title) return;
      const current = threadsRef.current.find((thread) => thread.id === id);
      if (!current || current.title !== fallbackTitle) return;
      updateThread(id, { title });
      // Patch the title on the save queue so it still lands if the user has
      // already left this thread, without replacing the message snapshot.
      enqueueTitlePatch(id);
    } catch {
      // The readable fallback title remains if the text provider is unavailable.
    }
  }

  function archiveThread(id: string, archived: boolean) {
    // Archive state stays in the same autosave path as other thread metadata,
    // and archived chats remain available in the All Threads drawer.
    updateThread(id, { archived });
  }

  function resolveMessageImageId(message: Extract<Message, { role: "images" }>, index: number) {
    return message.imageIds?.[index] ?? imageIdFromUrl(message.urls[index] ?? "");
  }

  function requestDeleteChatImage(messageId: string, index: number) {
    setImageDeleteError("");
    setPendingImageDelete({ messageId, index });
  }

  async function deleteChatImage(messageId: string, index: number) {
    const target = messages.find(
      (message): message is Extract<Message, { role: "images" }> =>
        message.id === messageId && message.role === "images"
    );
    if (!target) return;
    const imageId = resolveMessageImageId(target, index);
    if (!imageId) {
      setImageDeleteError("This image can’t be deleted because its id is missing.");
      return;
    }
    const removedUrl = target.urls[index];
    const epoch = flowEpochRef.current;
    setDeletingImageId(imageId);
    setImageDeleteError("");
    try {
      await deleteGalleryImages([imageId]);
      // Ignore the result if the user opened another thread while it deleted.
      if (epoch !== flowEpochRef.current) return;
      setMessages((prev) =>
        prev.flatMap((message) => {
          if (message.id !== messageId || message.role !== "images") return [message];
          const urls = message.urls.filter((_, i) => i !== index);
          const models = message.models.filter((_, i) => i !== index);
          const imageIds = message.imageIds?.filter((_, i) => i !== index);
          if (!urls.length) return [];
          return [{ ...message, urls, models, ...(imageIds ? { imageIds } : {}) }];
        })
      );
      if (lightboxUrl === removedUrl) setLightboxUrl(null);
      setPendingImageDelete(null);
    } catch (error) {
      if (epoch !== flowEpochRef.current) return;
      setImageDeleteError(errorMessage(error));
    } finally {
      setDeletingImageId(null);
    }
  }

  async function deleteThread(id: string, deleteImages: boolean) {
    // The modal supplies the user's explicit image-retention choice; the server
    // applies it transactionally before this page removes the thread locally.
    // Ignore queued saves for this id so they cannot recreate it or surface a
    // 404 after a successful delete.
    deletedThreadIdsRef.current.add(id);
    if (activeId === id) {
      flowEpochRef.current += 1;
      loadEpochRef.current += 1;
    }
    setDeletingThread(true);
    setDeleteError("");
    try {
      const response = await fetch(
        `/api/chats/${id}?deleteImages=${deleteImages}`,
        { method: "DELETE" }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not delete this chat.");
      const nextThreads = threadsRef.current.filter((thread) => thread.id !== id);
      threadsRef.current = nextThreads;
      setThreads(nextThreads);
      if (activeId === id) {
        setActiveId(null);
        setLoadedThreadId(null);
        setMessages([]);
        setOrientation(null);
        setIdea("");
        setRevision("");
        setStage("idle");
        handledRouteRef.current = "";
        navigate("/chat", { replace: true });
      }
      setDeleteTarget(null);
      window.dispatchEvent(new Event("chats-updated"));
    } catch (error) {
      deletedThreadIdsRef.current.delete(id);
      setDeleteError(errorMessage(error));
    } finally {
      setDeletingThread(false);
    }
  }

  function toggleModel(id: string) {
    setSelectedModels((prev) => {
      if (prev.includes(id)) return prev.filter((m) => m !== id);
      if (prev.length >= 4) return prev;
      return [...prev, id];
    });
  }

  async function sendIdea() {
    // Route the composer text according to workflow stage: it starts a survey
    // or becomes a revision, while survey answers and prompt approval use their
    // dedicated controls below. The lock closes the gap before React disables
    // the button, so a double Enter cannot create two threads.
    if (actionLockRef.current) return;
    const text = composer.trim();
    if (needsSetup || stage === "thinking" || stage === "generating") return;
    if (!text) {
      setComposerError("Enter an idea or revision before sending.");
      return;
    }
    if ((stage === "idle" || stage === "chatting" || stage === "results" || stage === "prompt") &&
      !isOrientation(orientation)) {
      setComposerError("Choose an image orientation before starting the survey.");
      setStage("orientation");
      return;
    }
    actionLockRef.current = true;
    const epoch = flowEpochRef.current;
    setComposerError("");
    setSurveyError("");
    setSurveyRetry(null);
    setOptimizationError("");
    setOptimizationRetry(null);
    const userMsg: Message = { id: uid(), role: "user", text };
    const next: Message[] = [...messages, userMsg];

    try {
      if (stage === "idle" || stage === "chatting") {
        const thread = await ensureThread();
        if (epoch !== flowEpochRef.current || !thread) return;
        if (thread.title === "New chat") {
          const fallbackTitle = text.split(/\s+/).slice(0, 5).join(" ");
          renameThread(thread.id, fallbackTitle);
          void generateThreadTitle(thread.id, text, fallbackTitle);
        }
        if (await askSurveyQuestion(text, "", [], 0, next, thread.id, { idea: text, revision: "" }, epoch)) {
          if (epoch === flowEpochRef.current) setComposer("");
        }
        return;
      }

      if (stage === "results" || stage === "prompt") {
        if (await askSurveyQuestion(idea, text, [], 0, next, activeId, { idea, revision: text }, epoch)) {
          if (epoch === flowEpochRef.current) setComposer("");
        }
        return;
      }

      publishMessages(epoch, activeId, next);
      if (epoch === flowEpochRef.current) setComposer("");
    } finally {
      actionLockRef.current = false;
    }
  }

  async function askSurveyQuestion(
    subject: string,
    revisionText: string,
    answers: { question: string; answer: string }[],
    index: number,
    baseMessages: Message[] = messages,
    threadId: string | null = activeId,
    fields?: { idea?: string; revision?: string },
    epoch: number = flowEpochRef.current
  ): Promise<boolean> {
    // Insert a temporary assistant message so the user gets immediate feedback
    // while the selected text provider prepares a context-aware question.
    // Messages are built from the caller's array, not from setState, so a
    // thread switch during the request cannot mix this result into another chat.
    const request: SurveyRequest = { subject, revisionText, answers, index };
    if (!isOrientation(orientation)) {
      if (epoch === flowEpochRef.current) {
        setSurveyRetry(request);
        setSurveyError("Choose an image orientation before preparing the survey.");
        setStage("orientation");
      }
      return false;
    }
    const isRevision = Boolean(revisionText.trim());
    const maxQuestions = isRevision ? 2 : surveyLength;
    const loadingId = uid();
    const loadingText =
      index === 0
        ? isRevision
          ? "Reviewing your revision…"
          : "Preparing your survey…"
        : "Choosing the next question…";
    const withLoading: Message[] = [
      ...baseMessages,
      { id: loadingId, role: "assistant", text: loadingText },
    ];
    if (epoch === flowEpochRef.current) {
      setSurveyError("");
      setSurveyRetry(null);
    }
    publishMessages(epoch, threadId, withLoading, "thinking", fields);
    try {
      const response = await fetch("/api/chat/survey", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idea: subject,
          orientation,
          answers,
          questionNumber: index + 1,
          totalQuestions: maxQuestions,
          revision: revisionText,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not prepare the survey.");
      const withoutLoading = withLoading.filter((message) => message.id !== loadingId);
      if (isRevision && data.done) {
        publishMessages(epoch, threadId, withoutLoading, "thinking", fields);
        await prepareOptimizedPrompt(
          { idea: subject, orientation, answers, revision: revisionText },
          withoutLoading,
          threadId,
          fields,
          epoch
        );
        return true;
      }
      const nextMessages: Message[] = [
        ...withoutLoading,
        ...(index === 0
          ? [
              {
                id: uid(),
                role: "assistant" as const,
                text: isRevision
                  ? "Got it — I have a quick clarifying question about your revision:"
                  : `Great — I’ll ask ${surveyLength} questions tailored to your idea. First one:`,
              },
            ]
          : []),
        { id: uid(), role: "survey", question: data.question, options: data.options },
      ];
      publishMessages(epoch, threadId, nextMessages, "survey", fields);
      if (epoch === flowEpochRef.current) setSurveyRetry(null);
      return true;
    } catch (error) {
      const failure: Message[] = [
        ...withLoading.filter((message) => message.id !== loadingId),
        {
          id: uid(),
          role: "assistant",
          text: "I couldn’t prepare the survey. Check the message below and retry when you’re ready.",
        },
      ];
      publishMessages(epoch, threadId, failure, "chatting", fields);
      if (epoch === flowEpochRef.current) {
        setSurveyRetry(request);
        setSurveyError(errorMessage(error));
      }
      return false;
    }
  }

  function retrySurvey() {
    if (!surveyRetry || stage === "thinking" || actionLockRef.current) return;
    actionLockRef.current = true;
    const request = surveyRetry;
    void askSurveyQuestion(
      request.subject,
      request.revisionText,
      request.answers,
      request.index
    ).then((succeeded) => {
      // Preserve edits made after failure; only clear the exact submitted prompt
      // once its retry succeeds.
      const submittedText = request.revisionText || request.subject;
      if (succeeded && composer.trim() === submittedText.trim()) setComposer("");
    }).finally(() => {
      actionLockRef.current = false;
    });
  }

  async function prepareOptimizedPrompt(
    request: OptimizeRequest,
    baseMessages: Message[] = messages,
    threadId: string | null = activeId,
    fields?: { idea?: string; revision?: string },
    epoch: number = flowEpochRef.current
  ) {
    const loadingId = uid();
    const withLoading: Message[] = [
      ...baseMessages,
      { id: loadingId, role: "assistant", text: "Writing your optimized prompt…" },
    ];
    if (epoch === flowEpochRef.current) setOptimizationError("");
    publishMessages(epoch, threadId, withLoading, "thinking", fields);
    try {
      const response = await fetch("/api/prompts/optimize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not optimize the prompt.");
      publishMessages(
        epoch,
        threadId,
        [
          ...withLoading.filter((message) => message.id !== loadingId),
          { id: uid(), role: "assistant", text: "Here’s the prompt I’ll send. You approve it — you don’t edit it in chat mode." },
          { id: uid(), role: "prompt", text: data.prompt },
        ],
        "prompt",
        fields
      );
      if (epoch === flowEpochRef.current) setOptimizationRetry(null);
    } catch (error) {
      publishMessages(
        epoch,
        threadId,
        [
          ...withLoading.filter((message) => message.id !== loadingId),
          { id: uid(), role: "assistant", text: "I couldn’t write the optimized prompt. Retry from below when you’re ready." },
        ],
        "chatting",
        fields
      );
      if (epoch === flowEpochRef.current) {
        setOptimizationRetry(request);
        setOptimizationError(errorMessage(error));
      }
    }
  }

  function retryOptimization() {
    if (!optimizationRetry || stage === "thinking" || actionLockRef.current) return;
    actionLockRef.current = true;
    void prepareOptimizedPrompt(optimizationRetry).finally(() => {
      actionLockRef.current = false;
    });
  }

  function applyMessagePath(nextMessages: Message[]) {
    const workflow = deriveWorkflowFromMessages(nextMessages, orientation);
    setMessages(nextMessages);
    setIdea(workflow.idea);
    setRevision(workflow.revision);
    setStage(workflow.stage);
    setGenerationRetry(null);
    setSurveyError("");
    setOptimizationError("");
  }

  function changeSurveyBranch(messageId: string, direction: -1 | 1) {
    if (actionLockRef.current || stage === "thinking" || stage === "generating") return;
    const next = stepSurveyBranch(messages, messageId, direction);
    if (!next) return;
    skipNextAutoScrollRef.current = true;
    applyMessagePath(next);
  }

  async function answerSurvey(messageId: string, answer: string) {
    // Record the answer before asking for the next question. At the configured
    // final question, replace the survey loop with a prompt awaiting approval.
    // Picking a different option on an answered survey forks the path and keeps
    // the previous continuation in branch storage on that survey message.
    if (actionLockRef.current) return;
    const survey = messages.find((m) => m.id === messageId && m.role === "survey");
    if (!survey || survey.role !== "survey" || stage === "thinking" || stage === "generating") {
      return;
    }

    let workingMessages = messages;

    if (survey.answered) {
      if (survey.answered === answer) return;
      const forked = prepareSurveyFork(messages, messageId, answer);
      if (!forked) return;
      const switched = forked.find((m) => m.id === messageId && m.role === "survey");
      if (switched?.role === "survey" && switched.answered === answer) {
        skipNextAutoScrollRef.current = true;
        applyMessagePath(forked);
        return;
      }
      workingMessages = forked;
    } else if (stage !== "survey") {
      return;
    }

    actionLockRef.current = true;
    const epoch = flowEpochRef.current;
    try {
      const activeSurvey = workingMessages.find((m) => m.id === messageId && m.role === "survey");
      if (!activeSurvey || activeSurvey.role !== "survey") return;

      const pathContext = deriveWorkflowFromMessages(workingMessages, orientation);
      const answersBefore = surveyAnswersFromMessages(workingMessages);
      const answers = [...answersBefore, { question: activeSurvey.question, answer }];

      workingMessages = workingMessages.map((m) =>
        m.id === messageId && m.role === "survey" ? { ...m, answered: answer } : m
      );
      workingMessages = [...workingMessages, { id: uid(), role: "user", text: answer }];
      // Commit the fork before the network call so a failed follow-up still has
      // a real active branch. Leaving the index past the end of branches drops
      // the new tail the next time that survey is restored.
      const forkedSurvey = workingMessages.find((m) => m.id === messageId && m.role === "survey");
      if (forkedSurvey?.role === "survey" && forkedSurvey.branches?.length) {
        workingMessages = commitSurveyForkBranch(workingMessages, messageId, answer);
      }
      const fields = { idea: pathContext.idea, revision: pathContext.revision };
      publishMessages(epoch, activeId, workingMessages, undefined, fields);

      const maxQuestions = pathContext.revision.trim() ? 2 : surveyLength;
      const nextIndex = answers.length;
      if (nextIndex < maxQuestions) {
        if (
          await askSurveyQuestion(
            pathContext.idea,
            pathContext.revision,
            answers,
            nextIndex,
            workingMessages,
            activeId,
            fields,
            epoch
          )
        ) {
          if (epoch !== flowEpochRef.current) return;
          setMessages((prev) => commitSurveyForkBranch(prev, messageId, answer));
        }
        return;
      }
      if (!isOrientation(orientation)) {
        if (epoch === flowEpochRef.current) {
          setOptimizationError("Choose an image orientation before optimizing the prompt.");
          setStage("orientation");
        }
        return;
      }
      await prepareOptimizedPrompt(
        {
          idea: pathContext.idea,
          orientation,
          answers,
          revision: pathContext.revision,
        },
        workingMessages,
        activeId,
        fields,
        epoch
      );
      if (epoch !== flowEpochRef.current) return;
      setMessages((prev) => commitSurveyForkBranch(prev, messageId, answer));
    } finally {
      actionLockRef.current = false;
    }
  }

  async function generateImagesForPrompt(
    id: string,
    modelIds: string[],
    mode: "approve" | "retry" | "regenerate"
  ) {
    // Shared path for first approval, failed-model retry, and same-prompt
    // regeneration so chat mode can append new image groups without rewriting
    // the approved prompt text.
    if (actionLockRef.current) return;
    const prompt = messages.find((m) => m.id === id && m.role === "prompt");
    if (!prompt || prompt.role !== "prompt") return;
    if (modelIds.length < 1) {
      setComposerError("Select at least one image model in Models before generating.");
      setShowModels(true);
      return;
    }
    actionLockRef.current = true;
    const epoch = flowEpochRef.current;
    const threadId = activeId;
    setComposerError("");
    const previousStage = stage;
    const approvedMessages = messages.map((m) =>
      mode === "approve" && m.id === id && m.role === "prompt" ? { ...m, approved: true } : m
    );
    publishMessages(epoch, threadId, approvedMessages, "generating");
    try {
      const response = await fetch("/api/images/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: prompt.text,
          orientation,
          modelIds,
          source: "chat",
          sourceId: threadId,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Image generation failed.");
      const failedModelIds = (data.errors ?? []).map((item: { modelId: string }) => item.modelId);
      const keepApproved = mode === "regenerate" || failedModelIds.length === 0;
      const nextMessages: Message[] = [
        ...approvedMessages.map((m) =>
          m.id === id && m.role === "prompt" ? { ...m, approved: keepApproved } : m
        ),
        ...(data.images?.length
          ? [
              {
                id: uid(),
                role: "images" as const,
                models: data.images.map((image: { modelId: string }) => image.modelId),
                urls: data.images.map((image: { url: string }) => image.url),
                imageIds: data.images.map((image: { id: string }) => image.id),
              },
            ]
          : []),
        ...(data.errors?.length
          ? [{ id: uid(), role: "assistant" as const, alert: true, text: `Some models failed: ${data.errors.map((e: { modelId: string; error: string }) => `${e.modelId}: ${e.error}`).join("; ")}` }]
          : []),
        {
          id: uid(),
          role: "assistant",
          text: failedModelIds.length
            ? "Some models could not generate an image. Retry the failed models above, change Models and generate again, or ask for a revision."
            : mode === "regenerate"
              ? "New images are above. Change Models and use Generate again for more, or describe a revision below."
              : "Want a revision? Tell me what to change — I may ask one or two more survey questions, then I’ll write a new prompt for you to approve. You can also change Models and use Generate again on the prompt for more images with the same text.",
        },
      ];
      publishMessages(epoch, threadId, nextMessages, "results");
      if (epoch === flowEpochRef.current) {
        setGenerationRetry(
          failedModelIds.length ? { promptId: id, modelIds: failedModelIds } : null
        );
      }
    } catch (error) {
      const reverted = approvedMessages.map((m) =>
        mode === "approve" && m.id === id && m.role === "prompt" ? { ...m, approved: false } : m
      );
      publishMessages(
        epoch,
        threadId,
        [
          ...reverted,
          { id: uid(), role: "assistant", alert: true, text: `Image generation failed: ${errorMessage(error)}` },
        ],
        previousStage === "results" || mode === "regenerate" ? "results" : "prompt"
      );
      if (epoch === flowEpochRef.current) setGenerationRetry({ promptId: id, modelIds });
    } finally {
      actionLockRef.current = false;
    }
  }

  async function approvePrompt(id: string) {
    // Generation is only started after explicit in-app approval; mark the
    // prompt first so the UI can show progress and prevent duplicate requests.
    // A failed or partially failed call keeps only its failed model IDs for retry.
    const prompt = messages.find((m) => m.id === id && m.role === "prompt");
    const retry = generationRetry?.promptId === id ? generationRetry : null;
    const retryingFromResults = stage === "results" && Boolean(retry);
    if (
      !prompt ||
      prompt.role !== "prompt" ||
      (prompt.approved && !retry) ||
      (stage !== "prompt" && !retryingFromResults)
    ) return;
    const modelIds = retry?.modelIds ?? selectedModels.slice(0, 4);
    await generateImagesForPrompt(id, modelIds, retry ? "retry" : "approve");
  }

  async function regeneratePrompt(id: string) {
    // Let users run more images from an already approved prompt using the
    // current Models selection, similar to Expert mode's "Generate again".
    if (stage === "generating" || stage === "thinking") return;
    const prompt = messages.find((m) => m.id === id && m.role === "prompt");
    if (!prompt || prompt.role !== "prompt" || !prompt.approved) return;
    if (stage !== "results") return;
    await generateImagesForPrompt(id, selectedModels.slice(0, 4), "regenerate");
  }

  return (
    <div className="flex min-h-0 flex-1">
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="min-w-0">
            {activeThread && editingTitle ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  renameThread(activeThread.id, titleDraft.trim() || activeThread.title);
                  setEditingTitle(false);
                }}
              >
                <input
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => {
                    renameThread(activeThread.id, titleDraft.trim() || activeThread.title);
                    setEditingTitle(false);
                  }}
                  className="w-64 rounded-lg border border-line bg-raised px-2 py-1 text-sm"
                />
              </form>
            ) : (
              <button
                className="flex items-center gap-1.5 truncate text-left font-serif text-xl"
                onClick={() => {
                  if (!activeThread) return;
                  setTitleDraft(activeThread.title);
                  setEditingTitle(true);
                }}
              >
                {activeThread?.title ?? "Chat mode"}
                {activeThread && <IconPencil size={16} stroke={1.75} className="text-ink-muted" />}
              </button>
            )}
            <p className="text-[11px] text-ink-muted">
              Survey 3–8 questions · AI writes the prompt · you approve
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void startNewChat()}
              className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-xs md:hidden"
            >
              <IconPlus size={14} stroke={1.75} />
              New
            </button>
            {activeThread && (
              <button
                onClick={() => archiveThread(activeThread.id, !activeThread.archived)}
                className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-xs text-ink-muted"
              >
                {activeThread.archived ? (
                  <IconArchiveOff size={14} stroke={1.75} />
                ) : (
                  <IconArchive size={14} stroke={1.75} />
                )}
                {activeThread.archived ? "Unarchive" : "Archive"}
              </button>
            )}
            {activeThread && (
              <button
                onClick={() => {
                  setDeleteError("");
                  setDeleteTarget(activeThread);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-xs text-red-600 hover:bg-red-50"
              >
                <IconTrash size={14} stroke={1.75} />
                Delete
              </button>
            )}
            <button
              onClick={() => setShowModels((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-1.5 text-xs text-paper"
            >
              <IconCpu size={14} stroke={1.75} />
              Models · {selectedModels.length}/4
            </button>
          </div>
        </div>

        <div ref={conversationScrollRef} className="relative min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[1000px] flex-col gap-4 px-4 py-6">
            {threadError && (
              <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {threadError}
              </p>
            )}
            {needsSetup && (
              <ChatSetupPanel
                surveyLength={surveyLength}
                setSurveyLength={setSurveyLength}
                orientation={orientation}
                setOrientation={setOrientation}
                onContinue={completeSetup}
              />
            )}

            {messages.map((m, index) => {
              const prevMessage = index > 0 ? messages[index - 1] : undefined;
              const userBranchSurvey =
                m.role === "user" && prevMessage?.role === "survey" ? prevMessage : undefined;
              return (
                <MessageBubble
                  key={m.id}
                  message={m}
                  userBranchSurvey={userBranchSurvey}
                  aspect={aspect}
                onAnswer={answerSurvey}
                onChangeBranch={changeSurveyBranch}
                onApprove={approvePrompt}
                onRegenerate={regeneratePrompt}
                onSelectImage={setLightboxUrl}
                onDeleteImage={requestDeleteChatImage}
                deletingImageId={deletingImageId}
                stage={stage}
                workflowBusy={stage === "thinking" || stage === "generating"}
                generating={stage === "generating"}
                canRegenerate={stage === "results"}
                  generationFailed={
                    m.role === "prompt" && generationRetry?.promptId === m.id
                  }
                />
              );
            })}
          </div>

          {showModels && (
            <div className="absolute right-4 top-4 w-72 rounded-2xl border border-line bg-raised p-3 shadow-lg">
              <div className="mb-2 flex items-center justify-between text-xs text-ink-muted">
                <span>
                  {stage === "results"
                    ? "Change selection, then Generate again on the prompt"
                    : "Generate with up to 4 models"}
                </span>
                <button onClick={() => setShowModels(false)} aria-label="Close">
                  <IconX size={16} stroke={1.75} />
                </button>
              </div>
              <ul className="space-y-1">
                {models.map((model) => {
                  const on = selectedModels.includes(model.id);
                  return (
                    <li key={model.id}>
                      <button
                        onClick={() => toggleModel(model.id)}
                        className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm ${
                          on ? "bg-paper-2" : "hover:bg-paper"
                        }`}
                      >
                        <span>
                          <span className="block font-medium">{model.name}</span>
                          <span className="text-[11px] text-ink-muted">
                            {model.vendor}
                          </span>
                        </span>
                        {on ? (
                          <IconSquareCheckFilled size={18} stroke={1.75} className="text-indigo" />
                        ) : (
                          <IconSquare size={18} stroke={1.75} className="text-ink-muted" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>

        {/* Hide the composer until survey length and orientation are chosen so new chats
            don't show a disabled input that looks ready to type in. */}
        {!needsSetup && (
          <div className="border-t border-line bg-paper/90 px-4 py-3">
            <div className="mx-auto flex w-full max-w-[1000px] gap-2">
              <textarea
                value={composer}
                onChange={(e) => {
                  setComposer(e.target.value);
                  if (e.target.value.trim()) setComposerError("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    sendIdea();
                  }
                }}
                disabled={stage === "thinking" || stage === "generating"}
                aria-invalid={Boolean(composerError)}
                aria-describedby={composerError ? "composer-error" : undefined}
                placeholder={
                  stage === "results"
                    ? "Describe a revision…"
                    : "What do you want an image of?"
                }
                rows={2}
                className={`min-h-[52px] flex-1 resize-none rounded-2xl border bg-raised px-4 py-3 text-sm outline-none focus:border-indigo ${
                  composerError ? "border-red-400" : "border-line"
                }`}
              />
              <button
                onClick={sendIdea}
                className="inline-flex items-center gap-1.5 self-end rounded-2xl bg-indigo px-4 py-3 text-sm font-medium text-white hover:bg-indigo-deep disabled:opacity-40"
                disabled={stage === "thinking" || stage === "generating"}
              >
              {stage === "thinking" ? (
                <IconLoader2 size={16} stroke={1.75} className="animate-spin" />
              ) : (
                <IconSend size={16} stroke={1.75} />
              )}
              {stage === "thinking" ? "Preparing…" : "Send"}
            </button>
          </div>
          {imageDeleteError && (
            <p role="alert" className="mx-auto mt-2 w-full max-w-[1000px] text-sm text-red-700">
              {imageDeleteError}
            </p>
          )}
          {(composerError || surveyError || optimizationError) && (
            <div className="mx-auto mt-2 flex w-full max-w-[1000px] items-center justify-between gap-3 text-sm text-red-700">
              <p
                id={composerError ? "composer-error" : undefined}
                role="alert"
                className="min-w-0"
              >
                {composerError ||
                  (surveyError
                    ? `Survey preparation failed: ${surveyError}`
                    : `Prompt optimization failed: ${optimizationError}`)}
              </p>
              {surveyRetry && (
                <button
                  onClick={retrySurvey}
                  disabled={stage === "thinking"}
                  className="shrink-0 rounded-lg border border-red-200 px-3 py-1.5 font-medium hover:bg-red-50 disabled:opacity-50"
                >
                  Retry
                </button>
              )}
              {optimizationRetry && (
                <button
                  onClick={retryOptimization}
                  disabled={stage === "thinking"}
                  className="shrink-0 rounded-lg border border-red-200 px-3 py-1.5 font-medium hover:bg-red-50 disabled:opacity-50"
                >
                  Retry prompt
                </button>
              )}
            </div>
          )}
          </div>
        )}
      </main>

      {/* This in-app confirmation makes the image-retention choice explicit;
          no browser-native confirmation can explain the consequences clearly. */}
      {lightboxUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Generated image preview"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            aria-label="Close image preview"
            className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white transition hover:bg-white/20"
          >
            <IconX size={20} stroke={1.75} />
          </button>
          {(() => {
            const imageId = imageIdFromUrl(lightboxUrl);
            return (
              <div
                className="absolute left-4 top-4 flex items-center gap-2"
                onClick={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => downloadImage(lightboxUrl)}
                  aria-label="Download generated image"
                  className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-2 text-sm text-white backdrop-blur-sm hover:bg-white/25"
                >
                  <IconDownload size={16} stroke={1.75} />
                  Download
                </button>
                {imageId && (
                  <button
                    type="button"
                    disabled={deletingImageId === imageId}
                    onClick={() => {
                      const match = messages.find(
                        (message): message is Extract<Message, { role: "images" }> =>
                          message.role === "images" && message.urls.includes(lightboxUrl)
                      );
                      if (!match) return;
                      const index = match.urls.indexOf(lightboxUrl);
                      if (index >= 0) requestDeleteChatImage(match.id, index);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full bg-red-600/90 px-3 py-2 text-sm text-white hover:bg-red-600 disabled:opacity-50"
                  >
                    <IconTrash size={16} stroke={1.75} />
                    {deletingImageId === imageId ? "Deleting…" : "Delete"}
                  </button>
                )}
              </div>
            );
          })()}
          <img
            src={lightboxUrl}
            alt="Generated image full screen"
            className="max-h-full max-w-full object-contain"
            onClick={(event) => event.stopPropagation()}
          />
        </div>
      )}

      {pendingImageDelete && (
        <ConfirmDeleteModal
          title="Delete image?"
          description="This permanently removes this image from your gallery. This action can’t be undone."
          pending={deletingImageId !== null}
          error={imageDeleteError}
          onCancel={() => {
            setPendingImageDelete(null);
            setImageDeleteError("");
          }}
          onConfirm={() =>
            void deleteChatImage(pendingImageDelete.messageId, pendingImageDelete.index)
          }
        />
      )}

      {deleteTarget && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-ink/50 p-4"
          onClick={() => {
            if (!deletingThread) {
              setDeleteTarget(null);
              setDeleteError("");
            }
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-thread-title"
            className="w-full max-w-md rounded-3xl border border-line bg-paper p-6 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="delete-thread-title" className="font-serif text-2xl">
              Delete “{deleteTarget.title}”?
            </h2>
            {deleteTarget.imageCount ? (
              <>
                <p className="mt-2 text-sm leading-relaxed text-ink-muted">
                  This chat has {deleteTarget.imageCount} {deleteTarget.imageCount === 1 ? "image" : "images"} in your gallery. Choose whether to keep them.
                </p>
                <div className="mt-6 grid gap-2 sm:grid-cols-2">
                  <button
                    disabled={deletingThread}
                    onClick={() => void deleteThread(deleteTarget.id, false)}
                    className="rounded-xl border border-line px-4 py-2.5 text-sm font-medium hover:bg-paper-2 disabled:opacity-50"
                  >
                    Delete chat, keep images
                  </button>
                  <button
                    disabled={deletingThread}
                    onClick={() => void deleteThread(deleteTarget.id, true)}
                    className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {deletingThread ? "Deleting…" : "Delete chat + images"}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="mt-2 text-sm text-ink-muted">
                  This chat has no generated images. This action can’t be undone.
                </p>
                <div className="mt-6 flex justify-end">
                  <button
                    disabled={deletingThread}
                    onClick={() => void deleteThread(deleteTarget.id, false)}
                    className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {deletingThread ? "Deleting…" : "Delete chat"}
                  </button>
                </div>
              </>
            )}
            {deleteError && (
              <p role="alert" className="mt-3 text-sm text-red-600">
                {deleteError}
              </p>
            )}
            <div className="mt-3 flex justify-end">
              <button
                disabled={deletingThread}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteError("");
                }}
                className="rounded-xl px-4 py-2 text-sm text-ink-muted hover:bg-paper-2 disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function ChatSetupPanel({
  surveyLength,
  setSurveyLength,
  orientation,
  setOrientation,
  onContinue,
}: {
  surveyLength: number;
  setSurveyLength: (n: number) => void;
  orientation: Orientation | null;
  setOrientation: (o: Orientation) => void;
  onContinue: () => void;
}) {
  const options: { id: Orientation; label: string; Icon: typeof IconSquare }[] = [
    { id: "square", label: "Square", Icon: IconSquare },
    { id: "landscape", label: "Landscape", Icon: IconRectangle },
    { id: "portrait", label: "Portrait", Icon: IconRectangleVertical },
  ];
  const canContinue = isOrientation(orientation);
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-2 text-center">
      <p className="font-serif text-4xl">Start with a feeling, not a prompt</p>
      <p className="mt-3 max-w-md text-sm text-ink-muted">
        Pick how many survey questions you want and the image orientation, then describe what you want.
        I’ll write the final prompt and generate once you approve it.
      </p>
      <div className="mt-8 w-full max-w-lg rounded-3xl border border-line bg-raised p-6 text-left">
        <p className="text-[11px] uppercase tracking-[0.16em] text-ink-muted">Survey length</p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {Array.from({ length: 6 }, (_, i) => i + 3).map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setSurveyLength(n)}
              className={`h-9 w-9 rounded-full text-sm ${
                surveyLength === n ? "bg-indigo text-white" : "bg-paper-2 text-ink"
              }`}
            >
              {n}
            </button>
          ))}
        </div>
        <p className="mt-8 text-[11px] uppercase tracking-[0.16em] text-ink-muted">
          Image orientation
        </p>
        <p className="mt-1 text-sm text-ink-muted">
          Not part of the survey — sent to the image API with the final prompt.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => setOrientation(o.id)}
              className={`flex flex-col items-center gap-3 rounded-2xl border px-4 py-5 ${
                orientation === o.id ? "border-indigo bg-paper" : "border-line hover:border-ink/30"
              }`}
            >
              <o.Icon size={32} stroke={1.5} />
              <span className="text-sm font-medium">{o.label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onContinue}
          disabled={!canContinue}
          className="mt-8 inline-flex w-full items-center justify-center gap-1.5 rounded-2xl bg-ink px-6 py-3 text-sm text-paper disabled:cursor-not-allowed disabled:opacity-40"
        >
          <IconPlus size={16} stroke={1.75} />
          Start chatting
        </button>
      </div>
    </div>
  );
}

function MessageBubble({
  message,
  userBranchSurvey,
  aspect,
  onAnswer,
  onChangeBranch,
  onApprove,
  onRegenerate,
  onSelectImage,
  onDeleteImage,
  deletingImageId,
  stage,
  workflowBusy,
  generating,
  canRegenerate,
  generationFailed,
}: {
  message: Message;
  userBranchSurvey?: Extract<Message, { role: "survey" }>;
  stage: Stage;
  aspect: string;
  onAnswer: (id: string, answer: string) => void;
  onChangeBranch: (id: string, direction: -1 | 1) => void;
  onApprove: (id: string) => void;
  onRegenerate: (id: string) => void;
  onSelectImage: (url: string) => void;
  onDeleteImage: (messageId: string, index: number) => void;
  deletingImageId: string | null;
  workflowBusy: boolean;
  generating: boolean;
  canRegenerate: boolean;
  generationFailed: boolean;
}) {
  // Each survey keeps its own draft. A single shared value made every visible
  // survey input show and submit the same text.
  const [customAnswer, setCustomAnswer] = useState("");
  if (message.role === "user") {
    const branchNav = userBranchSurvey ? forkNavigation(userBranchSurvey) : null;
    const forkLocked = workflowBusy || generating;
    return (
      <div className="ml-auto flex max-w-[80%] flex-col items-end">
        <div className="rounded-2xl rounded-br-md bg-ink px-4 py-3 text-sm text-paper">
          {message.text}
        </div>
        {branchNav && userBranchSurvey && (
          <div
            className="mt-1.5 flex items-center gap-1 rounded-full border border-line bg-paper px-1 py-0.5 text-xs text-ink-muted"
            aria-label={`Answer branch ${branchNav.index + 1} of ${branchNav.total}`}
          >
            <button
              type="button"
              disabled={!branchNav.canPrev || forkLocked}
              onClick={() => onChangeBranch(userBranchSurvey.id, -1)}
              className="rounded-full p-1 hover:bg-paper-2 disabled:opacity-40"
              aria-label="Previous answer branch"
            >
              <IconChevronLeft size={16} stroke={1.75} />
            </button>
            <span className="min-w-[3.5rem] text-center tabular-nums">
              {branchNav.index + 1} / {branchNav.total}
            </span>
            <button
              type="button"
              disabled={!branchNav.canNext || forkLocked}
              onClick={() => onChangeBranch(userBranchSurvey.id, 1)}
              className="rounded-full p-1 hover:bg-paper-2 disabled:opacity-40"
              aria-label="Next answer branch"
            >
              <IconChevronRight size={16} stroke={1.75} />
            </button>
          </div>
        )}
      </div>
    );
  }
  if (message.role === "assistant") {
    return (
      <div
        role={message.alert ? "alert" : undefined}
        className="max-w-[85%] rounded-2xl rounded-bl-md border border-line bg-raised px-4 py-3 text-sm leading-relaxed"
      >
        {message.text}
      </div>
    );
  }
  if (message.role === "survey") {
    const pendingSurvey = !message.answered;
    const forkLocked =
      workflowBusy || generating || (pendingSurvey && stage !== "survey");
    return (
      <div className="rounded-3xl border border-line bg-raised p-5">
        <p className="font-serif text-xl">{message.question}</p>
        {message.answered && !forkLocked && (
          <p className="mt-2 text-xs text-ink-muted">
            Pick another option to explore a different branch, or use the arrows to switch paths you already tried.
          </p>
        )}
        <div className="mt-4 grid gap-2">
          {message.options.map((opt) => (
            <button
              key={opt}
              disabled={forkLocked || (!!message.answered && message.answered === opt)}
              onClick={() => onAnswer(message.id, opt)}
              className={`rounded-xl border px-4 py-3 text-left text-sm ${
                message.answered === opt
                  ? "border-indigo bg-paper"
                  : "border-line hover:border-ink/30 disabled:opacity-50"
              }`}
            >
              {opt}
            </button>
          ))}
        </div>
        {(!message.answered || (!forkLocked && message.answered)) && (
          <form
            className="mt-3 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const value = customAnswer.trim();
              if (!value || message.answered === value) return;
              setCustomAnswer("");
              onAnswer(message.id, value);
            }}
          >
            <input
              value={customAnswer}
              onChange={(e) => setCustomAnswer(e.target.value)}
              placeholder={message.answered ? "Try a different custom answer…" : "Type your own…"}
              className="flex-1 rounded-xl border border-line px-3 py-2 text-sm outline-none focus:border-indigo"
            />
            <button className="rounded-xl bg-paper-2 px-3 text-sm">Use</button>
          </form>
        )}
      </div>
    );
  }
  if (message.role === "prompt") {
    return (
      <div className="rounded-3xl border border-line bg-ink p-5 text-paper">
        <div className="text-[11px] uppercase tracking-[0.16em] text-paper/50">Final prompt</div>
        <p className="mt-2 font-serif text-lg leading-snug">{message.text}</p>
        {!message.approved ? (
          <div className="mt-4 flex gap-2">
            <button
              onClick={() => onApprove(message.id)}
              className="inline-flex items-center gap-1.5 rounded-full bg-indigo px-4 py-2 text-sm"
            >
              <IconCheck size={16} stroke={1.75} />
              {generationFailed ? "Retry generation" : "Approve & generate"}
            </button>
            <span className="self-center text-xs text-paper/50">Or ask for changes below</span>
          </div>
        ) : generating ? (
          // Show a visible spinner badge on the approved prompt card while images are generating.
          <div
            role="status"
            aria-live="polite"
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-indigo/20 px-3.5 py-1.5 text-xs font-medium text-paper"
          >
            <IconLoader2 size={14} stroke={1.75} className="animate-spin" />
            <span>Generating images…</span>
          </div>
        ) : (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <p className="text-xs text-paper/60">Approved</p>
            {canRegenerate && (
              <button
                type="button"
                onClick={() => onRegenerate(message.id)}
                disabled={generating}
                className="inline-flex items-center gap-1.5 rounded-full border border-paper/25 px-3 py-1.5 text-xs text-paper hover:bg-paper/10 disabled:opacity-40"
              >
                <IconRefresh size={14} stroke={1.75} />
                Generate again
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {message.urls.map((url, i) => {
        const imageId = message.imageIds?.[i] ?? imageIdFromUrl(url);
        const deleting = imageId !== null && deletingImageId === imageId;
        return (
          <figure key={`${url}-${i}`} className="overflow-hidden rounded-2xl border border-line bg-paper-2">
            <button
              type="button"
              onClick={() => onSelectImage(url)}
              aria-label="View full size image"
              className="block w-full cursor-zoom-in"
            >
              <img src={url} alt="" className={`w-full object-cover ${aspect}`} />
            </button>
            <figcaption className="flex items-center justify-between gap-2 px-3 py-2 text-[11px] text-ink-muted">
              <span>{modelDisplayName(message.models[i] ?? message.models[0])}</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => downloadImage(url)}
                  aria-label="Download generated image"
                  className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-ink-muted hover:bg-paper hover:text-ink"
                >
                  <IconDownload size={13} stroke={1.75} />
                  Download
                </button>
                {imageId && (
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => onDeleteImage(message.id, i)}
                    aria-label="Delete generated image"
                    className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-red-600 hover:bg-red-50 disabled:opacity-50"
                  >
                    <IconTrash size={13} stroke={1.75} />
                    {deleting ? "Deleting…" : "Delete"}
                  </button>
                )}
              </div>
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

function uid() {
  return Math.random().toString(36).slice(2, 9);
}

// Resolve a model ID to its formal catalog name, falling back to the raw ID if unknown.
function modelDisplayName(id: string) {
  return MODELS.find((model) => model.id === id)?.name ?? id;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Please try again.";
}

function isOrientation(value: unknown): value is Orientation {
  return value === "square" || value === "landscape" || value === "portrait";
}
