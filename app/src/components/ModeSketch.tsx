import { cloneElement, type ReactElement } from 'react';
import { Circle, Ellipse, G, Line, Path, Polygon, Rect } from 'react-native-svg';

import type { GameKind } from '@/hooks/useOpenGame';
import { INK, polar, SketchLayer, toPoints, type Point, type SketchDraw } from './sketch';

export type ModeKind = GameKind | 'duel' | 'live' | 'street';

/**
 * A shape drawn the house way: washed body with a firm outline, plus its faint echo.
 * The echo sits in its own group, so a shape that has its own transform keeps it.
 */
function Inked({ shape, color, fill = INK.wash }: { shape: ReactElement; color: string; fill?: number }) {
  return (
    <>
      {cloneElement(shape as ReactElement<Record<string, unknown>>, { fill: color, fillOpacity: fill, strokeWidth: INK.stroke })}
      <G transform={INK.echo.transform}>
        {cloneElement(shape as ReactElement<Record<string, unknown>>, {
          fill: 'none',
          strokeWidth: INK.echo.width,
          strokeOpacity: INK.echo.opacity,
        })}
      </G>
    </>
  );
}

/** Parallel hatch lines from (x, y0) up to (x + dx, y1), one every `step`, for shading. */
const hatch = (from: number, to: number, step: number, y0: number, y1: number, dx: number) =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => {
    const x = from + i * step;
    return (
      <Line key={x} x1={x} y1={y0} x2={x + dx} y2={y1} strokeWidth={INK.hatch.width} strokeOpacity={INK.hatch.opacity} />
    );
  });

// ─── True or False (blitz): a stopwatch mid-sweep, with a tick card and a cross card ───

const WATCH = { cx: 82, cy: 32, r: 27 };
const SWEEP = (() => {
  const { cx, cy, r } = WATCH;
  const inner = r - 2;
  return `M${cx} ${cy} L${cx} ${cy - inner} A ${inner} ${inner} 0 0 1 ${cx + inner} ${cy} Z`;
})();

function Stopwatch({ color, clipId }: { color: string; clipId: string }) {
  const { cx, cy, r } = WATCH;
  const ticks = Array.from({ length: 12 }, (_, i) => i * 30);
  const [hx, hy] = polar(cx, cy, r - 6, -20);
  const [bx, by] = polar(cx, cy, r + 2, -45);
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round">
      {/* The two answer cards, fanned out to the left */}
      <G transform="rotate(-14 44 16)">
        <Inked color={color} shape={<Rect x={35} y={5} width={18} height={22} rx={3} />} />
        <Path d="M39.5 16.5 L42.5 20 L48.5 12" fill="none" strokeWidth={2} />
      </G>
      <G transform="rotate(10 46 46)">
        <Inked color={color} shape={<Rect x={37} y={35} width={18} height={22} rx={3} />} />
        <Path d="M42 42 L50 50 M50 42 L42 50" fill="none" strokeWidth={2} />
      </G>
      {/* Crown and side button */}
      <Rect x={cx - 2} y={cy - r - 7} width={4} height={6} fill={color} fillOpacity={INK.wash} strokeWidth={1.4} />
      <Rect x={cx - 5} y={cy - r - 10} width={10} height={4} rx={1.2} fill={color} fillOpacity={INK.solid} strokeWidth={1.2} />
      <G transform={`rotate(45 ${bx} ${by})`}>
        <Rect x={bx - 2.5} y={by - 2.5} width={5} height={4} rx={1} fill={color} fillOpacity={INK.solid} strokeWidth={1.2} />
      </G>
      <Inked color={color} shape={<Circle cx={cx} cy={cy} r={r} />} />
      {/* The quarter already gone, shaded */}
      <G clipPath={`url(#${clipId})`}>{hatch(cx - 24, cx + 24, 3.2, cy + 2, cy - r, 12)}</G>
      {ticks.map((a) => {
        const long = a % 90 === 0;
        const [x1, y1] = polar(cx, cy, r - 3, a);
        const [x2, y2] = polar(cx, cy, r - (long ? 8 : 6), a);
        return <Line key={a} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={long ? 1.6 : 1} />;
      })}
      <Line x1={cx} y1={cy} x2={hx} y2={hy} strokeWidth={2} />
      <Circle cx={cx} cy={cy} r={2.2} fill={color} strokeWidth={1} />
    </G>
  );
}

// ─── Word game (wordle): a tilted grid of guesses ───

const TILE = 12;
const TILE_GAP = 2.5;

function WordGrid({ color }: { color: string }) {
  // Row 0: a first guess, some letters right, some close, some wrong. Row 1: solved. Row 2: still empty.
  const rows: number[][] = [
    [INK.solid, INK.wash * 3, 0, INK.solid, 0],
    [INK.solid, INK.solid, INK.solid, INK.solid, INK.solid],
    [0, 0, 0, 0, 0],
  ];
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round" transform="rotate(-8 80 22)">
      {rows.map((row, r) =>
        row.map((fill, c) => {
          const x = 46 + c * (TILE + TILE_GAP);
          const y = 2 + r * (TILE + TILE_GAP);
          return (
            <Inked
              key={`${r}-${c}`}
              color={color}
              fill={fill || INK.wash}
              shape={<Rect x={x} y={y} width={TILE} height={TILE} rx={2} />}
            />
          );
        }),
      )}
      {/* A cursor in the empty row: the next guess */}
      <Line x1={46 + TILE / 2} y1={2 + 2 * (TILE + TILE_GAP) + 3} x2={46 + TILE / 2} y2={2 + 2 * (TILE + TILE_GAP) + TILE - 3} strokeWidth={1.4} />
    </G>
  );
}

// ─── Find the four (groups): two groups already found, the loose tiles below, one picked up ───

const BAR = { x: 46, w: 72, h: 13 };
const LOOSE = 14;

function Board({ color }: { color: string }) {
  // Four short dashes in a bar: the four words of a found group.
  const words = (y: number) =>
    [0, 1, 2, 3].map((i) => {
      const x = BAR.x + 6 + i * 16.5;
      return <Line key={i} x1={x} y1={y} x2={x + 9} y2={y} strokeWidth={1.4} />;
    });
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round" transform="rotate(6 80 24)">
      <Inked color={color} fill={INK.solid} shape={<Rect x={BAR.x} y={-4} width={BAR.w} height={BAR.h} rx={3} />} />
      <Inked color={color} shape={<Rect x={BAR.x} y={12} width={BAR.w} height={BAR.h} rx={3} />} />
      {words(18.5)}
      {/* The tiles still to sort; the third is being picked up */}
      {[0, 1, 3, 4].map((i) => (
        <Inked
          key={i}
          color={color}
          shape={<Rect x={BAR.x + i * (LOOSE + 2.5)} y={30} width={LOOSE} height={LOOSE} rx={2.5} />}
        />
      ))}
      <G transform={`rotate(-14 ${BAR.x + 2 * (LOOSE + 2.5) + LOOSE / 2} 33)`}>
        <Inked
          color={color}
          fill={INK.wash * 3}
          shape={<Rect x={BAR.x + 2 * (LOOSE + 2.5)} y={26} width={LOOSE} height={LOOSE} rx={2.5} />}
        />
      </G>
      {/* Its shadow on the board */}
      <Line x1={BAR.x + 2 * (LOOSE + 2.5) + 2} y1={46.5} x2={BAR.x + 2 * (LOOSE + 2.5) + LOOSE - 2} y2={46.5} strokeWidth={1} strokeOpacity={0.6} />
    </G>
  );
}

// ─── Guess the player: a football shirt with a "?" for the number, blurred at the hem ───

const SHIRT = 'M70 2 Q80 10 90 2 L104 6 L114 20 L104 26 L100 21 L100 62 L60 62 L60 21 L56 26 L46 20 L56 6 Z';

function Shirt({ color, clipId }: { color: string; clipId: string }) {
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round" transform="rotate(8 80 32)">
      <Inked color={color} shape={<Path d={SHIRT} />} />
      {/* Collar and cuffs */}
      <Path d="M70 2 Q80 13 90 2" fill="none" strokeWidth={1.4} />
      <Line x1={49} y1={16} x2={58.5} y2={22} strokeWidth={1.2} />
      <Line x1={111} y1={16} x2={101.5} y2={22} strokeWidth={1.2} />
      {/* The number nobody knows yet */}
      <Path d="M73.5 28 Q73.5 21.5 80 21.5 Q86.5 21.5 86.5 27.5 Q86.5 31.5 81.5 33.5 Q80 34.5 80 38.5" fill="none" strokeWidth={2.6} />
      <Circle cx={80} cy={44} r={1.6} fill={color} strokeWidth={1} />
      {/* The photo's blur, creeping up from the hem */}
      <G clipPath={`url(#${clipId})`}>{hatch(46, 104, 3.4, 64, 48, 9)}</G>
    </G>
  );
}

// ─── Duel: two bolts meeting head-on, with a burst where they clash ───

/** A lightning bolt drawn upright, its tip at (-2, 40); the body leans about 103° from its tip. */
const BOLT: Point[] = [
  [0, 0],
  [14, 0],
  [8, 14],
  [18, 14],
  [-2, 40],
  [4, 20],
  [-6, 20],
];
const BOLT_TIP: Point = [-2, 40];
const BOLT_AXIS = 103;

/** The bolt scaled by `s`, turned to point along `deg`, with its tip at `tip`. */
function boltAt(tip: Point, deg: number, s: number, mirror = false): string {
  const turn = ((deg - BOLT_AXIS) * Math.PI) / 180;
  const pts = BOLT.map(([x, y]): Point => {
    const dx = (x - BOLT_TIP[0]) * s;
    const dy = (y - BOLT_TIP[1]) * s;
    const rx = dx * Math.cos(turn) - dy * Math.sin(turn);
    const ry = dx * Math.sin(turn) + dy * Math.cos(turn);
    return mirror ? [tip[0] - rx, tip[1] + ry] : [tip[0] + rx, tip[1] + ry];
  });
  return toPoints(pts);
}

function Bolts({ color }: { color: string }) {
  const clash: Point = [80, 27];
  const rays = [0, 45, 90, 135, 180, 225, 270, 315];
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round">
      {/* Yours, in solid ink; theirs, a wash */}
      <Inked color={color} fill={INK.solid} shape={<Polygon points={boltAt([76.5, 28], 12, 0.9)} />} />
      <Inked color={color} shape={<Polygon points={boltAt([83.5, 28], 12, 0.9, true)} />} />
      {rays.map((a) => {
        const [x1, y1] = polar(clash[0], clash[1], 6, a);
        const [x2, y2] = polar(clash[0], clash[1], a % 90 === 0 ? 12 : 9.5, a);
        return <Line key={a} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={1.4} />;
      })}
    </G>
  );
}

// ─── Live group: a party popper, confetti and streamers flying out ───

function Popper({ color }: { color: string }) {
  const tip: Point = [52, 62];
  const mouth = { cx: 74, cy: 36, rx: 9, ry: 4.5, deg: 40 };
  const [ax, ay] = polar(mouth.cx, mouth.cy, -mouth.rx, mouth.deg);
  const [bx, by] = polar(mouth.cx, mouth.cy, mouth.rx, mouth.deg);
  const along = (t: number): [Point, Point] => [
    [tip[0] + (ax - tip[0]) * t, tip[1] + (ay - tip[1]) * t],
    [tip[0] + (bx - tip[0]) * t, tip[1] + (by - tip[1]) * t],
  ];
  const confetti: { x: number; y: number; deg: number; shape: 'rect' | 'dot' | 'tri' }[] = [
    { x: 86, y: 22, deg: 20, shape: 'rect' },
    { x: 95, y: 31, deg: -30, shape: 'tri' },
    { x: 97, y: 12, deg: 50, shape: 'rect' },
    { x: 106, y: 24, deg: 0, shape: 'dot' },
    { x: 87, y: 5, deg: 0, shape: 'dot' },
    { x: 110, y: 6, deg: 15, shape: 'tri' },
    { x: 78, y: 12, deg: -40, shape: 'rect' },
    { x: 113, y: 37, deg: 35, shape: 'rect' },
    { x: 101, y: 42, deg: 0, shape: 'dot' },
  ];
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round">
      {/* Streamers */}
      <Path d="M77 30 Q81 19 90 20 T104 11 T116 7" fill="none" strokeWidth={1.4} />
      <Path d="M80 35 Q91 34 96 25 T113 19" fill="none" strokeWidth={1.4} />
      {confetti.map((c, i) => (
        <G key={i} transform={`rotate(${c.deg} ${c.x} ${c.y})`}>
          {c.shape === 'rect' ? (
            <Rect x={c.x - 2.5} y={c.y - 1.4} width={5} height={2.8} rx={0.6} fill={color} fillOpacity={INK.solid} strokeWidth={0.8} />
          ) : c.shape === 'tri' ? (
            <Polygon points={`${c.x},${c.y - 2.4} ${c.x + 2.4},${c.y + 1.8} ${c.x - 2.4},${c.y + 1.8}`} fill="none" strokeWidth={1.1} />
          ) : (
            <Circle cx={c.x} cy={c.y} r={1.5} fill={color} fillOpacity={INK.solid} strokeWidth={0.8} />
          )}
        </G>
      ))}
      {/* The cone, striped, and its open mouth */}
      <Inked color={color} shape={<Path d={`M${tip[0]} ${tip[1]} L${ax} ${ay} L${bx} ${by} Z`} />} />
      {[0.3, 0.55, 0.8].map((t) => {
        const [[x1, y1], [x2, y2]] = along(t);
        return <Line key={t} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={INK.detail} />;
      })}
      <Ellipse
        cx={mouth.cx}
        cy={mouth.cy}
        rx={mouth.rx}
        ry={mouth.ry}
        transform={`rotate(${mouth.deg} ${mouth.cx} ${mouth.cy})`}
        fill={color}
        fillOpacity={INK.solid}
        strokeWidth={1.6}
      />
    </G>
  );
}

// ─── Beat the Street: an interview microphone, with its station flag and a coiled cable ───

const MIC_HEAD = { cx: 80, cy: 14, r: 13 };

function Microphone({ color, clipId }: { color: string; clipId: string }) {
  const { cx, cy, r } = MIC_HEAD;
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round" transform="translate(-30 -4) scale(1.25) rotate(24 80 40)">
      {/* Cable, coiling off the right edge */}
      <Path
        d="M80 64 C80 74 92 72 92 66 C92 60 84 62 86 68 C88 76 100 74 100 68 C100 62 92 64 94 70 C96 78 110 80 118 72"
        fill="none"
        strokeWidth={1.4}
      />
      {/* Handle, tapering, broken where the flag wraps round it */}
      <Path d="M72 32 L72.4 36 M88 32 L87.6 36" fill="none" strokeWidth={INK.stroke} />
      <Inked color={color} shape={<Path d="M73.5 48 L75 64 L85 64 L86.5 48" />} />
      {/* The station flag: a box on the handle, its side face shaded */}
      <Inked color={color} shape={<Rect x={70} y={36} width={20} height={12} rx={1} />} />
      <Polygon points="90,36 95,33 95,45 90,48" fill={color} fillOpacity={INK.wash * 3} strokeWidth={1.2} />
      <Line x1={70} y1={36} x2={75} y2={33} strokeWidth={1.2} />
      <Line x1={75} y1={33} x2={95} y2={33} strokeWidth={1.2} />
      {/* Collar */}
      <Rect x={71} y={26} width={18} height={6} rx={1.5} fill={color} fillOpacity={INK.solid} strokeWidth={1.2} />
      {/* The grille: a ball with cross-hatched mesh and a band round its middle */}
      <Inked color={color} shape={<Circle cx={cx} cy={cy} r={r} />} />
      <G clipPath={`url(#${clipId})`}>
        {hatch(cx - 26, cx + 14, 3.6, cy + r, cy - r, 12)}
        {hatch(cx - 14, cx + 26, 3.6, cy + r, cy - r, -12)}
      </G>
      <Path d={`M${cx - r} ${cy} Q${cx} ${cy + 5} ${cx + r} ${cy}`} fill="none" strokeWidth={1.4} />
    </G>
  );
}

/** Each mode's drawing, and the shape its shading is clipped to, if it has one. */
const SKETCHES: Record<ModeKind, { clip?: ReactElement; Draw: SketchDraw }> = {
  blitz: { clip: <Path d={SWEEP} />, Draw: Stopwatch },
  wordle: { Draw: WordGrid },
  groups: { Draw: Board },
  player: { clip: <Path d={SHIRT} />, Draw: Shirt },
  duel: { Draw: Bolts },
  live: { Draw: Popper },
  street: { clip: <Circle cx={MIC_HEAD.cx} cy={MIC_HEAD.cy} r={MIC_HEAD.r} />, Draw: Microphone },
};

/** A game or mode's sketch, filling its card from behind (see `SketchLayer`). */
export function ModeSketch({ kind, color, bg, wide }: { kind: ModeKind; color: string; bg: string; wide?: boolean }) {
  const { clip, Draw } = SKETCHES[kind];
  return <SketchLayer Draw={Draw} clip={clip} color={color} bg={bg} wide={wide} />;
}
