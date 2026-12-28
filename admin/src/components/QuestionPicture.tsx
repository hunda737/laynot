import { pictureUrl } from '@/api/pictures';

const SIZES = {
  thumb: 'h-9 w-12',
  small: 'h-16 w-[5.5rem]',
  large: 'h-40 w-56 max-w-full',
};

/** The picture a question is about, or nothing. The alt text is the same as the player's, and names nothing. */
export function QuestionPicture({ picture, size = 'small' }: { picture?: string; size?: keyof typeof SIZES }) {
  if (!picture) return null;
  return (
    <img
      src={pictureUrl(picture)}
      alt="Picture for this question"
      loading="lazy"
      className={`${SIZES[size]} shrink-0 rounded border border-slate-300 bg-slate-100 object-contain`}
    />
  );
}
