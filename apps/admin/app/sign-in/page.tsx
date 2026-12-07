import { Suspense } from 'react';
import { SignIn } from '../../components/SignIn';

export default function SignInPage() {
  return (
    <Suspense>
      <SignIn />
    </Suspense>
  );
}
