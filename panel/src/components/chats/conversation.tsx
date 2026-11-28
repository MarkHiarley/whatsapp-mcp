"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";

import { MessageMedia } from "@/components/chats/message-media";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import type { Schema } from "@/lib/api";
import { bridgeGet, bridgePost } from "@/lib/client-api";
import { formatDateTime, formatDay, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

type ChatMessage = Schema["MessageListItem"];
type MessagePage = { messages: ChatMessage[]; has_more: boolean };

const PAGE_SIZE = 50;

function timestampValue(message: ChatMessage): number {
  const value = Date.parse(message.timestamp);
  return Number.isNaN(value) ? 0 : value;
}

function sortMessages(messages: ChatMessage[]): ChatMessage[] {
  return [...messages].sort((a, b) => {
    const byTime = timestampValue(a) - timestampValue(b);
    return byTime !== 0 ? byTime : a.id.localeCompare(b.id);
  });
}

function mergeMessages(
  current: ChatMessage[],
  incoming: ChatMessage[],
): ChatMessage[] {
  const serverOutgoing = incoming.filter((message) => message.is_from_me);
  const withoutConfirmedOptimistic = current.filter((message) => {
    if (!message.id.startsWith("local-")) {
      return true;
    }
    return !serverOutgoing.some(
      (server) =>
        server.content === message.content &&
        Math.abs(timestampValue(server) - timestampValue(message)) < 120_000,
    );
  });

  const byID = new Map(
    withoutConfirmedOptimistic.map((message) => [message.id, message]),
  );
  for (const message of incoming) {
    byID.set(message.id, message);
  }
  return sortMessages([...byID.values()]);
}

function scrollToBottom(element: HTMLDivElement | null) {
  if (element) {
    element.scrollTop = element.scrollHeight;
  }
}

export function Conversation({
  tenantId,
  jid,
  connected,
  initialMessages,
  initialHasMore,
}: {
  tenantId: string;
  jid: string;
  connected: boolean;
  initialMessages: ChatMessage[];
  initialHasMore: boolean;
}) {
  const [messages, setMessages] = useState(() => sortMessages(initialMessages));
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState("");
  const [syncError, setSyncError] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    const result = await bridgeGet<MessagePage>(
      `/tenants/${tenantId}/chats/${encodeURIComponent(jid)}/messages?limit=100`,
    );
    if (!mounted.current) {
      return;
    }
    if (!result.ok) {
      setSyncError(result.error);
      return;
    }
    setSyncError(null);
    setMessages((current) => mergeMessages(current, result.data.messages));
  }, [jid, tenantId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    scrollToBottom(scrollRef.current);
    const element = scrollRef.current;
    if (element) {
      stickToBottom.current = true;
    }
  }, []);

  useEffect(() => {
    if (stickToBottom.current) {
      scrollToBottom(scrollRef.current);
    }
  }, [messages]);

  useEffect(() => {
    const root = scrollRef.current;
    const target = bottomRef.current;
    if (!root || !target) {
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        setAtBottom(entry.isIntersecting);
      },
      { root, threshold: 0.1 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const source = new EventSource(
      `/api/bridge/tenants/${encodeURIComponent(tenantId)}/chats/${encodeURIComponent(jid)}/stream`,
    );

    source.addEventListener("message", (event) => {
      try {
        const message = JSON.parse(event.data) as ChatMessage;
        setMessages((current) => mergeMessages(current, [message]));
        setSyncError(null);
      } catch {
        setSyncError("Resposta inválida do stream.");
      }
    });
    source.onopen = () => setSyncError(null);
    source.onerror = () => setSyncError("Reconectando ao tempo real…");

    return () => source.close();
  }, [jid, tenantId]);

  const oldest = messages[0];

  async function loadOlder() {
    if (!oldest || !hasMore || loadingOlder) {
      return;
    }
    const element = scrollRef.current;
    const previousHeight = element?.scrollHeight ?? 0;
    const previousTop = element?.scrollTop ?? 0;
    setLoadingOlder(true);
    const result = await bridgeGet<MessagePage>(
      `/tenants/${tenantId}/chats/${encodeURIComponent(jid)}/messages?limit=${PAGE_SIZE}&before=${encodeURIComponent(oldest.timestamp)}`,
    );
    setLoadingOlder(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    setMessages((current) => mergeMessages(current, result.data.messages));
    setHasMore(result.data.has_more);
    requestAnimationFrame(() => {
      if (element) {
        element.scrollTop =
          previousTop + (element.scrollHeight - previousHeight);
      }
    });
  }

  async function send() {
    const text = draft.trim();
    if (!text || sending || !connected) {
      return;
    }

    const optimistic: ChatMessage = {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      chat_jid: jid,
      sender: "você",
      content: text,
      timestamp: new Date().toISOString(),
      is_from_me: true,
    };

    setDraft("");
    setSending(true);
    setMessages((current) => sortMessages([...current, optimistic]));
    stickToBottom.current = true;
    scrollToBottom(scrollRef.current);

    const result = await bridgePost<{ message: string }>(
      `/tenants/${tenantId}/send`,
      {
        recipient: jid,
        message: text,
      },
    );
    setSending(false);

    if (!result.ok) {
      setMessages((current) =>
        current.filter((message) => message.id !== optimistic.id),
      );
      setDraft(text);
      toast.error(result.error);
      return;
    }

    toast.success("Mensagem enviada.");
    window.setTimeout(() => void refresh(), 350);
  }

  function onScroll() {
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    const nearBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight < 96;
    stickToBottom.current = nearBottom;
  }

  const rendered = useMemo(() => {
    return messages.map((message, index) => {
      const day = formatDay(message.timestamp);
      const showDay =
        index === 0 || day !== formatDay(messages[index - 1].timestamp);
      const pending = message.id.startsWith("local-");
      return (
        <Fragment key={message.id}>
          {showDay ? (
            <div className="flex justify-center py-2">
              <span className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                {day}
              </span>
            </div>
          ) : null}
          <div
            className={cn(
              "flex",
              message.is_from_me ? "justify-end" : "justify-start",
            )}
          >
            <div
              className={cn(
                "max-w-[85%] min-w-0 rounded-lg px-3 py-2 text-sm shadow-xs sm:max-w-[70%]",
                message.is_from_me
                  ? "rounded-br-sm bg-primary text-primary-foreground"
                  : "rounded-bl-sm bg-muted text-foreground",
                pending && "opacity-70",
              )}
            >
              {!message.is_from_me ? (
                <p className="mb-0.5 truncate text-[11px] font-medium opacity-70">
                  {message.sender}
                </p>
              ) : null}

              <MessageMedia message={message} jid={jid} tenantId={tenantId} />

              {message.content ? (
                <p className="break-words whitespace-pre-wrap">
                  {message.content}
                </p>
              ) : message.media_type ? null : (
                <p className="text-xs italic opacity-70">(sem conteúdo)</p>
              )}

              <div className="mt-1 flex items-center justify-end gap-1">
                <span
                  className="text-[10px] opacity-60"
                  title={formatDateTime(message.timestamp)}
                >
                  {formatTime(message.timestamp)}
                </span>
                {pending ? (
                  <span className="text-[10px] opacity-60">enviando…</span>
                ) : null}
              </div>
            </div>
          </div>
        </Fragment>
      );
    });
  }, [jid, messages, tenantId]);

  return (
    <Card className="overflow-hidden">
      <CardHeader className="border-b">
        <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
          <span>
            {messages.length} mensagem{messages.length === 1 ? "" : "s"}
          </span>
          {syncError ? (
            <span
              className="max-w-full truncate text-xs font-normal text-muted-foreground"
              title={syncError}
            >
              atualização automática indisponível
            </span>
          ) : (
            <span className="text-xs font-normal text-muted-foreground">
              tempo real
            </span>
          )}
        </CardTitle>
      </CardHeader>

      <CardContent className="relative p-0">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="h-[55vh] min-h-[320px] space-y-3 overflow-y-auto overscroll-contain p-4"
          aria-live="polite"
          aria-relevant="additions"
        >
          {messages.length === 0 ? (
            <EmptyState
              title="Nenhuma mensagem"
              description="As mensagens aparecem aqui quando o bridge sincroniza esta conversa."
            />
          ) : (
            <>
              {hasMore ? (
                <div className="flex justify-center pb-2">
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => void loadOlder()}
                    disabled={loadingOlder}
                  >
                    {loadingOlder ? (
                      <Loader2 className="animate-spin" aria-hidden />
                    ) : null}
                    {loadingOlder ? "Carregando…" : "Carregar mais antigas"}
                  </Button>
                </div>
              ) : null}
              {rendered}
              <div ref={bottomRef} aria-hidden className="h-px w-full" />
            </>
          )}
        </div>

        {!atBottom ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
            <Button
              type="button"
              size="xs"
              variant="secondary"
              className="pointer-events-auto shadow-sm"
              onClick={() => {
                stickToBottom.current = true;
                scrollToBottom(scrollRef.current);
              }}
            >
              Novas mensagens
            </Button>
          </div>
        ) : null}
      </CardContent>

      <CardFooter className="flex-col items-stretch gap-2 bg-card">
        {connected ? null : (
          <p className="text-xs text-muted-foreground">
            Sessão não está conectada — o envio fica desabilitado até o
            pareamento terminar.
          </p>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
          className="space-y-2"
        >
          <Textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={
              connected
                ? "Escreva uma mensagem…"
                : "Conecte o WhatsApp para enviar mensagens"
            }
            disabled={!connected || sending}
            rows={2}
            className="min-h-16 resize-none"
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              {connected
                ? "Enter envia · Shift+Enter quebra linha"
                : "Envio disponível apenas com a sessão conectada."}
            </p>
            <Button
              type="submit"
              size="sm"
              disabled={!connected || sending || draft.trim().length === 0}
            >
              {sending ? (
                <Loader2 className="animate-spin" aria-hidden />
              ) : (
                <Send aria-hidden />
              )}
              {sending ? "Enviando…" : "Enviar"}
            </Button>
          </div>
        </form>
      </CardFooter>
    </Card>
  );
}
