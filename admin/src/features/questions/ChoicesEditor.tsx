import type { FieldErrors, UseFormRegister } from 'react-hook-form';
import { Badge } from '@/components/Badge';
import { BilingualField } from '@/components/BilingualField';
import { LIMITS } from './questionSchema';
import type { QuestionFormValues } from './questionSchema';

interface Props {
  register: UseFormRegister<QuestionFormValues>;
  errors: FieldErrors<QuestionFormValues>;
  values: QuestionFormValues['choices'];
  readOnly?: boolean;
}

/** Four choices. The first one is always the correct answer, and the app shuffles them for players. */
export function ChoicesEditor({ register, errors, values, readOnly }: Props) {
  return (
    <div className="space-y-4">
      {([0, 1, 2, 3] as const).map((i) => (
        <BilingualField
          key={i}
          label={i === 0 ? 'Correct answer' : `Wrong answer ${i}`}
          name={i === 0 ? 'Correct answer' : `Wrong answer ${i}`}
          badge={i === 0 ? <Badge tone="green">Always shown in a random position</Badge> : undefined}
          max={LIMITS.choice}
          readOnly={readOnly}
          enValue={values[i].en}
          amValue={values[i].am}
          enError={errors.choices?.[i]?.en?.message}
          amError={errors.choices?.[i]?.am?.message}
          enProps={register(`choices.${i}.en`)}
          amProps={register(`choices.${i}.am`)}
        />
      ))}
    </div>
  );
}
