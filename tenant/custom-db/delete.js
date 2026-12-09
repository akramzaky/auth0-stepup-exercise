// Auth0 Custom DB: Delete. Pure-external mode only.
function remove(id, callback) {
  fetch(configuration.USER_STORE_URL + '/users/' + encodeURIComponent(id), {
    method: 'DELETE',
    headers: { authorization: 'Bearer ' + configuration.USER_STORE_API_KEY },
  })
    .then(function (res) { callback(res.ok || res.status === 404 ? null : new Error('user store error ' + res.status)); })
    .catch(callback);
}
