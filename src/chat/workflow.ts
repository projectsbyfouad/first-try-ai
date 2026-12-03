/**
 * Derive chat workflow stage and survey counters from the active message path.
 * Used when loading a thread and when switching survey branches.
 */
import { answeredSurveyCount, surveyAnswersFromMessages } from "./forking";
import type { Message, Stage } from "./types";

export function deriveWorkflowFromMessages(
  restoredMessages: Message[],
  orientation: unknown
): {
  stage: Stage;
  surveyAnswers: { question: string; answer: string }[];
  surveyIndex: number;
  idea: string;
  revision: string;
} {
  const answers = surveyAnswersFromMessages(restoredMessages);
  const pendingSurvey = [...restoredMessages].reverse().find(
    (message) => message.role === "survey" && !message.answered
  );
  const pendingPrompt = [...restoredMessages].reverse().find(
    (message) => message.role === "prompt" && !message.approved
  );
  const hasOrientation =
    orientation === "square" || orientation === "landscape" || orientation === "portrait";

  const idea =
    restoredMessages.find((message) => message.role === "user")?.text ?? "";

  const lastImagesIndex = restoredMessages.reduce(
    (found, message, index) => (message.role === "images" ? index : found),
    -1
  );
  const revision =
    lastImagesIndex >= 0
      ? (restoredMessages
          .slice(lastImagesIndex + 1)
          .find((message) => message.role === "user")?.text ?? "")
      : "";

  const stage: Stage = !hasOrientation
    ? "orientation"
    : pendingSurvey
      ? "survey"
      : pendingPrompt
        ? "prompt"
        : restoredMessages.some((message) => message.role === "images")
          ? "results"
          : "chatting";

  return {
    stage,
    surveyAnswers: answers,
    surveyIndex: answeredSurveyCount(restoredMessages),
    idea,
    revision,
  };
}