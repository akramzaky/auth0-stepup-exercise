// Native (mobile) app: login + step-up gate in front of ONE operation ("Approve payment").
// Same mechanism as the web apps: Authorization Code + PKCE in the system browser, then a
// new /authorize with acr_values to request MFA. The Auth0 post-login Action does the challenge.
import React, { useState } from 'react';
import { Button, SafeAreaView, ScrollView, Text, View, StyleSheet } from 'react-native';
import { Auth0Provider, useAuth0 } from 'react-native-auth0';
import { jwtDecode } from 'jwt-decode';
import { MFA_ACR, stepUpState } from './stepUp';

const DOMAIN = process.env.EXPO_PUBLIC_AUTH0_DOMAIN;
const CLIENT_ID = process.env.EXPO_PUBLIC_AUTH0_CLIENT_ID;
const MAX_AGE = parseInt(process.env.EXPO_PUBLIC_STEP_UP_MAX_AGE_SECONDS || '300', 10);
const CUSTOM_SCHEME = 'stepupdemo';
const SCOPE = 'openid profile email';

function Screen() {
  const { authorize, clearSession, getCredentials, user, isLoading } = useAuth0();
  const [log, setLog] = useState([]);
  const [claims, setClaims] = useState(null);
  const say = (m) => setLog((l) => [`${new Date().toLocaleTimeString()}  ${m}`, ...l].slice(0, 12));

  // Option objects differ slightly between SDK major versions, so pass the scheme both ways.
  const authorizeWith = (extra = {}) =>
    authorize({ scope: SCOPE, customScheme: CUSTOM_SCHEME, ...extra }, { customScheme: CUSTOM_SCHEME });

  const idClaims = async (fromAuthorize) => {
    const creds = fromAuthorize?.idToken ? fromAuthorize : await getCredentials();
    const decoded = jwtDecode(creds.idToken);
    setClaims(decoded);
    return decoded;
  };

  const login = async () => {
    try {
      const creds = await authorizeWith();
      await idClaims(creds);
      say('Logged in (first factor only).');
    } catch (e) { say(`Login failed: ${e.message}`); }
  };

  // The gated operation. UX gate only: the authoritative check belongs on the API that
  // actually moves money (access token with acr/amr or scope), see README "production".
  const approvePayment = async () => {
    try {
      let c = claims || (await idClaims());
      let s = stepUpState(c, undefined, MAX_AGE);
      if (!s.ok) {
        say(`Step-up needed (${s.reason}). Opening Auth0 with acr_values...`);
        const creds = await authorizeWith({ additionalParameters: { acr_values: MFA_ACR } });
        c = await idClaims(creds);
        s = stepUpState(c, undefined, MAX_AGE);
      }
      say(s.ok ? `Payment approved. Step-up valid ${s.remaining}s more.` : `Denied: ${s.reason}. Is the Action bound?`);
    } catch (e) { say(`Step-up failed/cancelled: ${e.message}`); }
  };

  const logout = async () => {
    try { await clearSession({ customScheme: CUSTOM_SCHEME }, { customScheme: CUSTOM_SCHEME }); setClaims(null); say('Logged out.'); }
    catch (e) { say(`Logout failed: ${e.message}`); }
  };

  if (isLoading) return <Text style={styles.pad}>Loading…</Text>;
  const s = claims ? stepUpState(claims, undefined, MAX_AGE) : null;

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView contentContainerStyle={styles.pad}>
        <Text style={styles.h1}>StepUp Native</Text>
        {user ? <Text>Signed in as {user.email || user.sub}</Text> : <Text>Not signed in</Text>}
        {claims && (
          <Text>
            amr: {JSON.stringify(claims.amr || [])} {'\n'}step-up: {s.ok ? `valid ${s.remaining}s` : `not satisfied (${s.reason})`}
          </Text>
        )}
        <View style={styles.row}>
          {!user ? <Button title="Log in" onPress={login} /> : <Button title="Log out" onPress={logout} />}
        </View>
        <View style={styles.row}>
          <Button title="Approve $250 payment (needs MFA)" onPress={approvePayment} disabled={!user} color="#b91c1c" />
        </View>
        {log.map((l, i) => <Text key={i} style={styles.log}>{l}</Text>)}
      </ScrollView>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <Auth0Provider domain={DOMAIN} clientId={CLIENT_ID}>
      <Screen />
    </Auth0Provider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#fff' },
  pad: { padding: 24, gap: 12, marginTop: 40 },
  h1: { fontSize: 22, fontWeight: '700' },
  row: { marginVertical: 6 },
  log: { fontFamily: 'Courier', fontSize: 12 },
});
