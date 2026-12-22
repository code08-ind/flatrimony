/* eslint-disable @typescript-eslint/no-require-imports -- Metro reads its settings as CommonJS */
// Expo's Metro settings. Builds that upload source maps to Sentry (app.config.ts, SENTRY_UPLOAD) use
// Sentry's version of them, which gives each bundle the id that links a crash to its source map.
const { getDefaultConfig } = require('expo/metro-config');

const { SENTRY_ORG, SENTRY_PROJECT, SENTRY_AUTH_TOKEN } = process.env;

module.exports =
  SENTRY_ORG && SENTRY_PROJECT && SENTRY_AUTH_TOKEN
    ? require('@sentry/react-native/metro').getSentryExpoConfig(__dirname)
    : getDefaultConfig(__dirname);
