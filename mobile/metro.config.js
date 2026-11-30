// The app shares apps/web/lib/native-shell.ts with the web app, so the two
// cannot disagree on the scheme, the user agent token or the sign-in messages.
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.watchFolders = [...(config.watchFolders || []), path.resolve(__dirname, '../apps/web/lib')];
module.exports = config;
