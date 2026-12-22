'use client';

import {
  FaceLivenessDetectorCore,
  type AwsCredentialProvider,
} from '@aws-amplify/ui-react-liveness';
import { ThemeProvider } from '@aws-amplify/ui-react';
import { fromCognitoIdentityPool } from '@aws-sdk/credential-providers';
import { useMemo } from 'react';
import '@aws-amplify/ui-react/styles.css';

/**
 * AWS's Face Liveness detector (https://ui.docs.amplify.aws/react/connected-components/liveness)
 * with credentials from a Cognito identity pool whose unauthenticated role may only call
 * rekognition:StartFaceLivenessSession. Default export: loaded on demand by LivenessCheck.
 */
export default function LivenessDetector({
  sessionId,
  region,
  identityPoolId,
  onComplete,
  onError,
}: {
  sessionId: string;
  region: string;
  identityPoolId: string;
  onComplete: () => Promise<void>;
  onError: () => void;
}) {
  const credentialProvider = useMemo<AwsCredentialProvider>(() => {
    const provider = fromCognitoIdentityPool({ identityPoolId, clientConfig: { region } });
    return async () => {
      const c = await provider();
      return {
        accessKeyId: c.accessKeyId,
        secretAccessKey: c.secretAccessKey,
        sessionToken: c.sessionToken ?? '',
        ...(c.expiration ? { expiration: c.expiration } : {}),
      };
    };
  }, [identityPoolId, region]);

  return (
    <ThemeProvider>
      <FaceLivenessDetectorCore
        sessionId={sessionId}
        region={region}
        onAnalysisComplete={onComplete}
        onError={onError}
        config={{ credentialProvider }}
      />
    </ThemeProvider>
  );
}
