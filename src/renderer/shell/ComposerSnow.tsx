/**
 * Holiday snow lying on home's composer. It slides off, a few clumps falling after it, once there
 * are words in the box, and settles back when the box is empty again.
 */
import { type CSSProperties, type JSX, useEffect, useState } from "react";

/** The cap and the shaded band along its foot, drawn for a 680pt composer and stretched to its width. */
const CAP_PATH =
  "M22 20 C26.42 18.91 39.67 14.41 48.5 13.46 C57.33 12.5 66.17 14.58 75 14.27 C83.83 13.95 92.67 12.11 101.5 11.59 C110.33 11.06 119.17 11.72 128 11.11 C136.83 10.5 145.67 8.79 154.5 7.93 C163.33 7.07 172.17 5.59 181 5.96 C189.83 6.33 198.67 9.5 207.5 10.16 C216.33 10.82 225.17 10.47 234 9.93 C242.83 9.38 251.67 7.34 260.5 6.89 C269.33 6.45 278.17 6.76 287 7.25 C295.83 7.74 304.67 10.06 313.5 9.83 C322.33 9.6 331.17 6.21 340 5.88 C348.83 5.56 357.67 7 366.5 7.87 C375.33 8.74 384.17 11.32 393 11.1 C401.83 10.88 410.67 7.28 419.5 6.53 C428.33 5.78 437.17 6.48 446 6.6 C454.83 6.71 463.67 7.19 472.5 7.2 C481.33 7.22 490.17 6.66 499 6.68 C507.83 6.7 516.67 6.64 525.5 7.3 C534.33 7.96 543.17 9.92 552 10.63 C560.83 11.34 569.67 11.33 578.5 11.56 C587.33 11.78 596.17 11.49 605 11.97 C613.83 12.46 622.67 13.12 631.5 14.46 C640.33 15.8 653.58 19.08 658 20Z";
const SHADE_PATH =
  "M36 20 C41.63 19.4 58.52 17.06 69.78 16.43 C81.04 15.79 92.3 16.2 103.56 16.19 C114.81 16.18 126.07 16.72 137.33 16.36 C148.59 16.01 159.85 14.46 171.11 14.07 C182.37 13.69 193.63 13.94 204.89 14.07 C216.15 14.19 227.41 14.47 238.67 14.82 C249.93 15.16 261.19 16.02 272.44 16.13 C283.7 16.24 294.96 15.73 306.22 15.49 C317.48 15.24 328.74 14.69 340 14.65 C351.26 14.6 362.52 15.19 373.78 15.21 C385.04 15.23 396.3 14.55 407.56 14.78 C418.81 15.01 430.07 16.38 441.33 16.59 C452.59 16.81 463.85 16.14 475.11 16.08 C486.37 16.01 497.63 16.18 508.89 16.18 C520.15 16.19 531.41 15.93 542.67 16.08 C553.93 16.24 565.19 16.85 576.44 17.1 C587.7 17.35 598.96 17.09 610.22 17.58 C621.48 18.06 638.37 19.6 644 20Z";
const CLUMP_COUNT = 9;
/** Where along the composer each clump falls from, in percent, and how far apart they start, in ms. */
const CLUMP_FIRST = 5;
const CLUMP_SPACING = 10.5;
const CLUMP_STAGGER_MS = 35;

/** The clumps that fall when the snow slides off: uneven in place, size and timing, the same every time. */
const CLUMPS: readonly CSSProperties[] = Array.from({ length: CLUMP_COUNT }, (_, clump) => ({
  left: `${CLUMP_FIRST + clump * CLUMP_SPACING + (clump % 2) * 2.5}%`,
  width: 5 + (clump % 3) * 2,
  height: 4 + (clump % 3) * 2 - (clump % 2),
  rotate: `${clump * 23}deg`,
  animationDelay: `${((clump * 4) % CLUMP_COUNT) * CLUMP_STAGGER_MS}ms`,
}));

export function ComposerSnow({ melted }: { melted: boolean }): JSX.Element {
  // Clumps fall only from snow that lay there: a box that opens with words in it starts bare.
  const [lay, setLay] = useState(!melted);
  useEffect(() => {
    if (!melted) setLay(true);
  }, [melted]);
  return (
    <div data-composer-snow data-melted={melted || undefined} className="composer-snow" aria-hidden="true">
      <svg
        className="composer-snow-cap"
        viewBox="0 0 680 21"
        preserveAspectRatio="none"
        overflow="visible"
        aria-hidden="true"
      >
        <path className="composer-snow-top" d={CAP_PATH} />
        <path className="composer-snow-shade" d={SHADE_PATH} />
      </svg>
      {lay && CLUMPS.map((clump) => <i key={clump.left} className="composer-snow-clump" style={clump} />)}
    </div>
  );
}
