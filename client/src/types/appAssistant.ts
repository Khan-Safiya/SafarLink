/** A doc chunk the assistant cited; `n` matches the `[n]` marker in the answer. */
export interface AssistantSource {
  n: number;
  title: string;
  path: string;
  heading: string;
}

export interface AppAssistantResponse {
  answer: string;
  topic_allowed: boolean;
  /** Present since the docs-grounded assistant; empty when it refused or didn't know. */
  sources?: AssistantSource[];
}
