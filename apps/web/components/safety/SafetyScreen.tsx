'use client';

import { MemberShell } from '../member/MemberShell';
import { SafetyPage } from './Safety';

export function SafetyScreen() {
  return <MemberShell>{() => <SafetyPage />}</MemberShell>;
}
