import { TOOL_SCHEMAS, type ToolName } from "./toolSchemas";

const ALLOWED = new Set<string>(Object.keys(TOOL_SCHEMAS));

/** The only operations the model may request. SQL and price-master writes are not in this set. */
export function isAllowedTool(name: string): name is ToolName {
  return ALLOWED.has(name);
}

export const CONFIRMATION_TOOLS = ["finalize_document", "cancel_document", "delete_document_draft"] as const;
export type ConfirmationTool = (typeof CONFIRMATION_TOOLS)[number];

export function requiresConfirmation(name: string): name is ConfirmationTool {
  return (CONFIRMATION_TOOLS as readonly string[]).includes(name);
}
