// Auth0 Custom DB: Login. Runs in Auth0's cloud; `configuration`, `fetch` and
// WrongUsernameOrPasswordError are provided by the runtime.
function login(email, password, callback) {
  fetch(configuration.USER_STORE_URL + '/users/authenticate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + configuration.USER_STORE_API_KEY },
    body: JSON.stringify({ email: email, password: password }),
  })
    .then(function (res) {
      if (res.status === 401) return callback(new WrongUsernameOrPasswordError(email));
      if (!res.ok) return callback(new Error('user store error ' + res.status));
      return res.json().then(function (u) {
        // Must match get_user's profile exactly (same user_id!), or users get duplicated.
        callback(null, { user_id: u.user_id, email: u.email, email_verified: u.email_verified, name: u.name });
      });
    })
    .catch(callback);
}
