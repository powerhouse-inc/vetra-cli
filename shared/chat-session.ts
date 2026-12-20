import type { ChatSession } from "@powerhousedao/clint-common/document-models/chat-session";

export type ChatSessionDocument = ReturnType<
  typeof ChatSession.utils.createDocument
>;
export type ChatSessionState = ChatSessionDocument["state"]["global"];
export type Message = ChatSessionState["messages"][number];
export type ContentPart = Message["content"][number];
export type TurnFailure = NonNullable<Message["failure"]>;
