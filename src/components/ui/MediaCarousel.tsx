import useEmblaCarousel from "embla-carousel-react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { AnimatedCounter } from "./AnimatedCounter";

export interface CarouselMediaItem {
  id: string;
  src: string;
  name: string;
  type?: string;
}

export function MediaCarousel({
  items,
  label,
  prevLabel,
  nextLabel,
  slideLabel,
}: {
  items: CarouselMediaItem[];
  label: string;
  prevLabel: string;
  nextLabel: string;
  slideLabel: (index: number, total: number) => string;
}) {
  const [emblaRef, emblaApi] = useEmblaCarousel({ loop: false, align: "start" });
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);

  const syncState = useCallback(() => {
    if (!emblaApi) return;
    setSelectedIndex(emblaApi.selectedScrollSnap());
    setCanPrev(emblaApi.canScrollPrev());
    setCanNext(emblaApi.canScrollNext());
  }, [emblaApi]);

  useEffect(() => {
    if (!emblaApi) return;
    syncState();
    emblaApi.on("select", syncState);
    emblaApi.on("reInit", syncState);
    return () => {
      emblaApi.off("select", syncState);
      emblaApi.off("reInit", syncState);
    };
  }, [emblaApi, syncState]);

  useEffect(() => {
    if (emblaApi) emblaApi.reInit();
  }, [emblaApi, items.length]);

  if (items.length === 0) return null;

  return (
    <section
      className="pp-carousel"
      aria-roledescription="carousel"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          emblaApi?.scrollPrev();
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          emblaApi?.scrollNext();
        }
      }}>
      <div className="pp-carousel-viewport" ref={emblaRef}>
        <div className="pp-carousel-track">
          {items.map((item, idx) => (
            <article
              key={item.id}
              className="pp-carousel-slide"
              aria-roledescription="slide"
              aria-label={slideLabel(idx + 1, items.length)}>
              {item.type?.startsWith("image/") ? (
                <img src={item.src} alt={item.name} />
              ) : item.type?.startsWith("video/") ? (
                <video src={item.src} controls muted />
              ) : item.type?.startsWith("audio/") ? (
                // biome-ignore lint/a11y/useMediaCaption: Local draft audio may not include a caption track.
                <audio src={item.src} controls aria-label={item.name} />
              ) : (
                <p>{item.name}</p>
              )}
            </article>
          ))}
        </div>
      </div>
      {items.length > 1 && (
        <div className="pp-carousel-controls">
          <div className="pp-carousel-nav-group">
            <button
              type="button"
              className="pp-carousel-btn"
              aria-label={prevLabel}
              disabled={!canPrev}
              onClick={() => emblaApi?.scrollPrev()}>
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="pp-carousel-btn"
              aria-label={nextLabel}
              disabled={!canNext}
              onClick={() => emblaApi?.scrollNext()}>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
          <div className="pp-carousel-dots" role="tablist" aria-label={label}>
            {items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                className="pp-carousel-dot"
                aria-selected={idx === selectedIndex}
                aria-current={idx === selectedIndex ? "true" : undefined}
                aria-label={slideLabel(idx + 1, items.length)}
                onClick={() => emblaApi?.scrollTo(idx)}
              />
            ))}
          </div>
          <span className="pp-carousel-counter">
            <AnimatedCounter value={selectedIndex + 1} max={items.length} />
          </span>
        </div>
      )}
    </section>
  );
}
