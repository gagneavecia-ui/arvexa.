// tests/helpers.mjs — fabrique de réponse HTTP simulée (sémantique Node RÉELLE)
// ✅ v10.17 (revue DT) — sémantique réalignée sur Node/Vercel :
//   - response.status(code) ne fait qu'enregistrer le code : il n'envoie
//     AUCUN octet (headersSent reste faux) — en Node réel, res.status(200)
//     n'écrit rien tant que le corps n'est pas écrit ;
//   - response.json(payload) écrit le corps ET clôt la réponse
//     (headersSent = writableEnded = true) — comme res.json() côté Node ;
//   - un SECOND json() après une réponse complète lève
//     ERR_HTTP_HEADERS_SENT, exactement comme Express/Node : ainsi, si une
//     double réponse tentait de passer une garde, le test ÉCHOUERAIT au lieu
//     de passer inaperçu (gardes d'écriture côté code : c'est responseAlreadySent
//     qui absorbe AVANT d'atteindre cette couche).
//
// ✅ COMPTEURS D'ÉCRITURE : res._statusCalls / res._jsonCalls comptent les
// écritures qui sont VRAIMENT arrivées jusqu'à la couche HTTP — ils prouvent
// « le client n'a reçu qu'UNE seule réponse », pas seulement « pas d'exception ».
export function mockRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    headersSent: false,
    writableEnded: false,
    _statusCalls: 0,
    _jsonCalls: 0,
    /* En Node réel : res.status(code) → res.statusCode = code, aucune écriture.
       (Le code peut être changé plusieurs fois tant que rien n'est envoyé.) */
    status(code) {
      this.statusCode = code;
      this._statusCalls += 1;
      return this;
    },
    /* En Node réel : res.json(payload) → écrit l'en-tête + le corps PUIS clôt.
       Un second envoi de corps après clôture → ERR_HTTP_HEADERS_SENT. */
    json(payload) {
      if (this.writableEnded || this.headersSent) {
        throw new Error('ERR_HTTP_HEADERS_SENT: Cannot set headers after they are sent to the client');
      }
      this.headersSent = true;
      this.body = payload;
      this.writableEnded = true;
      this._jsonCalls += 1;
      return this;
    },
    end() {
      if (!this.writableEnded) {
        this.headersSent = true;
        this.writableEnded = true;
      }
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
