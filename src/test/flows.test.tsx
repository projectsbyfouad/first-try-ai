import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MODELS } from "../catalog/models";
import { GalleryPage } from "../pages/GalleryPage";
import { ChatPage } from "../pages/ChatPage";
import { ExpertPage } from "../pages/ExpertPage";
import { ThemeProvider, useTheme } from "../theme";

function response(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("core page flows", () => {
  it("prepares the first chat survey question with the selected orientation and length", async () => {
    let surveyPayload: Record<string, unknown> | null = null;
    let surveyAttempts = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chats" && init?.method === "POST") {
        return response({
          id: "chat-1",
          title: "New chat",
          archived: false,
          orientation: null,
          surveyLength: 3,
          idea: "",
          revision: "",
          messages: [],
          updated: "2026-01-01T00:00:00.000Z",
        });
      }
      if (url === "/api/chats") return response({ threads: [] });
      if (url === "/api/chats/title") return response({ title: "A fox in snow" });
      if (url === "/api/chat/survey") {
        surveyAttempts += 1;
        surveyPayload = JSON.parse(String(init?.body));
        if (surveyAttempts === 1) return response({ error: "Temporary provider outage" }, false);
        return response({
          question: "What kind of snowy setting should surround the fox?",
          options: ["Pine forest", "Open field", "Mountain ridge"],
        });
      }
      return response({ updated: "2026-01-01T00:00:00.000Z" });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <ChatPage />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole("button", { name: "3" }));
    fireEvent.click(await screen.findByRole("button", { name: "Square" }));
    fireEvent.click(screen.getByRole("button", { name: "Start chatting" }));
    fireEvent.change(screen.getByPlaceholderText("What do you want an image of?"), {
      target: { value: "A fox in fresh snow" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText(/Survey preparation failed: Temporary provider outage/))
      .toBeInTheDocument();
    expect(screen.getByPlaceholderText("What do you want an image of?")).toHaveValue(
      "A fox in fresh snow"
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText("What kind of snowy setting should surround the fox?")
    ).toBeInTheDocument();
    expect(surveyAttempts).toBe(2);
    expect(surveyPayload).toMatchObject({
      idea: "A fox in fresh snow",
      orientation: "square",
      questionNumber: 1,
      totalQuestions: 3,
    });
  });

  it("switches survey answer branches with the on-card navigator", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chats") {
        return response({
          threads: [
            {
              id: "chat-fork",
              title: "Fox paths",
              archived: false,
              updated: "2026-01-01T00:00:00.000Z",
            },
          ],
        });
      }
      if (url === "/api/chats/chat-fork") {
        if (init?.method === "PUT") return response({ updated: "2026-01-01T00:00:00.000Z" });
        return response({
          id: "chat-fork",
          title: "Fox paths",
          archived: false,
          orientation: "square",
          surveyLength: 3,
          idea: "A fox",
          revision: "",
          messages: [
            {
              id: "s1",
              role: "survey",
              question: "What setting?",
              options: ["Pine forest", "Open field", "Mountain ridge"],
              answered: "Open field",
              activeBranch: 1,
              branches: [
                {
                  answer: "Pine forest",
                  continuation: [
                    { id: "u1", role: "user", text: "Pine forest" },
                    { id: "a1", role: "assistant", text: "Pine path" },
                  ],
                },
                {
                  answer: "Open field",
                  continuation: [
                    { id: "u2", role: "user", text: "Open field" },
                    { id: "a2", role: "assistant", text: "Field path" },
                  ],
                },
              ],
            },
            { id: "u2", role: "user", text: "Open field" },
            { id: "a2", role: "assistant", text: "Field path" },
          ],
          updated: "2026-01-01T00:00:00.000Z",
        });
      }
      return response({});
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter initialEntries={["/chat?thread=chat-fork"]}>
        <ChatPage />
      </MemoryRouter>
    );

    expect(await screen.findByText("Field path")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Previous answer branch" }));
    expect(await screen.findByText("Pine path")).toBeInTheDocument();
    expect(screen.queryByText("Field path")).not.toBeInTheDocument();
  });

  it("regenerates chat images from an approved prompt with updated model selection", async () => {
    const generateBodies: { modelIds: string[]; prompt: string }[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chats") {
        return response({
          threads: [
            {
              id: "chat-1",
              title: "Fox portrait",
              archived: false,
              updated: "2026-01-01T00:00:00.000Z",
            },
          ],
        });
      }
      if (url === "/api/chats/chat-1") {
        if (init?.method === "PUT") return response({ updated: "2026-01-01T00:00:00.000Z" });
        return response({
          id: "chat-1",
          title: "Fox portrait",
          archived: false,
          orientation: "square",
          surveyLength: 3,
          idea: "A fox",
          revision: "",
          messages: [
            { id: "p1", role: "prompt", text: "A red fox in snow", approved: true },
            {
              id: "i1",
              role: "images",
              models: [MODELS[0].id],
              urls: ["/files/fox-a.png"],
            },
            {
              id: "a1",
              role: "assistant",
              text: "Want a revision?",
            },
          ],
          updated: "2026-01-01T00:00:00.000Z",
        });
      }
      if (url === "/api/images/generate") {
        const body = JSON.parse(String(init?.body));
        generateBodies.push({ modelIds: body.modelIds, prompt: body.prompt });
        return response({
          images: body.modelIds.map((modelId: string, index: number) => ({
            id: `fox-${index + 1}`,
            modelId,
            url: `/files/fox-regen-${index + 1}.png`,
          })),
          errors: [],
        });
      }
      return response({});
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter initialEntries={["/chat?thread=chat-1"]}>
        <ChatPage />
      </MemoryRouter>
    );

    await screen.findByText("A red fox in snow");
    fireEvent.click(screen.getByRole("button", { name: "Models · 2/4" }));
    fireEvent.click(screen.getByRole("button", { name: /Nano Banana 2\.1/ }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Generate again" }));

    await waitFor(() => expect(generateBodies).toHaveLength(1));
    expect(generateBodies[0].prompt).toBe("A red fox in snow");
    expect(generateBodies[0].modelIds).toEqual(
      expect.arrayContaining(["gpt-image-2.6-flare", "nano-banana-2-lite", "nano-banana-2.1"])
    );
    expect(generateBodies[0].modelIds).toHaveLength(3);
    expect(await screen.findByText(/New images are above/)).toBeInTheDocument();
  });

  it("creates an expert batch from the submitted prompt and retains the textbox value", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
      if (url === "/api/expert/batches" && (!init?.method || init.method === "GET")) {
        return response({ batches: [] });
      }
      if (url === "/api/expert/batches" && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}"));
        return response({ id: "batch-1", prompt: body.prompt, lastGeneratedAt: Date.now(), images: [] });
      }
      const body = JSON.parse(String(init?.body ?? "{}"));
      return response({
        images: (body.modelIds as string[]).map((modelId, index) => ({
          id: `gen-${index + 1}`,
          modelId,
          url: `/files/gen-${index + 1}.png`,
        })),
        errors: [],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<ExpertPage />);

    const prompt = "A glass greenhouse above the clouds at sunrise";
    const textbox = screen.getByPlaceholderText("Write the prompt you want to compare across models…");
    fireEvent.change(textbox, { target: { value: prompt } });
    fireEvent.click(screen.getByRole("button", { name: /Generate with/ }));

    await waitFor(() => {
      expect(screen.getAllByText("Submitted prompt for this batch")).toHaveLength(1);
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/images/generate",
      expect.objectContaining({
        method: "POST",
      })
    );
    expect(textbox).toHaveValue(prompt);
    expect(screen.getAllByText(prompt)).toHaveLength(2);
  });

  it("deletes selected gallery images in multi-select mode", async () => {
    const allImages = Array.from({ length: 3 }, (_, index) => ({
      id: `image-${index + 1}`,
      relative_path: `image-${index + 1}.png`,
      modelId: MODELS[0].id,
      prompt: `Sample generated image ${index + 1}`,
      generatedAt: `2026-01-0${index + 1}T00:00:00.000Z`,
      url: `/files/images/image-${index + 1}.png`,
    }));
    const deleteBodies: { ids: string[] }[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const requestUrl = new URL(String(input), "http://localhost");
      if (requestUrl.pathname === "/api/images" && init?.method === "DELETE") {
        const body = JSON.parse(String(init.body));
        deleteBodies.push(body);
        return response({ deleted: body.ids.length, ids: body.ids });
      }
      const limit = Number(requestUrl.searchParams.get("limit"));
      const offset = Number(requestUrl.searchParams.get("offset"));
      return response({ total: allImages.length, images: allImages.slice(offset, offset + limit) });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<GalleryPage />);

    await screen.findByText(/3 generated/);
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(screen.getByRole("button", { name: /Select image: Sample generated image 1/ }));
    fireEvent.click(screen.getByRole("button", { name: /Select image: Sample generated image 2/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete 2" }));
    fireEvent.click(screen.getByRole("button", { name: /^Delete$/ }));

    await waitFor(() => expect(deleteBodies).toHaveLength(1));
    expect(deleteBodies[0].ids).toEqual(["image-1", "image-2"]);
    await waitFor(() => expect(screen.getByText(/1 generated/)).toBeInTheDocument());
  });

  it("paginates beyond the first gallery page and keeps the generated count accurate", async () => {
    const allImages = Array.from({ length: 55 }, (_, index) => ({
      id: `image-${index + 1}`,
      relative_path: `image-${index + 1}.png`,
      modelId: MODELS[0].id,
      prompt: `Sample generated image ${index + 1}`,
      generatedAt: new Date(Date.UTC(2026, 0, 1 + (index % 28), 0, 0, 0)).toISOString(),
      url: `/files/image-${index + 1}.png`,
    }));
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(String(input), "http://localhost");
      const limit = Number(requestUrl.searchParams.get("limit"));
      const before = requestUrl.searchParams.get("before");
      const beforeId = requestUrl.searchParams.get("beforeId");
      let start = Number(requestUrl.searchParams.get("offset")) || 0;
      if (before && beforeId) {
        const index = allImages.findIndex((image) => image.generatedAt === before && image.id === beforeId);
        start = index >= 0 ? index + 1 : 0;
      }
      return response({ total: allImages.length, images: allImages.slice(start, start + limit) });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<GalleryPage />);

    expect(
      await screen.findByText("Newest first · images only · 55 generated · 50 loaded")
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /View image:/ })).toHaveLength(50);

    fireEvent.click(screen.getByRole("button", { name: "Load more · 5 remaining" }));
    await waitFor(() =>
      expect(
        screen.getByText("Newest first · images only · 55 generated · 55 loaded")
      ).toBeInTheDocument()
    );
    expect(screen.getAllByRole("button", { name: /View image:/ })).toHaveLength(55);
  });

  it("persists the selected theme and restores it in a new provider session", async () => {
    function ThemeButton() {
      const { theme, toggle } = useTheme();
      return <button onClick={toggle}>{theme}</button>;
    }

    const firstSession = render(
      <ThemeProvider>
        <ThemeButton />
      </ThemeProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "light" }));
    expect(localStorage.getItem("theme")).toBe("dark");
    firstSession.unmount();

    render(
      <ThemeProvider>
        <ThemeButton />
      </ThemeProvider>
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "dark" })).toBeInTheDocument());
  });

  it("requires UI confirmation before deleting a single gallery image", async () => {
    const allImages = [
      {
        id: "image-1",
        relative_path: "image-1.png",
        modelId: MODELS[0].id,
        prompt: "Sample generated image 1",
        generatedAt: "2026-01-01T00:00:00.000Z",
        url: "/files/images/image-1.png",
      },
    ];
    const deleteBodies: { ids: string[] }[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const requestUrl = new URL(String(input), "http://localhost");
      if (requestUrl.pathname === "/api/images" && init?.method === "DELETE") {
        const body = JSON.parse(String(init.body));
        deleteBodies.push(body);
        return response({ deleted: body.ids.length, ids: body.ids });
      }
      return response({ total: allImages.length, images: allImages });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<GalleryPage />);

    await screen.findByText(/1 generated/);
    fireEvent.click(screen.getByRole("button", { name: /Sample generated image 1/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete image" }));

    expect(screen.getByRole("heading", { name: "Delete image?" })).toBeInTheDocument();
    expect(deleteBodies).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("heading", { name: "Delete image?" })).not.toBeInTheDocument();
    expect(deleteBodies).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Delete image" }));
    fireEvent.click(screen.getByRole("button", { name: /^Delete$/ }));

    await waitFor(() => expect(deleteBodies).toHaveLength(1));
    expect(deleteBodies[0].ids).toEqual(["image-1"]);
  });
});
