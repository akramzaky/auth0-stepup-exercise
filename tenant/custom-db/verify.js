// Auth0 Custom DB: Verify (email verified). Pure-external mode only.
function verify(email, callback) {
  fetch(configuration.USER_STORE_URL + '/users/verify-email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + configuration.USER_STORE_API_KEY },
    body: JSON.stringify({ email: email }),
  })
    .then(function (res) { callback(null, res.ok); })
    .catch(callback);
}
