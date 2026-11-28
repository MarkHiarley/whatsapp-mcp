import Link from "next/link";
import { connection } from "next/server";
import { ChevronLeft, Users } from "lucide-react";

import { Conversation } from "@/components/chats/conversation";
import { ErrorState } from "@/components/error-state";
import { StatusBadge } from "@/components/status-badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { loadChats, loadMessages, loadStatus } from "@/lib/api";
import { initials, phoneFromJid } from "@/lib/format";
import { requireTenantContext } from "@/lib/session";

export const instant = false;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export default async function ChatDetailPage({ params }: { params: Promise<{ jid: string }> }) {
  await connection();

  const { tenantId } = await requireTenantContext();
  const { jid: rawJid } = await params;
  const jid = safeDecode(rawJid);

  const [messagesResult, statusResult, chatsResult] = await Promise.all([
    loadMessages(jid),
    loadStatus(),
    loadChats(jid, 10),
  ]);

  const chat = chatsResult.ok ? chatsResult.data.find((item) => item.jid === jid) : undefined;
  const title = chat?.name || phoneFromJid(jid);
  const connected = statusResult.ok && statusResult.data.status === "connected";

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-2">
        <Link href="/chats" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          <ChevronLeft aria-hidden />
          Conversas
        </Link>
        {statusResult.ok ? <StatusBadge status={statusResult.data.status} /> : null}
      </div>

      <div className="mb-4 flex items-center gap-3">
        <Avatar size="lg">
          <AvatarFallback>{initials(title)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 font-heading text-lg font-semibold">
            <span className="truncate">{title}</span>
            {chat?.is_group ? (
              <Badge variant="secondary" className="gap-1">
                <Users className="size-3" aria-hidden />
                grupo
              </Badge>
            ) : null}
          </h1>
          <p className="truncate font-mono text-xs text-muted-foreground">{jid}</p>
        </div>
      </div>

      {messagesResult.ok ? (
        <Conversation
          tenantId={tenantId}
          jid={jid}
          connected={connected}
          initialMessages={messagesResult.data.messages}
          initialHasMore={messagesResult.data.hasMore}
        />
      ) : (
        <ErrorState message={messagesResult.error} code={messagesResult.code} />
      )}
    </>
  );
}
