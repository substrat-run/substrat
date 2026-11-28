// Hands every request (WebSocket upgrades included) to the spike's script in its dispatch namespace, unchanged.
export default {
  fetch(request, env) {
    return env.DISPATCH.get('substrat-spike-sfw').fetch(request);
  },
};
