/**
 * The selfie check page's settings (T16.3), read from the environment on each request (like
 * lib/server/config.ts): the AWS region of Rekognition Face Liveness (the API creates its sessions
 * there) and the Cognito identity pool whose unauthenticated role may only call
 * rekognition:StartFaceLivenessSession. Both are public by design (they ship to the browser).
 * Null when not configured: the page then says the check is not available.
 */
export interface LivenessConfig {
  region: string;
  identityPoolId: string;
}

const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;

export function livenessConfig(
  env: Record<string, string | undefined> = process.env,
): LivenessConfig | null {
  const region = env.LIVENESS_AWS_REGION || env.AWS_REGION || 'ap-south-1';
  const identityPoolId = env.LIVENESS_COGNITO_IDENTITY_POOL_ID;
  if (!identityPoolId || !REGION.test(region) || !identityPoolId.startsWith(`${region}:`))
    return null;
  return { region, identityPoolId };
}
