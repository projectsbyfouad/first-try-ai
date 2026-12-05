import { describe, expect, it } from "vitest";
import {
  commitSurveyForkBranch,
  forkNavigation,
  prepareSurveyFork,
  stepSurveyBranch,
  syncActiveBranchContinuation,
} from "../chat/forking";
import type { Message } from "../chat/types";

import type { SurveyBranch } from "../chat/types";

function survey(id: string, answered?: string, branches?: SurveyBranch[]) {
  return {
    id,
    role: "survey" as const,
    question: "Q?",
    options: ["A", "B", "C"] as [string, string, string],
    answered,
    branches,
    activeBranch: branches?.length ? 0 : undefined,
  };
}

describe("chat survey forking", () => {
  it("stores the previous tail when starting a new answer branch", () => {
    const messages: Message[] = [
      survey("s1", "Pine forest"),
      { id: "u1", role: "user", text: "Pine forest" },
      { id: "a1", role: "assistant", text: "Next…" },
    ];
    const forked = prepareSurveyFork(messages, "s1", "Open field");
    expect(forked).toHaveLength(1);
    expect(forked![0].role).toBe("survey");
    if (forked![0].role === "survey") {
      expect(forked![0].answered).toBeUndefined();
      expect(forked![0].branches).toHaveLength(1);
      expect(forked![0].branches![0].answer).toBe("Pine forest");
      expect(forked![0].branches![0].continuation).toHaveLength(2);
    }
  });

  it("switches between saved branches with the step navigator", () => {
    const branchA: Message[] = [
      { id: "u1", role: "user", text: "Pine forest" },
      { id: "a1", role: "assistant", text: "Path A" },
    ];
    const branchB: Message[] = [
      { id: "u2", role: "user", text: "Open field" },
      { id: "a2", role: "assistant", text: "Path B" },
    ];
    const messages: Message[] = [
      {
        ...survey("s1", "Open field", [
          { answer: "Pine forest", continuation: branchA },
          { answer: "Open field", continuation: branchB },
        ]),
        activeBranch: 1,
      },
      ...branchB,
    ];
    const prev = stepSurveyBranch(messages, "s1", -1);
    expect(prev).not.toBeNull();
    expect(prev!.some((m) => m.role === "assistant" && m.text === "Path A")).toBe(true);
    expect(forkNavigation(messages.find((m) => m.id === "s1") as never)).toMatchObject({
      total: 2,
      index: 1,
    });
  });

  it("stores synced child surveys inside an earlier branch tail", () => {
    const messages: Message[] = [
      {
        ...survey("s1", "A", [{ answer: "A", continuation: [] }]),
        activeBranch: 0,
      },
      {
        ...survey("s2", "B", [{ answer: "B", continuation: [] }]),
        activeBranch: 0,
      },
      { id: "u2", role: "user", text: "B" },
      { id: "a2", role: "assistant", text: "Latest" },
    ];
    const synced = syncActiveBranchContinuation(messages);
    const parent = synced[0];
    expect(parent.role).toBe("survey");
    if (parent.role !== "survey") return;
    const child = parent.branches?.[0].continuation[0];
    expect(child?.role).toBe("survey");
    if (child?.role !== "survey") return;
    expect(child.branches?.[0].continuation.map((message) => message.id)).toEqual(["u2", "a2"]);
  });

  it("syncs the active branch tail before persistence", () => {
    const messages: Message[] = [
      {
        ...survey("s1", "A", [{ answer: "A", continuation: [] }]),
        activeBranch: 0,
      },
      { id: "u1", role: "user", text: "A" },
    ];
    const synced = syncActiveBranchContinuation(messages);
    const s = synced[0];
    expect(s.role).toBe("survey");
    if (s.role === "survey") {
      expect(s.branches![0].continuation).toHaveLength(1);
    }
  });

  it("records a new branch after a forked answer completes", () => {
    const messages: Message[] = [
      {
        ...survey("s1", "B", [{ answer: "A", continuation: [{ id: "u1", role: "user", text: "A" }] }]),
        activeBranch: 0,
      },
      { id: "u2", role: "user", text: "B" },
      { id: "a1", role: "assistant", text: "Done" },
    ];
    const committed = commitSurveyForkBranch(messages, "s1", "B");
    const s = committed[0];
    if (s.role === "survey") {
      expect(s.branches).toHaveLength(2);
      expect(s.activeBranch).toBe(1);
    }
  });
});