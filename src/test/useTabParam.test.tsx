import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { useTabParam } from "../hooks/useTabParam";

function Tabs() {
  const [tab, setTab] = useTabParam(["prompts", "images"], "prompts");
  return (
    <div>
      <p>Current: {tab}</p>
      <button type="button" onClick={() => setTab("images")}>
        Open images
      </button>
      <button type="button" onClick={() => setTab("prompts")}>
        Open prompts
      </button>
    </div>
  );
}

function renderAt(path: string) {
  const router = createMemoryRouter([{ path: "/ideas", element: <Tabs /> }], {
    initialEntries: [path],
  });
  const view = render(<RouterProvider router={router} />);
  return { ...view, router };
}

describe("useTabParam", () => {
  it("defaults to the first tab when the URL has no tab param", () => {
    renderAt("/ideas");
    expect(screen.getByText("Current: prompts")).toBeInTheDocument();
  });

  it("restores a valid tab from the URL", () => {
    renderAt("/ideas?tab=images");
    expect(screen.getByText("Current: images")).toBeInTheDocument();
  });

  it("falls back to the default tab when the URL value is unknown", () => {
    renderAt("/ideas?tab=unknown");
    expect(screen.getByText("Current: prompts")).toBeInTheDocument();
  });

  it("writes a non-default tab into the URL and clears it when returning to the default", async () => {
    const user = userEvent.setup();
    const { router } = renderAt("/ideas");

    await user.click(screen.getByRole("button", { name: "Open images" }));
    expect(screen.getByText("Current: images")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?tab=images");

    await user.click(screen.getByRole("button", { name: "Open prompts" }));
    expect(screen.getByText("Current: prompts")).toBeInTheDocument();
    expect(router.state.location.search).toBe("");
  });
});
