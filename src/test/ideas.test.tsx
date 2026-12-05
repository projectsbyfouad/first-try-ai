import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IdeasPage } from "../pages/IdeasPage";

describe("IdeasPage collection management", () => {
  // API returns newest-first; sidebar should still show topics A–Z.
  const initialCollections = [
    {
      id: "col-2",
      title: "Space",
      description: "Deep cosmos",
      prompts: ["Nebula clouds"],
      imageIds: [],
    },
    {
      id: "col-1",
      title: "Dinosaurs",
      description: "Prehistoric scenes",
      prompts: ["A T-Rex in mist"],
      imageIds: [],
    },
  ];

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = init?.method ?? "GET";

        if (url === "/api/collections" && method === "GET") {
          return new Response(JSON.stringify({ collections: initialCollections }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.startsWith("/api/images") && method === "GET") {
          return new Response(JSON.stringify({ images: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url === "/api/collections/col-1" && method === "PATCH") {
          const body = JSON.parse(String(init?.body ?? "{}"));
          return new Response(
            JSON.stringify({ id: "col-1", title: body.title, description: body.description }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url === "/api/collections/col-1" && method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists topics in A–Z order and opens the first title alphabetically by default", async () => {
    render(<IdeasPage />);

    expect(await screen.findByRole("heading", { name: "Dinosaurs" })).toBeInTheDocument();

    const rows = screen.getAllByText(/\d+ prompts · \d+ images/);
    expect(rows[0].previousElementSibling?.textContent).toBe("Dinosaurs");
    expect(rows[1].previousElementSibling?.textContent).toBe("Space");
  });

  it("remembers the selected topic when the page is opened again", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<IdeasPage />);

    expect(await screen.findByRole("heading", { name: "Dinosaurs" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Space/ }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Space" })).toBeInTheDocument();
    });

    unmount();
    render(<IdeasPage />);

    expect(await screen.findByRole("heading", { name: "Space" })).toBeInTheDocument();
  });

  it("renames an idea page and edits its description", async () => {
    const user = userEvent.setup();
    render(<IdeasPage />);

    expect(await screen.findByRole("heading", { name: "Dinosaurs" })).toBeInTheDocument();
    expect(screen.getByText("Prehistoric scenes")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Edit collection" }));

    const titleInput = screen.getByLabelText("Title");
    const descInput = screen.getByLabelText(/Description/);

    await user.clear(titleInput);
    await user.type(titleInput, "Jurassic Giants");
    await user.clear(descInput);
    await user.type(descInput, "Misty jungle habitats");

    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Jurassic Giants" })).toBeInTheDocument();
    });
    expect(screen.getByText("Misty jungle habitats")).toBeInTheDocument();
  });

  it("deletes an idea page and selects the next remaining one", async () => {
    const user = userEvent.setup();
    render(<IdeasPage />);

    expect(await screen.findByRole("heading", { name: "Dinosaurs" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete collection" }));
    expect(screen.getByRole("heading", { name: "Delete collection?" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Space" })).toBeInTheDocument();
    });
    expect(screen.queryByText("Dinosaurs")).not.toBeInTheDocument();
  });
});
