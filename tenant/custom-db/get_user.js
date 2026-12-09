// Auth0 Custom DB: Get User. Returns null if the user does not exist (NOT an error).
function getByEmail(email, callback) {
  fetch(configuration.USER_STORE_URL + '/users?email=' + encodeURIComponent(email), {
    headers: { authorization: 'Bearer ' + configuration.USER_STORE_API_KEY },
  })
    .then(function (res) {
      if (res.status === 404) return callback(null, null);
      if (!res.ok) return callback(new Error('user store error ' + res.status));
      return res.json().then(function (u) {
        callback(null, { user_id: u.user_id, email: u.email, email_verified: u.email_verified, name: u.name });
      });
    })
    .catch(callback);
}
