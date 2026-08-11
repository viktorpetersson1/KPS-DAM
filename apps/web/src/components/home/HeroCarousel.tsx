"use client";

/**
 * Homepage hero carousel — five rolling slides in the style of kpsworld.com's
 * full-width project sliders (Viktor, 2026-08-10). Slide 1 is the portal
 * welcome + search; slides 2–5 carry the company's purpose, identity,
 * heritage and values (copy sourced verbatim from kpsworld.com/about) over
 * real project photography.
 *
 * Behaviour: cross-fade, auto-advance every 6.5s, pauses while hovered or
 * focused (presenter-friendly), dot + arrow navigation, keyboard accessible.
 * All slide images live in /public/brand (exported from ingested originals).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";

interface Slide {
  key: string;
  image: string;
  kicker?: string;
  title: string;
  subtitle: string;
  cta?: { label: string; href: string };
  /** Slide 1 renders the asset search box instead of a CTA button. */
  withSearch?: boolean;
}

const SLIDES: Slide[] = [
  {
    key: "welcome",
    image: "/brand/hero.jpg",
    title: "Welcome to our brand portal",
    subtitle:
      "Find, download and share KPS and Mart brand assets — photography, guidelines, templates, videos and more.",
    withSearch: true,
  },
  {
    key: "purpose",
    image: "/brand/hero-2.jpg",
    kicker: "Our purpose",
    title: "Every space holds the opportunity for something remarkable",
    subtitle:
      "We bring commercial spaces to life by tapping into trends, innovations and resources.",
    cta: { label: "Explore projects", href: "/media?subtype=Project+Photography" },
  },
  {
    key: "identity",
    image: "/brand/hero-3.jpg",
    kicker: "Who we are",
    title: "Intelligence, resourcefulness and creativity",
    subtitle: "Commercial design and fit-out services for the world's leading brands.",
    cta: { label: "Brand guidelines", href: "/media?subtype=Brand+Guideline" },
  },
  {
    key: "heritage",
    image: "/brand/hero-4.jpg",
    kicker: "Since 1992",
    title: "Reinventing spaces for over 30 years",
    subtitle: "Improving the way people live, work, learn and play.",
    cta: { label: "All photography", href: "/media?type=Photography" },
  },
  {
    key: "values",
    image: "/brand/hero-5.jpg",
    kicker: "Our values",
    title: "We build trust",
    subtitle:
      "Lifelong friendships · Rebellious optimism · Practical simplicity · Ever-better quality · Responsive service",
    cta: { label: "Meet our people", href: "/media?subtype=Staff+Photography" },
  },
];

const INTERVAL_MS = 6500;

export function HeroCarousel() {
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const go = useCallback((index: number) => {
    setActive((index + SLIDES.length) % SLIDES.length);
  }, []);

  useEffect(() => {
    if (paused) return;
    timer.current = setInterval(() => {
      setActive((current) => (current + 1) % SLIDES.length);
    }, INTERVAL_MS);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [paused]);

  return (
    <section
      className="hero-carousel"
      aria-roledescription="carousel"
      aria-label="KPS brand highlights"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {SLIDES.map((slide, index) => (
        <div
          key={slide.key}
          className={`hero-slide${index === active ? " hero-slide--active" : ""}`}
          style={{ backgroundImage: `url(${slide.image})` }}
          aria-hidden={index !== active}
          role="group"
          aria-roledescription="slide"
          aria-label={`${index + 1} of ${SLIDES.length}`}
        >
          <div className="container hero-slide__content">
            {slide.kicker && <p className="hero-slide__kicker">{slide.kicker}</p>}
            <h1 className="hero__title">{slide.title}</h1>
            <p className="hero__subtitle">{slide.subtitle}</p>
            {slide.withSearch ? (
              <>
                <form
                  action="/media"
                  method="get"
                  className="search-box hero__search"
                  role="search"
                >
                  <svg
                    className="search-box__icon"
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                  >
                    <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" />
                    <path
                      d="M11 11l3.5 3.5"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                  <input
                    type="search"
                    name="q"
                    placeholder="Search or describe an asset"
                    aria-label="Search assets"
                    className="input search-box__input"
                    autoComplete="off"
                    tabIndex={index === active ? 0 : -1}
                  />
                </form>
                <Link
                  href="/media"
                  className="btn--hero"
                  tabIndex={index === active ? 0 : -1}
                >
                  Go to all assets
                </Link>
              </>
            ) : (
              slide.cta && (
                <Link
                  href={slide.cta.href}
                  className="btn--hero"
                  tabIndex={index === active ? 0 : -1}
                >
                  {slide.cta.label}
                </Link>
              )
            )}
          </div>
        </div>
      ))}

      {/* Controls cluster, bottom-right (kpsworld.com style): clean SVG
          chevrons + slide counter, out of the copy's way. */}
      <div className="hero-carousel__controls">
        <button
          type="button"
          className="hero-carousel__arrow"
          aria-label="Previous slide"
          onClick={() => go(active - 1)}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M10 3 5 8l5 5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <span className="hero-carousel__count" aria-hidden="true">
          {active + 1} / {SLIDES.length}
        </span>
        <button
          type="button"
          className="hero-carousel__arrow"
          aria-label="Next slide"
          onClick={() => go(active + 1)}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="m6 3 5 5-5 5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>

      <div className="hero-carousel__dots" role="tablist" aria-label="Slides">
        {SLIDES.map((slide, index) => (
          <button
            key={slide.key}
            type="button"
            role="tab"
            aria-selected={index === active}
            aria-label={`Go to slide ${index + 1}`}
            className={`hero-carousel__dot${index === active ? " hero-carousel__dot--active" : ""}`}
            onClick={() => go(index)}
          />
        ))}
      </div>
    </section>
  );
}
