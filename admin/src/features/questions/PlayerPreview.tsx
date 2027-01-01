import { useState } from 'react';
import type { Content, Lang } from '@/api/types';
import { Button } from '@/components/Button';
import { QuestionPicture } from '@/components/QuestionPicture';

function shuffled(): number[] {
  const order = [0, 1, 2, 3];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** The question as a player sees it: one language, shuffled choices, answer and fact after a tap. */
export function PlayerPreview({ question }: { question: Pick<Content, 'text' | 'choices' | 'fact'> & { picture?: string } }) {
  const [lang, setLang] = useState<Lang>('en');
  const [order, setOrder] = useState(shuffled);
  const [picked, setPicked] = useState<number | null>(null); // index into question.choices

  const revealed = picked !== null;
  function reshuffle() {
    setOrder(shuffled());
    setPicked(null);
  }

  return (
    <section aria-label="Player preview" className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-3 flex items-center justify-between gap-2 max-md:flex-wrap">
        <h2 className="text-sm font-semibold text-slate-900">Player preview</h2>
        <div className="flex items-center gap-2">
          <div role="group" aria-label="Preview language" className="inline-flex overflow-hidden rounded-md border border-slate-300 text-sm">
            {(['en', 'am'] as const).map((l) => (
              <button
                key={l}
                type="button"
                aria-pressed={lang === l}
                onClick={() => setLang(l)}
                className={`px-3 py-1 max-lg:min-h-11 ${lang === l ? 'bg-indigo-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}`}
              >
                {l === 'en' ? 'English' : 'አማርኛ'}
              </button>
            ))}
          </div>
          <Button size="sm" onClick={reshuffle}>
            Reshuffle
          </Button>
        </div>
      </div>

      <p lang={lang} className="mb-3 text-base font-medium text-slate-900">
        {question.text[lang]}
      </p>
      {question.picture && (
        <div className="mb-3 flex justify-center">
          <QuestionPicture picture={question.picture} size="large" />
        </div>
      )}
      <ul className="space-y-2">
        {order.map((idx, position) => {
          const isCorrect = idx === 0;
          const isPicked = picked === idx;
          let style = 'border-slate-300 bg-white hover:bg-slate-50';
          if (revealed && isCorrect) style = 'border-green-500 bg-green-50 text-green-900';
          else if (revealed && isPicked) style = 'border-red-500 bg-red-50 text-red-900';
          return (
            <li key={idx}>
              <button
                type="button"
                lang={lang}
                disabled={revealed}
                onClick={() => setPicked(idx)}
                className={`flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left text-sm max-lg:min-h-11 disabled:cursor-default ${style}`}
              >
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600" lang="en">
                  {'ABCD'[position]}
                </span>
                <span className="flex-1">{question.choices[idx][lang]}</span>
                {revealed && isCorrect && <span className="text-xs font-semibold" lang="en">✓ Correct</span>}
                {revealed && isPicked && !isCorrect && <span className="text-xs font-semibold" lang="en">✗ Your pick</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {revealed && (
        <div className="mt-3 rounded-md bg-slate-50 p-3 text-sm text-slate-700">
          <p className="mb-0.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Did you know?</p>
          <p lang={lang}>{question.fact[lang]}</p>
        </div>
      )}
      {!revealed && <p className="mt-3 text-xs text-slate-500">Pick a choice to see the correct answer and the fact.</p>}
    </section>
  );
}
