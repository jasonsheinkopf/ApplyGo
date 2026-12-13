// In-memory stand-in for postgres.js used by functions.test.mjs. Every query goes to
// globalThis.__applygoFakeDb.answer(query, values, client) and is recorded in .calls.
export default function postgres(url, options) {
  const fake = globalThis.__applygoFakeDb;
  fake.clients.push({url, options});
  const run = (query, values) => {
    fake.calls.push({url, query, values});
    return Promise.resolve(fake.answer(query, values) ?? []);
  };
  const client = (strings, ...values) => run(Array.isArray(strings) ? strings.join('?') : String(strings), values);
  client.unsafe = (query, values = []) => run(query, values);
  client.json = (value) => ({json: value});
  client.begin = async (callback) => callback(client);
  return client;
}
