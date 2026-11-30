"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { shortenAddress } from "@sorosave/sdk";
import { connectWallet, getPublicKey, signMessage } from "@/lib/wallet";

export interface ChatMessage {
  id: string;
  groupId: number;
  sender: string;
  text: string;
  /** Freighter signature over `${groupId}:${sentAt}:${text}`, base64. */
  signature: string;
  sentAt: number;
}

/**
 * Off-chain message transport. The chat UI only depends on this interface,
 * so the default local polling store below can be swapped for a hosted
 * off-chain service (Gun.js, Matrix, a WebSocket relay, ...) without
 * touching the component.
 */
export interface ChatTransport {
  fetchMessages(groupId: number): Promise<ChatMessage[]>;
  sendMessage(message: ChatMessage): Promise<void>;
}

const STORAGE_PREFIX = "sorosave-chat-";

function readStore(groupId: number): ChatMessage[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + groupId);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Default transport: an off-chain, browser-local message store synced by
 * polling. Messages are kept per group and every message carries the
 * sender's wallet signature, so a relay/server transport can verify
 * authorship before accepting or redistributing a message.
 */
export const localPollingTransport: ChatTransport = {
  async fetchMessages(groupId) {
    return readStore(groupId).sort((a, b) => a.sentAt - b.sentAt);
  },
  async sendMessage(message) {
    const messages = readStore(message.groupId);
    messages.push(message);
    window.localStorage.setItem(
      STORAGE_PREFIX + message.groupId,
      JSON.stringify(messages)
    );
  },
};

interface GroupChatProps {
  groupId: number;
  members: string[];
  transport?: ChatTransport;
  pollIntervalMs?: number;
}

export function GroupChat({
  groupId,
  members,
  transport = localPollingTransport,
  pollIntervalMs = 3000,
}: GroupChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    const next = await transport.fetchMessages(groupId);
    setMessages(next);
  }, [transport, groupId]);

  // Polling sync: initial load, interval refresh, and instant refresh when
  // another tab writes to the same group's store.
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, pollIntervalMs);
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_PREFIX + groupId) refresh();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      clearInterval(timer);
      window.removeEventListener("storage", onStorage);
    };
  }, [refresh, groupId, pollIntervalMs]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages]);

  async function handleSend(event: React.FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setError(null);
    setSending(true);
    try {
      let sender = await getPublicKey();
      if (!sender) sender = await connectWallet();
      if (!sender) {
        setError("Connect your wallet to post a message.");
        return;
      }
      if (members.length > 0 && !members.includes(sender)) {
        setError("Only group members can post messages.");
        return;
      }
      const sentAt = Date.now();
      const signature = await signMessage(`${groupId}:${sentAt}:${text}`);
      if (!signature) {
        setError("Message signing was cancelled or failed.");
        return;
      }
      await transport.sendMessage({
        id: `${sender}-${sentAt}`,
        groupId,
        sender,
        text,
        signature,
        sentAt,
      });
      setDraft("");
      await refresh();
    } catch (err) {
      console.error("Failed to send message:", err);
      setError("Failed to send message. Please try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="bg-white rounded-xl shadow-sm border p-6">
      <h3 className="text-lg font-semibold text-gray-900 mb-4">Group Chat</h3>

      <div
        ref={listRef}
        className="space-y-3 h-64 overflow-y-auto pr-1 mb-4"
      >
        {messages.length === 0 && (
          <p className="text-sm text-gray-500">
            No messages yet. Start the conversation.
          </p>
        )}
        {messages.map((message) => (
          <div key={message.id} className="border-b last:border-0 pb-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-gray-900">
                {shortenAddress(message.sender, 6)}
              </span>
              <span className="text-xs text-gray-400">
                {new Date(message.sentAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            </div>
            <p className="text-sm text-gray-700 mt-0.5 break-words">
              {message.text}
            </p>
          </div>
        ))}
      </div>

      {error && <p className="text-sm text-red-600 mb-2">{error}</p>}

      <form onSubmit={handleSend} className="flex space-x-2">
        <input
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Message the group..."
          className="flex-1 border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
        />
        <button
          type="submit"
          disabled={sending || !draft.trim()}
          className="bg-primary-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-primary-700 transition-colors disabled:opacity-50"
        >
          {sending ? "Signing..." : "Send"}
        </button>
      </form>
      <p className="text-xs text-gray-400 mt-2">
        Messages are stored off-chain and signed by your wallet.
      </p>
    </div>
  );
}
