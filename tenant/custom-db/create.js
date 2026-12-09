// Auth0 Custom DB: Create (sign-up). Only used in pure-external mode (import mode off).
function create(user, callback) {
  fetch(configuration.USER_STORE_URL + '/users', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + configuration.USER_STORE_API_KEY },
    body: JSON.stringify({ email: user.email, password: user.password, name: user.name }),
  })
    .then(function (res) {
      if (res.status === 409) return callback(new ValidationError('user_exists', 'the user already exists'));
      if (!res.ok) return callback(new Error('user store error ' + res.status));
      return callback(null);
    })
    .catch(callback);
}
