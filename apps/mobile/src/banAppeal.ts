/** The ban appeal (packages/client/src/ban-appeal.ts) for the number tried on the sign-in screen. */
import { banAppealClient } from '@flatrimony/client';
import { api } from './api';

/** In memory only, never in a URL. */
let pendingPhone: string | null = null;
export const setBanAppealPhone = (phone: string | null) => {
  pendingPhone = phone;
};
export const getBanAppealPhone = () => pendingPhone;

export const banAppeal = banAppealClient((path, body) => api(path, { method: 'POST', body }));
