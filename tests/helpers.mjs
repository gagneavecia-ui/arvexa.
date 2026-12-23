// tests/helpers.mjs — fabrique de réponse HTTP simulée (comportement Node réel)
// Un second appel à status()/json() après envoi lève ERR_HTTP_HEADERS_SENT,
// exactement comme Express/Node : ainsi, si une double réponse tentait de
// passer une garde, le test ÉCHOUERAIT au lieu de passer inaperçu.
export function mockRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    headersSent: false,
    writableEnded: false,
    status(code) {
      if (this.headersSent) {
        throw new Error('ERR_HTTP_HEADERS_SENT: Cannot set headers after they are sent to the client');
      }
      this.statusCode = code;
      this.headersSent = true;
      return this;
    },
    json(payload) {
      if (this.writableEnded) {
        throw new Error('ERR_HTTP_HEADERS_SENT: Cannot set headers after they are sent to the client');
      }
      this.body = payload;
      this.writableEnded = true;
      return this;
    },
    end() {
      this.writableEnded = true;
      return this;
    },
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; return this; },
    getHeader(k) { return this.headers[String(k).toLowerCase()]; }
  };
  return res;
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
