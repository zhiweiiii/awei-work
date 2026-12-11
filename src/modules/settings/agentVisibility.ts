export const CONVERSATION_AGENTS = ["claude", "codex", "agy", "dsh"] as const;

export type ConversationAgent = (typeof CONVERSATION_AGENTS)[number];

export const CONVERSATION_AGENT_LABELS: Record<ConversationAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  agy: "Antigravity CLI",
  dsh: "dsh",
};
