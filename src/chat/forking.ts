/**
 * Conversation forking for chat surveys: each answered survey can keep alternate
 * continuations so users can revisit a question, pick another answer, and move
 * between branches with the step navigator.
 */
import type { Message } from "./types";

export type SurveyBranch = {
  answer: string;
  continuation: Message[];
};

export type SurveyMessage = Extract<Message, { role: "survey" }>;

/** Locate a survey message in the linear active path shown in the thread. */
export function surveyMessageIndex(messages: Message[], surveyId: string): number {
  return messages.findIndex((message) => message.id === surveyId && message.role === "survey");
}

/** Collect Q/A pairs from answered surveys in path order for API survey requests. */
export function surveyAnswersFromMessages(messages: Message[]): { question: string; answer: string }[] {
  return messages.flatMap((message) =>
    message.role === "survey" && message.answered
      ? [{ question: message.question, answer: message.answered }]
      : []
  );
}

/** How many survey questions are already answered on the active path. */
export function answeredSurveyCount(messages: Message[]): number {
  return messages.filter((message) => message.role === "survey" && message.answered).length;
}

/**
 * Before persisting or switching branches, write the tail after a survey back
 * into the active branch slot so autosave captures in-progress forks.
 */
export function syncActiveBranchContinuation(messages: Message[]): Message[] {
  // Walk newest-to-oldest so a parent survey stores later surveys that already
  // have their own active continuations refreshed. A forward copy would freeze
  // the pre-sync child into the parent tail and drop nested branch updates
  // the next time that parent branch is restored.
  const synced = messages.slice();
  for (let index = synced.length - 1; index >= 0; index -= 1) {
    const message = synced[index];
    if (message.role !== "survey" || !message.branches?.length) continue;
    const tail = synced.slice(index + 1);
    const active = message.activeBranch ?? 0;
    const branches = message.branches.map((branch, branchIndex) =>
      branchIndex === active ? { ...branch, continuation: tail } : branch
    );
    synced[index] = { ...message, branches, activeBranch: active };
  }
  return synced;
}

/** Branch navigator metadata for a survey bubble when multiple answers exist. */
export function forkNavigation(message: SurveyMessage): {
  total: number;
  index: number;
  canPrev: boolean;
  canNext: boolean;
} | null {
  const total = message.branches?.length ?? 0;
  if (total < 2) return null;
  const index = message.activeBranch ?? 0;
  return {
    total,
    index,
    canPrev: index > 0,
    canNext: index < total - 1,
  };
}

function withSurveyAt(
  messages: Message[],
  surveyIndex: number,
  patch: Partial<SurveyMessage>
): Message[] {
  return messages.map((message, index) =>
    index === surveyIndex && message.role === "survey" ? { ...message, ...patch } : message
  );
}

/**
 * Swap the visible path to another saved branch. The prefix through the survey
 * (inclusive) is kept; the chosen continuation replaces everything after it.
 */
export function switchSurveyBranch(
  messages: Message[],
  surveyId: string,
  branchIndex: number
): Message[] | null {
  const surveyIndex = surveyMessageIndex(messages, surveyId);
  if (surveyIndex < 0) return null;
  const survey = messages[surveyIndex];
  if (survey.role !== "survey" || !survey.branches?.length) return null;
  if (branchIndex < 0 || branchIndex >= survey.branches.length) return null;

  const synced = syncActiveBranchContinuation(messages);
  const syncedSurvey = synced[surveyIndex];
  if (syncedSurvey.role !== "survey" || !syncedSurvey.branches) return null;

  const branch = syncedSurvey.branches[branchIndex];
  const prefix = synced.slice(0, surveyIndex + 1);
  const surveyWithMeta: SurveyMessage = {
    ...syncedSurvey,
    answered: branch.answer,
    activeBranch: branchIndex,
    branches: syncedSurvey.branches,
  };
  prefix[surveyIndex] = surveyWithMeta;
  return [...prefix, ...branch.continuation];
}

export function stepSurveyBranch(
  messages: Message[],
  surveyId: string,
  direction: -1 | 1
): Message[] | null {
  const surveyIndex = surveyMessageIndex(messages, surveyId);
  if (surveyIndex < 0) return null;
  const survey = messages[surveyIndex];
  if (survey.role !== "survey") return null;
  const current = survey.activeBranch ?? 0;
  return switchSurveyBranch(messages, surveyId, current + direction);
}

/**
 * Start a new branch from an already-answered survey. The current tail is stored
 * under the previous answer; the path is truncated so the new answer can run forward.
 */
export function prepareSurveyFork(messages: Message[], surveyId: string, newAnswer: string): Message[] | null {
  const surveyIndex = surveyMessageIndex(messages, surveyId);
  if (surveyIndex < 0) return null;
  const survey = messages[surveyIndex];
  if (survey.role !== "survey" || !survey.answered) return null;

  const existingIndex = survey.branches?.findIndex((branch) => branch.answer === newAnswer) ?? -1;
  if (existingIndex >= 0) {
    return switchSurveyBranch(messages, surveyId, existingIndex);
  }

  const synced = syncActiveBranchContinuation(messages);
  const syncedSurvey = synced[surveyIndex];
  if (syncedSurvey.role !== "survey") return null;

  const previousAnswer = syncedSurvey.answered ?? "";
  const currentTail = synced.slice(surveyIndex + 1);
  let branches = syncedSurvey.branches ? [...syncedSurvey.branches] : [];
  const previousIndex = branches.findIndex((branch) => branch.answer === previousAnswer);
  if (previousIndex >= 0) {
    branches[previousIndex] = { answer: previousAnswer, continuation: currentTail };
  } else {
    branches.push({ answer: previousAnswer, continuation: currentTail });
  }

  const prefix = synced.slice(0, surveyIndex + 1);
  const surveyCleared: SurveyMessage = {
    ...syncedSurvey,
    answered: undefined,
    branches,
    activeBranch: branches.length,
  };
  prefix[surveyIndex] = surveyCleared;
  return prefix;
}

/** After a forked answer succeeds, register the new branch and mark it active. */
export function commitSurveyForkBranch(
  messages: Message[],
  surveyId: string,
  answer: string
): Message[] {
  const surveyIndex = surveyMessageIndex(messages, surveyId);
  if (surveyIndex < 0) return messages;
  const survey = messages[surveyIndex];
  if (survey.role !== "survey") return messages;

  const tail = messages.slice(surveyIndex + 1);
  let branches = survey.branches ? [...survey.branches] : [];
  const idx = branches.findIndex((branch) => branch.answer === answer);
  if (idx >= 0) {
    branches[idx] = { answer, continuation: tail };
  } else {
    branches.push({ answer, continuation: tail });
  }
  const activeBranch = branches.findIndex((branch) => branch.answer === answer);
  return withSurveyAt(messages, surveyIndex, {
    answered: answer,
    branches,
    activeBranch: activeBranch >= 0 ? activeBranch : branches.length - 1,
  });
}

/** Whether this survey already has another saved answer path. */
export function surveyAnswerExistsInBranches(survey: SurveyMessage, answer: string): boolean {
  return Boolean(survey.branches?.some((branch) => branch.answer === answer));
}