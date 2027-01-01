import { QUESTIONS } from '@/data/questions';
import { SPONSORED_QUESTIONS } from '@/data/sponsors';
import { STREET_QUESTIONS } from '@/data/street';
import { ApiError } from '@/services/api/contracts';
import { reportable, reportOutcome } from '../report';

describe('reportable', () => {
  it('allows bank questions and ones only the server knows', () => {
    expect(reportable(QUESTIONS[0].id)).toBe(true);
    expect(reportable('added-in-the-portal-1')).toBe(true);
  });

  it('leaves out questions that only the app has', () => {
    expect(reportable(STREET_QUESTIONS[0].id)).toBe(false);
    expect(reportable(SPONSORED_QUESTIONS[0].id)).toBe(false);
  });
});

describe('reportOutcome', () => {
  it('reads a repeat report as done, a missing question as gone and the rest as retryable', () => {
    expect(reportOutcome(new ApiError(409, 'already_reported', ''))).toBe('done');
    expect(reportOutcome(new ApiError(404, 'not_found', ''))).toBe('gone');
    expect(reportOutcome(new ApiError(0, 'network', ''))).toBe('failed');
    expect(reportOutcome(new Error('boom'))).toBe('failed');
  });
});
