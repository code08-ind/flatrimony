/** The ban appeal (packages/client/src/ban-appeal.ts) for the address tried on the sign-in screen. */
import { banAppealClient } from '@flatrimony/client';
import { api } from './api';

/** In memory only, never in a URL. */
let pendingEmail: string | null = null;
export const setBanAppealEmail = (email: string | null) => {
  pendingEmail = email;
};
export const getBanAppealEmail = () => pendingEmail;

export const banAppeal = banAppealClient((path, body) => api(path, { method: 'POST', body }));
