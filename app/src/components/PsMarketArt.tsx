import { useEffect, useId, useState } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, RadialGradient, Rect, Stop } from 'react-native-svg';

import { useT, type Localized } from '@/i18n';
import { fixed, space } from '@/theme/tokens';
import { PopIn } from './motion';
import { Txt } from './ui';

/**
 * Illustrations for The PS Market's full-screen promos, drawn in code: a console,
 * a controller, and a "trade your games" scene. Generic shapes only, no console maker's logos.
 */
export type PsArtKind = 'console' | 'controller' | 'trade';

export const PS_SLIDES: { kind: PsArtKind; caption: Localized }[] = [
  { kind: 'console', caption: { en: 'Buy & sell consoles', am: 'ኮንሶል ይግዙ፤ ይሽጡ' } },
  { kind: 'controller', caption: { en: 'Controllers & accessories', am: 'መቆጣጠሪያዎችና መለዋወጫዎች' } },
  { kind: 'trade', caption: { en: 'Trade your games for cash', am: 'ጌሞችዎን በጥሬ ገንዘብ ይለውጡ' } },
];

const INK = '#1B1B22';
const GREEN = '#2E9E5B';

export function PsMarketArt({ kind, size = 200 }: { kind: PsArtKind; size?: number }) {
  // Gradient ids must be unique per instance on web, where every SVG shares one document.
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <Svg width={size} height={size} viewBox="0 0 200 200">
      <Defs>
        <RadialGradient id={`glow${uid}`} cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0.45" />
          <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </RadialGradient>
        <LinearGradient id={`shell${uid}`} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#FFFFFF" />
          <Stop offset="1" stopColor="#D9D9E3" />
        </LinearGradient>
        <LinearGradient id={`disc${uid}`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor="#F2F4FF" />
          <Stop offset="0.5" stopColor="#B9C2E8" />
          <Stop offset="1" stopColor="#F7D9F0" />
        </LinearGradient>
      </Defs>
      <Circle cx={100} cy={100} r={96} fill={`url(#glow${uid})`} />
      {kind === 'console' && <Console uid={uid} />}
      {kind === 'controller' && <Controller />}
      {kind === 'trade' && <Trade uid={uid} />}
      <Sparkle x={34} y={42} />
      <Sparkle x={166} y={58} s={0.7} />
      <Sparkle x={160} y={160} s={0.55} />
    </Svg>
  );
}

function Console({ uid }: { uid: string }) {
  return (
    <G>
      {/* stand */}
      <Rect x={74} y={166} width={52} height={9} rx={4.5} fill={INK} />
      {/* white side shells around a black core */}
      <Path d="M68 40 Q68 26 84 24 L92 24 L92 170 L80 170 Q68 170 68 158 Z" fill={`url(#shell${uid})`} />
      <Path d="M132 40 Q132 26 116 24 L108 24 L108 170 L120 170 Q132 170 132 158 Z" fill={`url(#shell${uid})`} />
      <Rect x={90} y={22} width={20} height={150} rx={6} fill={INK} />
      {/* light strip, disc slot, buttons */}
      <Rect x={98} y={30} width={4} height={134} rx={2} fill="#5CC8FF" opacity={0.9} />
      <Rect x={72} y={64} width={3} height={48} rx={1.5} fill="#B8B8C6" />
      <Circle cx={80} cy={150} r={3} fill="#B8B8C6" />
      <Circle cx={120} cy={150} r={3} fill="#B8B8C6" />
    </G>
  );
}

function Controller() {
  return (
    <G>
      <Path
        d="M38 84 Q38 62 60 62 L140 62 Q162 62 162 84 L174 134 Q178 160 156 162 Q142 163 134 147 L124 128 L76 128 L66 147 Q58 163 44 162 Q22 160 26 134 Z"
        fill={INK}
      />
      {/* light bar and touch pad */}
      <Rect x={78} y={58} width={44} height={6} rx={3} fill="#5CC8FF" />
      <Rect x={80} y={70} width={40} height={24} rx={6} fill="#30303B" />
      {/* d-pad */}
      <Rect x={56} y={80} width={10} height={30} rx={2.5} fill="#55556A" />
      <Rect x={46} y={90} width={30} height={10} rx={2.5} fill="#55556A" />
      {/* face buttons */}
      <Circle cx={142} cy={82} r={6.5} fill={GREEN} />
      <Circle cx={156} cy={96} r={6.5} fill="#FF5C8A" />
      <Circle cx={128} cy={96} r={6.5} fill="#5CC8FF" />
      <Circle cx={142} cy={110} r={6.5} fill="#FFC857" />
      {/* sticks */}
      <Circle cx={82} cy={118} r={11} fill="#30303B" stroke="#0E0E12" strokeWidth={3} />
      <Circle cx={118} cy={118} r={11} fill="#30303B" stroke="#0E0E12" strokeWidth={3} />
    </G>
  );
}

function Trade({ uid }: { uid: string }) {
  return (
    <G>
      {/* game case */}
      <G>
        <Rect x={42} y={46} width={72} height={100} rx={7} fill="#2D5BD7" />
        <Rect x={42} y={46} width={72} height={16} rx={7} fill="#1E3F9E" />
        <Rect x={52} y={74} width={52} height={56} rx={5} fill="#5CC8FF" opacity={0.55} />
        <Path d="M68 112 L78 92 L88 112 Z" fill="#FFFFFF" opacity={0.9} />
      </G>
      {/* disc */}
      <Circle cx={128} cy={108} r={44} fill={`url(#disc${uid})`} stroke="#FFFFFF" strokeWidth={2} />
      <Circle cx={128} cy={108} r={14} fill="#FFFFFF" opacity={0.9} />
      <Circle cx={128} cy={108} r={6} fill="#C9CEE6" />
      {/* cash note */}
      <G>
        <Rect x={100} y={150} width={74} height={34} rx={4} fill={GREEN} />
        <Rect x={105} y={155} width={64} height={24} rx={3} fill="none" stroke="#BFF0D2" strokeWidth={1.5} />
        <Circle cx={137} cy={167} r={8} fill="#BFF0D2" />
      </G>
      {/* swap arrows */}
      <Path d="M150 40 A30 30 0 0 1 178 70" stroke="#FFFFFF" strokeWidth={5} fill="none" strokeLinecap="round" />
      <Path d="M170 66 L178 74 L184 62" stroke="#FFFFFF" strokeWidth={5} fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </G>
  );
}

function Sparkle({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  const r = 9 * s;
  return (
    <Path
      d={`M${x} ${y - r} Q${x} ${y} ${x + r} ${y} Q${x} ${y} ${x} ${y + r} Q${x} ${y} ${x - r} ${y} Q${x} ${y} ${x} ${y - r} Z`}
      fill="#FFFFFF"
      opacity={0.9}
    />
  );
}

const SLIDE_MS = 1700;

/** The three pictures in turn, each with its caption. Used on full-screen promos. */
export function PsSlideshow({ size = 200 }: { size?: number }) {
  const { L } = useT();
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setIndex((i) => (i + 1) % PS_SLIDES.length), SLIDE_MS);
    return () => clearInterval(id);
  }, []);

  const slide = PS_SLIDES[index];
  return (
    <View style={{ alignItems: 'center', gap: space.sm }}>
      <PopIn key={slide.kind}>
        <PsMarketArt kind={slide.kind} size={size} />
      </PopIn>
      <Txt variant="bodyStrong" center tone="onAccent">
        {L(slide.caption)}
      </Txt>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        {PS_SLIDES.map((s, i) => (
          <View
            key={s.kind}
            style={{ width: i === index ? 18 : 6, height: 6, borderRadius: 3, backgroundColor: fixed.white, opacity: i === index ? 1 : 0.5 }}
          />
        ))}
      </View>
    </View>
  );
}
