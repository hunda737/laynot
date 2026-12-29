import { useId, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { ClipPath, Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

/**
 * The pen every tile sketch is drawn with, so the drawings read as one hand:
 * a firm outline, a faint echo of it just below-right, fine hatching for shade,
 * a light wash for bodies and near-solid ink for dark parts.
 */
export const INK = {
  stroke: 2,
  echo: { width: 0.9, opacity: 0.45, transform: 'translate(0.9 0.7)' },
  hatch: { width: 0.8, opacity: 0.6 },
  detail: 1.2,
  wash: 0.12,
  solid: 0.9,
} as const;

/** How strongly the sketches show: softened so they sit behind the tile's text. */
const SKETCH_OPACITY = 0.7;

export type Point = [number, number];

export const toPoints = (list: Point[]) => list.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ');

export const polar = (cx: number, cy: number, r: number, deg: number): Point => [
  cx + r * Math.cos((deg * Math.PI) / 180),
  cy + r * Math.sin((deg * Math.PI) / 180),
];

/** A drawing on the 100×100 sketch canvas. `clipId` points at the sketch's clip shape, if it has one. */
export type SketchDraw = (props: { color: string; clipId: string }) => ReactElement;

/**
 * The sketch layers of a tile, filling it from behind: the drawing in `color`, anchored
 * top-right and running off the edges, then a fade into `bg` at the bottom so the text reads cleanly.
 * `wide` keeps the drawing in a square at the right end, for cards much wider than they are tall.
 */
export function SketchLayer({
  Draw,
  clip,
  color,
  bg,
  wide,
  children,
}: {
  Draw: SketchDraw;
  clip?: ReactElement;
  color: string;
  bg: string;
  wide?: boolean;
  /** Drawn over the sketch and under the fade, for what an SVG can't hold, such as an icon. */
  children?: ReactNode;
}) {
  const uid = useId().replace(/:/g, '');
  const clipId = `sketchClip${uid}`;
  const fadeId = `sketchFade${uid}`;
  return (
    <View style={[StyleSheet.absoluteFill, { pointerEvents: 'none' }]}>
      <View style={wide ? styles.square : StyleSheet.absoluteFill}>
        <Svg
          width="100%"
          height="100%"
          viewBox="0 0 100 100"
          preserveAspectRatio="xMaxYMin slice"
          style={{ opacity: SKETCH_OPACITY }}
        >
          {clip && (
            <Defs>
              <ClipPath id={clipId}>{clip}</ClipPath>
            </Defs>
          )}
          <Draw color={color} clipId={clipId} />
        </Svg>
      </View>
      {children}
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient id={fadeId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0.4" stopColor={bg} stopOpacity={0} />
            <Stop offset="0.85" stopColor={bg} stopOpacity={0.92} />
            <Stop offset="1" stopColor={bg} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill={`url(#${fadeId})`} />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  square: { position: 'absolute', top: 0, right: 0, height: '100%', aspectRatio: 1 },
});
