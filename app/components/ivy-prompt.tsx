"use client";

import type { RefObject } from "react";
import { ArrowDown, Sparkles } from "lucide-react";

export default function IvyPrompt({ value, onChange, onOpen, onSend, disabled, messageCount, buttonRef }: {
  value: string;
  onChange: (value: string) => void;
  onOpen: () => void;
  onSend: (prompt: string) => Promise<void>;
  disabled: boolean;
  messageCount: number;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  return <form className="fd-ivy-floating-pill" onClick={(event) => {
    const target = event.target as HTMLElement;
    if (!target.closest("input") && !target.closest("button")) onOpen();
  }} onSubmit={async (event) => {
    event.preventDefault();
    const prompt = value.trim();
    onOpen();
    if (prompt) await onSend(prompt);
  }}>
    <Sparkles className="fd-ivy-floating-icon" aria-hidden="true" />
    <label className="fd-sr-only" htmlFor="ivy-floating-input">Ask Ivy to refine a claim</label>
    <input id="ivy-floating-input" value={value} onChange={(event) => onChange(event.target.value)} maxLength={3000} placeholder="Ask Ivy to refine any of these claims or explore more ideas..." disabled={disabled} />
    {messageCount > 0 && <span className="fd-ivy-message-count">{messageCount} {messageCount === 1 ? "message" : "messages"}</span>}
    <button ref={buttonRef} type="submit" aria-label={value.trim() ? "Send message to Ivy" : "Open Refine with Ivy"} aria-expanded="false" aria-controls="ivy-refinement-panel" disabled={disabled}><ArrowDown aria-hidden="true" /></button>
  </form>;
}
