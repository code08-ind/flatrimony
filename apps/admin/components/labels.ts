/** The database's codes in plain words, for staff; an unknown one shows as it is. */
export const VERIFICATION_TYPES: Record<string, string> = {
  digilocker: 'DigiLocker',
  work_email: 'Work email',
  college_email: 'College email',
  selfie: 'Selfie',
  listing_proof: 'Proof of the room',
};
export const VERIFICATION_STATUS: Record<string, string> = {
  pending: 'started',
  verified: 'verified',
  failed: 'failed',
  expired: 'expired',
};
export const ROOM_TYPES: Record<string, string> = {
  private: 'private room',
  shared: 'shared room',
};
export const LISTING_STATUS: Record<string, string> = {
  draft: 'draft',
  pending_review: 'held for review',
  active: 'live',
  paused: 'paused',
  expired: 'expired',
  removed: 'removed',
};
export const INTENTS: Record<string, string> = {
  need_room: 'A room',
  have_room: 'A flatmate for their room',
  pair_up: 'People to find a flat with',
};
export const CATEGORIES: Record<string, string> = {
  student: 'student',
  professional: 'working professional',
  women_only: 'women only',
  relocating: 'relocating',
};
export const REPORT_STATUS: Record<string, string> = {
  open: 'open',
  in_review: 'being reviewed',
  actioned: 'action taken',
  dismissed: 'dismissed',
};
export const GENDERS: Record<string, string> = {
  female: 'woman',
  male: 'man',
  transgender: 'transgender',
};

/** Settings by name and what changing one does, in place of the database's own notes. */
export const SETTINGS: Record<string, { name: string; help: string }> = {
  daily_like_limit: {
    name: 'Free likes a day',
    help: 'How many likes a member without a Move Pass can send in a day.',
  },
  new_account_daily_conversations: {
    name: 'New chats a day for new accounts',
    help: 'How many people a new account can write to first in a day.',
  },
  listing_confirm_days: {
    name: 'Days before a listing expires',
    help: 'An owner who does not confirm their room is still free within this many days has it taken down.',
  },
  'broker_risk.pause_threshold': {
    name: 'Broker score that pauses an account',
    help: 'An account that reaches this score is paused until a moderator reviews it. Empty turns automatic pauses off.',
  },
  'payments.event_retention_days': {
    name: 'Days payment events are kept',
    help: 'Raw messages from Razorpay older than this are deleted every night (at least 90 days). Purchases themselves are kept. Ask your accountant first. Empty keeps everything.',
  },
  min_supported_app_version: {
    name: 'Oldest app version allowed',
    help: 'Older Android apps show an "update the app" screen and cannot be used. Raise it only once the new version is live on Google Play.',
  },
  'legal.versions': {
    name: 'Versions of the legal pages',
    help: 'The versions members agree to. Change one only when that page has changed.',
  },
  'feature.house_agreement': {
    name: 'House agreement',
    help: 'Not connected to anything: house agreements are always on, and changing this has no effect.',
  },
  'feature.video_tours': {
    name: 'Live video tours',
    help: 'Not connected to anything: video tours are on when their provider is set up, and changing this has no effect.',
  },
};
