import { useDesign } from '@/designs';

/** The Home tab: drawn by whichever design the player picked (see `designs/`). */
export default function Home() {
  const { Home: DesignHome } = useDesign();
  return <DesignHome />;
}
