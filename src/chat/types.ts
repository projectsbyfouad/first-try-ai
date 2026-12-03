/** Shared chat message shapes persisted in chat_threads.messages (jsonb). */
export type Orientation = "square" | "landscape" | "portrait";

export type SurveyBranch = {
  answer: string;
  continuation: Message[];
};

export type Message =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; text: string; alert?: boolean }
  | {
      id: string;
      role: "survey";
      question: string;
      options: [string, string, string];
      answered?: string;
      branches?: SurveyBranch[];
      activeBranch?: number;
    }
  | { id: string; role: "prompt"; text: string; approved?: boolean }
  | { id: string; role: "images"; urls: string[]; models: string[]; imageIds?: string[] };

export type Stage =
  | "idle"
  | "orientation"
  | "chatting"
  | "survey"
  | "thinking"
  | "prompt"
  | "generating"
  | "results";