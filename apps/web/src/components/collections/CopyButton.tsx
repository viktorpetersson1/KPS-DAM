"use client";

/**
 * Copy-to-clipboard button for the public share URL. Clipboard API only
 * (localhost + https are both secure contexts); brief "Copied" feedback.
 */
import { useRef, useState } from "react";

import { Button } from "@/components/ui/Button";

export function CopyButton({ value }: { value: string }) {
  const [label, setLabel] = useState<"Copy link" | "Copied" | "Copy failed">("Copy link");
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setLabel("Copied");
    } catch {
      setLabel("Copy failed");
    }
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setLabel("Copy link"), 2000);
  }

  return (
    <Button variant="ghost" type="button" onClick={copy} aria-live="polite">
      {label}
    </Button>
  );
}
