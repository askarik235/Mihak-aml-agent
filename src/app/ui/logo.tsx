// The logo: the Arabic letter م (meem), the first letter of محك, wrapped around
// a mihak: the dark stone a goldsmith rubs gold on to test it. The streaks on
// the stone are that gold.
import { useId } from "react";

// One stroke, in the order a hand writes it: around the stone, then the tail.
const LETTER = "M35.96 40.52A21 16.2 -14 1 1 41.04 7.48A21 16.2 -14 1 1 35.96 40.52H21C12.5 40.5 8.5 44.5 8.5 52.5V63";
const STONE = "M-29 1C-29 -12 -16 -20.4 0 -20.8C17 -21.2 29 -12.5 29 -.5C29 12.5 16 20.6 0 20.8C-16.5 21 -29 13 -29 1Z";
/** Each streak: how far across the stone, and how wide. */
const STREAKS = [[-7, 4], [-0.5, 2.8], [4.8, 1.8]];

/** `size` is the height. `empty`: nothing checked yet. `done` is the same for every result: it says "checked", never what came out. */
export function Mark({ size = 34, state = "done", className = "" }: { size?: number; state?: "empty" | "working" | "done"; className?: string }) {
  const id = useId();
  // The stone needs room. Small, the letter stands alone and a little heavier.
  const stone = size >= 48;
  return (
    <svg viewBox="3.5 3 60 60" width={`${size / 16}rem`} height={`${size / 16}rem`} aria-hidden="true" fill="none" strokeWidth={stone ? 6.4 : 7.6} className={`shrink-0 ${className}`}>
      <path d={LETTER} stroke="var(--color-line)" />
      {/* The invisible square matters: a mask ends at the shape's box, which leaves out half the stroke. */}
      {state === "done" && (
        <g className="uncover">
          <path d="M3.5 3h60v60h-60z" />
          <path d={LETTER} stroke="var(--color-gold)" />
        </g>
      )}
      {/* While Mihak works, light writes the letter and the gold is rubbed on the stone. */}
      {state === "working" && <path d={LETTER} stroke="var(--color-gold)" pathLength={1} className="groove" />}
      {stone && (
        <>
          <clipPath id={id}>
            <path d={STONE} transform="translate(38.5 24) rotate(-14) scale(.5 .52)" />
          </clipPath>
          <g clipPath={`url(#${id})`}>
            <path d="M20 8H58V40H20Z" fill="var(--color-line)" />
            {state !== "empty" && (
              <g transform="translate(38.5 24) rotate(24)" fill="var(--color-gold)">
                {STREAKS.map(([x, width], i) => (
                  <path key={x} d={`M${x} -15h${width}v30h-${width}z`} className={state === "working" ? "rub" : undefined} style={{ animationDelay: `${i * 220}ms` }} />
                ))}
              </g>
            )}
          </g>
        </>
      )}
    </svg>
  );
}
