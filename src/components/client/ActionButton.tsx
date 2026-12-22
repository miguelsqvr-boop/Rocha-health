"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { callApi } from "./api";
import { buttonClass, Spinner } from "@/components/ui";

export function ActionButton(props: {
  method: "POST" | "PATCH" | "DELETE";
  url: string;
  body?: unknown;
  children: ReactNode;
  confirm?: string;
  variant?: keyof typeof buttonClass;
  className?: string;
  successMessage?: string;
  /** What the button says while it works. */
  pendingLabel?: ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function run() {
    if (props.confirm && !window.confirm(props.confirm)) return;
    setMessage(null);
    setBusy(true);
    const result = await callApi<{ redirectTo?: string }>(props.method, props.url, props.body);
    setBusy(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.data.error ?? "Something went wrong." });
      return;
    }
    if (props.successMessage) setMessage({ ok: true, text: props.successMessage });
    startTransition(() => {
      if (result.data.redirectTo) router.push(result.data.redirectTo);
      router.refresh();
    });
  }

  return (
    <span className="inline-flex flex-col gap-1">
      <button type="button" onClick={run} disabled={pending || busy} className={props.className ?? buttonClass[props.variant ?? "secondary"]}>
        {pending || busy ? <><Spinner />{props.pendingLabel ?? props.children}</> : props.children}
      </button>
      {message && <span role="status" className={message.ok ? "text-xs text-good-ink" : "text-xs text-critical-ink"}>{message.text}</span>}
    </span>
  );
}
