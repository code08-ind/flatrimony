import { describe, expect, it } from 'vitest';
import { livenessConfig } from '../lib/server/liveness';

describe('the selfie check page settings (T16.3)', () => {
  it('needs an identity pool of the same region', () => {
    expect(livenessConfig({})).toBeNull();
    expect(livenessConfig({ LIVENESS_COGNITO_IDENTITY_POOL_ID: 'ap-south-1:abc' })).toEqual({
      region: 'ap-south-1',
      identityPoolId: 'ap-south-1:abc',
    });
    expect(
      livenessConfig({
        LIVENESS_AWS_REGION: 'us-east-1',
        LIVENESS_COGNITO_IDENTITY_POOL_ID: 'ap-south-1:abc',
      }),
    ).toBeNull();
    expect(
      livenessConfig({
        LIVENESS_AWS_REGION: 'nowhere',
        LIVENESS_COGNITO_IDENTITY_POOL_ID: 'nowhere:abc',
      }),
    ).toBeNull();
  });
});
