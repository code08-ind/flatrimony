import { describe, expect, it } from 'vitest';
import { CreateReportRequest, reportPriority } from './schemas/moderation.js';

describe('reports', () => {
  it('safety first, then money and fraud, then the rest', () => {
    expect(reportPriority('harassment')).toBe(1);
    expect(reportPriority('threat_safety')).toBe(1);
    expect(reportPriority('scam_payment')).toBe(2);
    expect(reportPriority('broker')).toBe(2);
    expect(reportPriority('spam')).toBe(3);
  });

  it('validates a report; blank details are dropped', () => {
    const base = {
      targetType: 'user',
      targetId: '00000000-0000-4000-8000-000000000001',
      reason: 'harassment',
    };
    expect(CreateReportRequest.parse({ ...base, details: '   ' }).details).toBeUndefined();
    expect(CreateReportRequest.safeParse({ ...base, targetType: 'reference' }).success).toBe(false);
    expect(CreateReportRequest.safeParse({ ...base, details: 'x'.repeat(1001) }).success).toBe(
      false,
    );
    expect(CreateReportRequest.safeParse({ ...base, reason: 'rude' }).success).toBe(false);
  });
});
