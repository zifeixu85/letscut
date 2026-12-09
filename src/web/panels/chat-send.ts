/** Why the chat does not send right now, or null when it does: the send button and Enter (and the starters) go by it. */
export type SendBlock = "readOnly" | "attaching" | "empty" | "unavailable";

export interface SendState {
  /** the project is open read-only elsewhere */
  readOnly: boolean;
  /** an attachment is still being added */
  attaching: boolean;
  /** no words and no file */
  empty: boolean;
  /** a turn is running: the message queues, whatever the status says */
  running: boolean;
  /** the chosen AI is installed and signed in, as last checked */
  ready: boolean;
}

export function sendBlock(s: SendState): SendBlock | null {
  if (s.readOnly) return "readOnly";
  if (s.attaching) return "attaching";
  if (s.empty) return "empty";
  if (!s.running && !s.ready) return "unavailable";
  return null;
}
