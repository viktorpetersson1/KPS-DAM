"use client";

/**
 * Netflix-style horizontal card row (Viktor, 2026-08-10): cards scroll
 * sideways in a full-width rail instead of wrapping in a grid — no dead
 * whitespace on wide screens, and rows can grow without reflowing the page.
 *
 * Scroll-snap + arrow buttons (scroll by ~90% of the visible rail). The right
 * edge fades to hint at more content. Children are the cards (server-rendered
 * — this wrapper only owns the scroll chrome).
 */
import { useCallback, useEffect, useRef, useState } from "react";

export function CardRow({ children }: { children: React.ReactNode }) {
  const rail = useRef<HTMLDivElement>(null);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);

  const update = useCallback(() => {
    const el = rail.current;
    if (!el) return;
    setCanPrev(el.scrollLeft > 8);
    setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 8);
  }, []);

  useEffect(() => {
    update();
    const el = rail.current;
    if (!el) return;
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [update]);

  const scrollBy = (direction: 1 | -1) => {
    const el = rail.current;
    if (!el) return;
    el.scrollBy({ left: direction * el.clientWidth * 0.9, behavior: "smooth" });
  };

  return (
    <div className="card-row">
      {canPrev && (
        <button
          type="button"
          className="card-row__arrow card-row__arrow--prev"
          aria-label="Scroll back"
          onClick={() => scrollBy(-1)}
        >
          ‹
        </button>
      )}
      <div className="card-row__rail" ref={rail}>
        {children}
      </div>
      {canNext && (
        <button
          type="button"
          className="card-row__arrow card-row__arrow--next"
          aria-label="Scroll forward"
          onClick={() => scrollBy(1)}
        >
          ›
        </button>
      )}
    </div>
  );
}
