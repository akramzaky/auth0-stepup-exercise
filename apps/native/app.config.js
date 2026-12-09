// Expo reads apps/native/.env (written by `npm run setup:tenant`).
// react-native-auth0 is a native module => needs a development build (expo prebuild / run:ios / run:android),
// NOT Expo Go.
const domain = process.env.EXPO_PUBLIC_AUTH0_DOMAIN;
const customScheme = 'stepupdemo'; // lowercase, no special chars; must match authorize() and the Auth0 callback URLs

module.exports = {
  expo: {
    name: 'StepUp Native',
    slug: 'stepup-native',
    version: '1.0.0',
    scheme: customScheme,
    ios: { bundleIdentifier: 'com.stepupdemo.app' },
    android: { package: 'com.stepupdemo.app' },
    plugins: [['react-native-auth0', { domain, customScheme }]],
  },
};
