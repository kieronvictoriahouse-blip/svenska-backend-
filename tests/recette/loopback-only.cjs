const net = require('node:net');

const connect = net.Socket.prototype.connect;
const loopback = new Set(['127.0.0.1', '::1', '[::1]']);

net.Socket.prototype.connect = function (...args) {
  // net.connect() transmet aussi son tableau d'arguments déjà normalisé à Socket.connect().
  const [target, hostname] = Array.isArray(args[0]) ? args[0] : args;
  const targetIsPort = typeof target === 'number' || (typeof target === 'string' && /^\d+$/.test(target));
  const options = targetIsPort ? { host: hostname, port: target } : target;
  if (!options || typeof options !== 'object' || options.path || options.port == null ||
      !loopback.has(options.host)) {
    const error = new Error('Connexion TCP interdite en recette (127.0.0.1 ou ::1 explicite attendu).');
    error.code = 'ERR_SC_RECETTE_NETWORK';
    throw error;
  }
  return connect.apply(this, args);
};
