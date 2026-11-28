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
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Square" }));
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

  it("paginates beyond the first gallery page and keeps the generated count accurate", async () => {
    const allImages = Array.from({ length: 6 }, (_, index) => ({
      id: `image-${index + 1}`,
      relative_path: `image-${index + 1}.png`,
      modelId: MODELS[0].id,
      prompt: `Sample generated image ${index + 1}`,
      generatedAt: `2026-01-0${index + 1}T00:00:00.000Z`,
      url: `/files/image-${index + 1}.png`,
    }));
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(String(input), "http://localhost");
      const limit = Number(requestUrl.searchParams.get("limit"));
      const offset = Number(requestUrl.searchParams.get("offset"));
      return response({ total: allImages.length, images: allImages.slice(offset, offset + limit) });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<GalleryPage />);

    expect(
      await screen.findByText("Newest first · images only · 6 generated · 4 loaded")
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /View image:/ })).toHaveLength(4);

    fireEvent.click(screen.getByRole("button", { name: "Load more · 2 remaining" }));
    await waitFor(() =>
      expect(
        screen.getByText("Newest first · images only · 6 generated · 6 loaded")
      ).toBeInTheDocument()
    );
    expect(screen.getAllByRole("button", { name: /View image:/ })).toHaveLength(6);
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
});
