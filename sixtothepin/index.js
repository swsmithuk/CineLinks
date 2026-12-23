// sixtothepin.<subdomain>.workers.dev: the app's new address. It forwards every
// request (pages, API calls and live-game WebSockets) to the "cinelinks" Worker
// through a service binding, so all accounts, courses, rooms and Durable Object
// data stay exactly where they are. No storage of its own.
export default {
  fetch(request, env) {
    return env.APP.fetch(request);
  },
};
