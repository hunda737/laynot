import type { ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { Circle, Ellipse, G, Line, Path, Polygon, Rect } from 'react-native-svg';

import { Icon, type IconName } from '@/components/ui';
import type { CategoryId } from '@/data/questions';
import { polar, SketchLayer, toPoints, type Point, type SketchDraw } from './sketch';

/** Longitude/latitude to sketch space: Ethiopia large in the top-right, running off the top and right. */
const MAP_SCALE = 5.6;
const geo = ([lon, lat]: Point): Point => [26 + (lon - 33) * MAP_SCALE, -6 + (15 - lat) * MAP_SCALE];

/** Ethiopia's border, simplified, clockwise from the Sudan–Eritrea corner (longitude, latitude). */
const ETHIOPIA: Point[] = (
  [
    [36.44, 14.42], [37.0, 14.27], [37.4, 14.45], [37.9, 14.9], [38.45, 14.42], [39.05, 14.62],
    [39.75, 14.5], [40.1, 14.45], [40.8, 14.0], [41.25, 13.45], [41.9, 12.9], [42.4, 12.47],
    [42.05, 12.1], [41.8, 11.7], [41.75, 11.1], [42.3, 11.0], [42.92, 10.98], [43.25, 10.45],
    [43.18, 9.62], [44.1, 9.0], [45.0, 8.5], [46.0, 8.0], [47.98, 7.99], [46.5, 6.5],
    [44.95, 4.9], [43.6, 4.5], [42.1, 4.2], [41.9, 3.98], [41.2, 3.95], [40.75, 4.25],
    [40.0, 4.2], [39.5, 3.55], [39.05, 3.52], [38.6, 3.6], [38.1, 3.6], [37.0, 4.4],
    [36.05, 4.45], [35.9, 4.62], [35.8, 5.3], [35.3, 5.4], [34.9, 5.85], [34.6, 6.1],
    [34.0, 7.2], [33.7, 7.6], [33.0, 7.9], [33.2, 8.4], [34.1, 8.6], [34.1, 9.5],
    [34.3, 10.6], [34.6, 10.9], [35.1, 11.6], [35.7, 12.6], [36.15, 12.75], [36.4, 13.4],
  ] as Point[]
).map(geo);

const LAKE_TANA = geo([37.3, 12.0]);
const ADDIS_ABABA = geo([38.74, 9.03]);

/** Ethiopia: the country's outline, with Lake Tana, Addis Ababa, and shading on the south-east. */
function EthiopiaMap({ color, clipId }: { color: string; clipId: string }) {
  const outline = toPoints(ETHIOPIA);
  // Diagonal shading across the lower-right of the country, clipped to its outline.
  const hatch = Array.from({ length: 16 }, (_, i) => 60 + i * 4);
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round">
      <Polygon points={outline} fill={color} fillOpacity={0.12} strokeWidth={2} />
      <Polygon points={outline} fill="none" strokeWidth={0.9} strokeOpacity={0.45} transform="translate(0.9 0.7)" />
      <G clipPath={`url(#${clipId})`}>
        {hatch.map((x) => (
          <Line key={x} x1={x} y1={64} x2={x + 22} y2={30} strokeWidth={0.8} strokeOpacity={0.6} />
        ))}
      </G>
      <Ellipse cx={LAKE_TANA[0]} cy={LAKE_TANA[1]} rx={2.4} ry={3} fill={color} fillOpacity={0.35} strokeWidth={1} />
      <Circle cx={ADDIS_ABABA[0]} cy={ADDIS_ABABA[1]} r={2.6} fill="none" strokeWidth={1.2} />
      <Circle cx={ADDIS_ABABA[0]} cy={ADDIS_ABABA[1]} r={0.9} fill={color} stroke="none" />
    </G>
  );
}

/** Geography: a tilted globe with its lines of latitude and longitude, on a desk stand. */
function Globe({ color }: { color: string }) {
  const cx = 80;
  const cy = 34;
  const r = 34;
  const parallels = [-26, -14, 0, 14, 26].map((dy) => {
    const rx = Math.sqrt(r * r - dy * dy);
    return { dy, rx, ry: rx * 0.16 };
  });
  const [ax, ay] = polar(cx, cy, 40, -110);
  const [bx, by] = polar(cx, cy, 40, 60);
  const shading = [10, 20, 30, 40, 50, 60, 70, 80];
  return (
    <G stroke={color} strokeLinecap="round" fill="none">
      <G transform={`rotate(-20 ${cx} ${cy})`}>
        <Circle cx={cx} cy={cy} r={r} fill={color} fillOpacity={0.12} strokeWidth={2} />
        <Circle cx={cx + 0.9} cy={cy + 0.7} r={r} strokeWidth={0.9} strokeOpacity={0.45} />
        {parallels.map((p) => (
          <Ellipse key={p.dy} cx={cx} cy={cy + p.dy} rx={p.rx} ry={p.ry} strokeWidth={1} />
        ))}
        <Ellipse cx={cx} cy={cy} rx={11} ry={r} strokeWidth={1} />
        <Ellipse cx={cx} cy={cy} rx={23} ry={r} strokeWidth={1} />
        <Line x1={cx} y1={cy - r} x2={cx} y2={cy + r} strokeWidth={1} />
        {/* Shading on the far side */}
        {shading.map((a) => {
          const [x1, y1] = polar(cx, cy, r - 1.5, a);
          const [x2, y2] = polar(cx, cy, r - 7, a);
          return <Line key={a} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={0.8} strokeOpacity={0.6} />;
        })}
      </G>
      {/* The stand: a half ring, a stem and a foot */}
      <Path d={`M${ax} ${ay} A 40 40 0 1 0 ${bx} ${by}`} strokeWidth={1.6} />
      <Line x1={cx} y1={cy + 40} x2={cx} y2={cy + 48} strokeWidth={1.6} />
      <Ellipse cx={cx} cy={cy + 50} rx={14} ry={3} strokeWidth={1.6} />
    </G>
  );
}

/** Football: a classic panelled ball, with motion lines trailing behind it. */
function Ball({ color, clipId }: { color: string; clipId: string }) {
  const cx = 78;
  const cy = 30;
  const r = 33;
  const angles = [0, 1, 2, 3, 4].map((k) => -90 + 72 * k);
  const centre = angles.map((a) => polar(cx, cy, 10, a));
  const outer = angles.map((a) => {
    const [px, py] = polar(cx, cy, 26, a);
    return { a, points: [0, 1, 2, 3, 4].map((j) => polar(px, py, 7, a + 180 + 72 * j)) };
  });
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round">
      {/* Motion lines */}
      <Line x1={30} y1={20} x2={41} y2={20} strokeWidth={1.4} />
      <Line x1={24} y1={29} x2={41} y2={29} strokeWidth={1.4} />
      <Line x1={31} y1={38} x2={41} y2={38} strokeWidth={1.4} />
      <G transform={`rotate(12 ${cx} ${cy})`}>
        <Circle cx={cx} cy={cy} r={r} fill={color} fillOpacity={0.12} strokeWidth={2} />
        <Circle cx={cx + 0.9} cy={cy + 0.7} r={r} fill="none" strokeWidth={0.9} strokeOpacity={0.45} />
        <G clipPath={`url(#${clipId})`}>
          <Polygon points={toPoints(centre)} fill={color} fillOpacity={0.9} strokeWidth={1.2} />
          {angles.map((a) => {
            const [x1, y1] = polar(cx, cy, 10, a);
            const [x2, y2] = polar(cx, cy, 19, a);
            return <Line key={`s${a}`} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={1.2} />;
          })}
          {outer.map((p) => (
            <G key={`o${p.a}`}>
              <Polygon points={toPoints(p.points)} fill={color} fillOpacity={0.9} strokeWidth={1.2} />
              {/* Seams running from this panel out to the rim */}
              {[p.points[1], p.points[4]].map(([x, y], i) => {
                const [ex, ey] = polar(cx, cy, r + 2, p.a + (i === 0 ? 36 : -36));
                return <Line key={i} x1={x} y1={y} x2={ex} y2={ey} strokeWidth={1.1} />;
              })}
            </G>
          ))}
        </G>
      </G>
    </G>
  );
}

/** Science: an Erlenmeyer flask, half full, with bubbles rising out of the neck. */
const FLASK = 'M68 -6 L68 22 L50 54 Q47 60 54 60 L98 60 Q105 60 102 54 L84 22 L84 -6';

function Flask({ color, clipId }: { color: string; clipId: string }) {
  const hatch = Array.from({ length: 9 }, (_, i) => 70 + i * 4);
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round" transform="rotate(10 76 30)">
      <Path d={FLASK} fill={color} fillOpacity={0.12} strokeWidth={2} />
      <Path d={FLASK} fill="none" strokeWidth={0.9} strokeOpacity={0.45} transform="translate(0.9 0.7)" />
      <Line x1={64} y1={2} x2={88} y2={2} strokeWidth={2} />
      {/* Measuring marks on the neck */}
      {[8, 13, 18].map((y) => (
        <Line key={y} x1={68} y1={y} x2={y === 13 ? 75 : 72} y2={y} strokeWidth={1} />
      ))}
      {/* The liquid, with a wavy surface, and shading on its right side */}
      <Path
        d="M59 38 Q63 35 67.5 38 T76 38 T84.5 38 T93 38 L102 54 Q105 60 98 60 L54 60 Q47 60 50 54 Z"
        fill={color}
        fillOpacity={0.3}
        strokeWidth={1.2}
      />
      <G clipPath={`url(#${clipId})`}>
        {hatch.map((x) => (
          <Line key={x} x1={x} y1={62} x2={x + 14} y2={38} strokeWidth={0.8} strokeOpacity={0.6} />
        ))}
      </G>
      {/* Bubbles in the liquid and rising out of the neck */}
      <G fill="none" strokeWidth={1.2}>
        <Circle cx={66} cy={48} r={1.6} />
        <Circle cx={78} cy={52} r={1.2} />
        <Circle cx={86} cy={45} r={2} />
        <Circle cx={74} cy={28} r={1.5} />
        <Circle cx={79} cy={16} r={2.1} />
        <Circle cx={73} cy={6} r={1.2} />
      </G>
    </G>
  );
}

/** Music: two beamed notes over a curving staff. */
function Notes({ color }: { color: string }) {
  const staff = [0, 1, 2, 3, 4].map((i) => 16 + i * 6);
  const heads = [
    { cx: 58, cy: 48 },
    { cx: 88, cy: 40 },
  ];
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round">
      {staff.map((y) => (
        <Path key={y} d={`M34 ${y + 6} Q70 ${y - 6} 112 ${y + 2}`} fill="none" strokeWidth={0.9} strokeOpacity={0.6} />
      ))}
      {heads.map(({ cx, cy }) => (
        <G key={cx} transform={`rotate(-22 ${cx} ${cy})`}>
          <Ellipse cx={cx} cy={cy} rx={7.5} ry={5.2} fill={color} fillOpacity={0.9} strokeWidth={2} />
          <Ellipse cx={cx + 0.9} cy={cy + 0.7} rx={7.5} ry={5.2} fill="none" strokeWidth={0.9} strokeOpacity={0.45} />
        </G>
      ))}
      {/* Stems, joined by a double beam that runs off the top */}
      <Line x1={64.5} y1={45} x2={64.5} y2={2} strokeWidth={2} />
      <Line x1={94.5} y1={37} x2={94.5} y2={-6} strokeWidth={2} />
      <Polygon points="64.5,2 94.5,-6 94.5,1 64.5,9" fill={color} fillOpacity={0.9} strokeWidth={1.2} />
      <Polygon points="64.5,13 94.5,5 94.5,9.5 64.5,17.5" fill={color} fillOpacity={0.9} strokeWidth={1.2} />
    </G>
  );
}

/** Movies: a clapperboard with its arm snapped open. */
function Clapper({ color }: { color: string }) {
  // Diagonal stripes across a bar `h` high starting at `y`; the bar runs off the right edge.
  const stripes = (y: number, h: number) =>
    [0, 1, 2, 3, 4].map((k) => {
      const x = 50 + k * 12;
      return (
        <Polygon
          key={k}
          points={`${x},${y} ${x + 6},${y} ${x + 2},${y + h} ${x - 4},${y + h}`}
          fill={color}
          fillOpacity={0.9}
          strokeWidth={1}
        />
      );
    });
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round">
      {/* The board */}
      <Rect x={46} y={24} width={64} height={40} rx={2} fill={color} fillOpacity={0.12} strokeWidth={2} />
      <Rect x={46.9} y={24.7} width={64} height={40} rx={2} fill="none" strokeWidth={0.9} strokeOpacity={0.45} />
      <Line x1={46} y1={33} x2={110} y2={33} strokeWidth={1.4} />
      {stripes(24, 9)}
      {/* Its scene and take boxes */}
      <Line x1={50} y1={44} x2={106} y2={44} strokeWidth={1} />
      <Line x1={50} y1={54} x2={106} y2={54} strokeWidth={1} />
      <Line x1={76} y1={33} x2={76} y2={64} strokeWidth={1} />
      {/* The arm, hinged at the left */}
      <G transform="rotate(-18 46 24)">
        <Rect x={46} y={15} width={64} height={9} rx={1.5} fill={color} fillOpacity={0.12} strokeWidth={2} />
        {stripes(15, 9)}
      </G>
      <Circle cx={49} cy={24} r={1.6} fill={color} strokeWidth={1} />
    </G>
  );
}

/** General knowledge: a light bulb, lit, with its filament and rays. */
function Bulb({ color }: { color: string }) {
  const cx = 76;
  const cy = 28;
  const r = 24;
  const [lx, ly] = polar(cx, cy, r, 120);
  const [rx, ry] = polar(cx, cy, r, 60);
  const glass = `M68 56 L${lx} ${ly} A ${r} ${r} 0 1 1 ${rx} ${ry} L84 56`;
  const rays = [-180, -150, -120, -90, -60, -30, 0];
  const shading = [-40, -25, -10, 5, 20, 35];
  const [hx1, hy1] = polar(cx, cy, 17, 195);
  const [hx2, hy2] = polar(cx, cy, 17, 240);
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round" fill="none" transform={`rotate(15 ${cx} 36)`}>
      <Path d={`${glass} Z`} fill={color} fillOpacity={0.12} strokeWidth={2} />
      <Path d={glass} strokeWidth={0.9} strokeOpacity={0.45} transform="translate(0.9 0.7)" />
      {/* A highlight on the glass, and shading on the far side */}
      <Path d={`M${hx1} ${hy1} A 17 17 0 0 1 ${hx2} ${hy2}`} strokeWidth={1.2} />
      {shading.map((a) => {
        const [x1, y1] = polar(cx, cy, r - 1.5, a);
        const [x2, y2] = polar(cx, cy, r - 6, a);
        return <Line key={a} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={0.8} strokeOpacity={0.6} />;
      })}
      {/* Filament */}
      <Path d="M72 56 L72 36 l1.33 -3 l1.33 3 l1.33 -3 l1.33 3 l1.33 -3 l1.33 3 L80 56" strokeWidth={1.1} />
      {/* Screw base */}
      <Path d="M67 59 L85 59 M67 63 L85 63 M68 67 L84 67" strokeWidth={1.8} />
      <Path d="M71 70 Q76 74 81 70" strokeWidth={1.6} />
      {/* Rays */}
      {rays.map((a) => {
        const [x1, y1] = polar(cx, cy, r + 5, a);
        const [x2, y2] = polar(cx, cy, r + 12, a);
        return <Line key={a} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={1.4} />;
      })}
    </G>
  );
}

/** Books: an open book with lined pages and a ribbon bookmark. */
function Book({ color }: { color: string }) {
  const s = 76; // spine
  const top = 12;
  const bottom = 60;
  const page = (dir: 1 | -1) =>
    `M${s} ${top + 4} Q${s + 16 * dir} ${top - 4} ${s + 40 * dir} ${top} L${s + 40 * dir} ${bottom - 6} Q${s + 16 * dir} ${bottom - 10} ${s} ${bottom} Z`;
  // Lines of text, following the curve of each page.
  const lines = [1, 2, 3, 4, 5, 6].map((k) => {
    const f = k / 7;
    const outer = top + f * (bottom - 6 - top);
    const inner = top + 4 + f * (bottom - top - 4);
    const ctrl = top - 4 + f * (bottom - 10 - (top - 4));
    return { k, outer, inner, ctrl };
  });
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round" transform={`rotate(-10 ${s} ${(top + bottom) / 2})`}>
      {/* The cover, showing under the pages */}
      <Path
        d={`M${s - 43} ${top + 2} L${s - 43} ${bottom - 3} Q${s - 17} ${bottom - 6} ${s} ${bottom + 4} Q${s + 17} ${bottom - 6} ${s + 43} ${bottom - 3} L${s + 43} ${top + 2}`}
        fill="none"
        strokeWidth={1.4}
      />
      {([-1, 1] as const).map((dir) => (
        <G key={dir}>
          <Path d={page(dir)} fill={color} fillOpacity={0.12} strokeWidth={2} />
          <Path d={page(dir)} fill="none" strokeWidth={0.9} strokeOpacity={0.45} transform="translate(0.9 0.7)" />
          {lines.map(({ k, outer, inner, ctrl }) => (
            <Path
              key={k}
              d={`M${s + 36 * dir} ${outer + 1} Q${s + 16 * dir} ${ctrl + 1} ${s + 4 * dir} ${inner - 1}`}
              fill="none"
              strokeWidth={0.8}
              strokeOpacity={0.6}
            />
          ))}
        </G>
      ))}
      <Line x1={s} y1={top + 4} x2={s} y2={bottom} strokeWidth={1.4} />
      {/* Ribbon bookmark */}
      <Path
        d={`M${s + 2} ${bottom - 1} L${s + 2} ${bottom + 14} L${s + 5} ${bottom + 11} L${s + 8} ${bottom + 14} L${s + 8} ${bottom - 2}`}
        fill={color}
        fillOpacity={0.9}
        strokeWidth={1.2}
      />
    </G>
  );
}

/** Flags: a flag flying from a pole, with a second one behind it. */
function Pennants({ color }: { color: string }) {
  const cloth = (x: number, y: number) =>
    `M${x} ${y} Q${x + 12} ${y - 7} ${x + 24} ${y} T${x + 46} ${y - 2} L${x + 46} ${y + 24} Q${x + 35} ${y + 31} ${x + 23} ${y + 26} T${x} ${y + 26} Z`;
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round">
      <Line x1={88} y1={6} x2={80} y2={52} strokeWidth={1.2} strokeOpacity={0.6} />
      <Path d={cloth(87, 10)} fill={color} fillOpacity={0.08} strokeWidth={1} strokeOpacity={0.6} />
      <Line x1={52} y1={12} x2={52} y2={70} strokeWidth={2.2} />
      <Circle cx={52} cy={10} r={2.4} fill={color} strokeWidth={1} />
      <Path d={cloth(53, 16)} fill={color} fillOpacity={0.18} strokeWidth={2} />
      <Path d="M53 24.5 Q65 17.5 77 24.5 T99 22.5" fill="none" strokeWidth={0.9} strokeOpacity={0.6} />
      <Path d="M53 33.5 Q65 26.5 77 33.5 T99 31.5" fill="none" strokeWidth={0.9} strokeOpacity={0.6} />
    </G>
  );
}

/** Capital cities: a domed hall between two towers. */
function Skyline({ color }: { color: string }) {
  return (
    <G stroke={color} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M40 60 L40 34 L46 24 L52 34 L52 60" fill={color} fillOpacity={0.08} strokeWidth={1.5} />
      <Path d="M100 60 L100 22 L112 22 L112 60" fill={color} fillOpacity={0.08} strokeWidth={1.5} />
      <Path d="M62 34 Q62 16 76 16 Q90 16 90 34 Z" fill={color} fillOpacity={0.18} strokeWidth={2} />
      <Line x1={76} y1={16} x2={76} y2={7} strokeWidth={1.4} />
      <Path d="M76 7 L84 9.5 L76 12" fill={color} strokeWidth={1} />
      <Path d="M58 34 L94 34 L94 40 L58 40 Z" fill="none" strokeWidth={1.6} />
      {[62, 69, 76, 83, 90].map((x) => (
        <Line key={x} x1={x} y1={40} x2={x} y2={60} strokeWidth={1.4} />
      ))}
      <Path d="M36 60 L116 60 M42 65 L110 65" fill="none" strokeWidth={1.8} />
      {[30, 37, 44].map((y) => (
        <Line key={y} x1={103} y1={y} x2={109} y2={y} strokeWidth={0.9} strokeOpacity={0.6} />
      ))}
    </G>
  );
}

/** A category without a drawing of its own: rays behind its icon, which `Medal` draws on top. */
function Rays({ color }: { color: string }) {
  return (
    <G stroke={color} strokeLinecap="round">
      {Array.from({ length: 24 }, (_, i) => {
        const [x1, y1] = polar(100, 0, 74, 90 + i * 4);
        const [x2, y2] = polar(100, 0, i % 2 ? 84 : 92, 90 + i * 4);
        return <Line key={i} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={1.2} strokeOpacity={i % 2 ? 0.45 : 0.7} />;
      })}
    </G>
  );
}

/** The icon large, in a hand-inked double ring, running off the corner like the other drawings. */
function Medal({ icon, color }: { icon: IconName; color: string }) {
  return (
    <View style={styles.medal}>
      <View style={[styles.ring, styles.echo, { borderColor: color }]} />
      <View style={[styles.ring, { borderColor: color, backgroundColor: `${color}1F` }]}>
        <Icon name={icon} size={52} color={color} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  medal: { position: 'absolute', top: -8, right: -8, width: 88, height: 88, opacity: 0.7 },
  ring: { ...StyleSheet.absoluteFill, borderRadius: 44, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  echo: { borderWidth: 1, opacity: 0.45, transform: [{ translateX: 1.5 }, { translateY: 1.5 }] },
});

/** Each built-in category's drawing, and the shape its shading is clipped to, if it has one. */
const SKETCHES: Record<CategoryId, { clip?: ReactElement; Draw: SketchDraw }> = {
  ethiopia: { clip: <Polygon points={toPoints(ETHIOPIA)} />, Draw: EthiopiaMap },
  geography: { Draw: Globe },
  football: { clip: <Circle cx={78} cy={30} r={33} />, Draw: Ball },
  science: { clip: <Path d={FLASK} />, Draw: Flask },
  entertainment: { Draw: Notes },
  movies: { Draw: Clapper },
  general: { Draw: Bulb },
  books: { Draw: Book },
  flags: { Draw: Pennants },
  capitals: { Draw: Skyline },
};

/**
 * A category's sketch, filling its tile from behind (see `SketchLayer`). A category added in the portal has none, so
 * it gets the general one with its icon.
 */
export function CategorySketch({ id, icon, color, bg }: { id: string; icon: IconName; color: string; bg: string }) {
  if (!Object.hasOwn(SKETCHES, id)) {
    return (
      <SketchLayer Draw={Rays} color={color} bg={bg}>
        <Medal icon={icon} color={color} />
      </SketchLayer>
    );
  }
  const { clip, Draw } = SKETCHES[id as CategoryId];
  return <SketchLayer Draw={Draw} clip={clip} color={color} bg={bg} />;
}
