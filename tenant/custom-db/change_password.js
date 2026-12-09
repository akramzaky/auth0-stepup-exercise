// Auth0 Custom DB: Change Password. Pure-external mode only.
function changePassword(email, newPassword, callback) {
  fetch(configuration.USER_STORE_URL + '/users/change-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + configuration.USER_STORE_API_KEY },
    body: JSON.stringify({ email: email, password: newPassword }),
  })
    .then(function (res) { callback(null, res.ok); })
    .catch(callback);
}
